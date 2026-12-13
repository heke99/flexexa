import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { GET, HEAD } from "../src/app/partner/gridex/omdirigering/route.ts";
import { GET as informationGet, HEAD as informationHead } from "../src/app/gridex-omdirigering/[page]/route.ts";
import { campaignPath, campaignRedirectAllowed } from "../src/lib/gridex-partner-transition.ts";

const flag = "FLEXEXA_GRIDEX_PARTNER_REDIRECT";

function campaignRequest({ method = "GET", host = "flexexa.com", route = campaignPath, extraHeaders } = {}) {
  return {
    method,
    nextUrl: new URL(route, "https://internal.invalid"),
    headers: new Headers({ host, ...extraHeaders }),
  };
}

test("the public campaign redirect is default-off and accepts only the exact true flag", (t) => {
  const original = process.env[flag];
  t.after(() => {
    if (original === undefined) delete process.env[flag];
    else process.env[flag] = original;
  });

  delete process.env[flag];
  assert.equal(GET(campaignRequest()).status, 404);
  for (const value of ["", "false", "1", "TRUE", " true "]) {
    process.env[flag] = value;
    assert.equal(GET(campaignRequest()).status, 404, `flag value ${JSON.stringify(value)}`);
  }

  process.env[flag] = "true";
  for (const host of ["flexexa.com", "www.flexexa.com"]) {
    for (const [method, handle] of [["GET", GET], ["HEAD", HEAD]]) {
      const request = campaignRequest({ method, host });
      assert.equal(campaignRedirectAllowed(request), true);
      const response = handle(request);
      assert.equal(response.status, 307);
      assert.equal(response.headers.get("location"), "https://gridex.se/partner/gridex#");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(response.body, null);
    }
  }

  for (const request of [
    campaignRequest({ route: `${campaignPath}?partner=gridex` }),
    campaignRequest({ route: `${campaignPath}?next=https%3A%2F%2Fexample.invalid&token=fixture` }),
    campaignRequest({ extraHeaders: { authorization: "Bearer fixture" } }),
    campaignRequest({ method: "POST" }),
    campaignRequest({ method: "OPTIONS" }),
    campaignRequest({ host: "localhost", extraHeaders: { "x-forwarded-host": "flexexa.com" } }),
    campaignRequest({ host: "preview.example.invalid" }),
    campaignRequest({ host: "flexexa.com.example.invalid" }),
    campaignRequest({ host: "ladda.flexexa.com" }),
  ]) {
    assert.equal(GET(request).status, 404, `${request.method} ${request.headers.get("host")} ${request.nextUrl.pathname}${request.nextUrl.search}`);
  }
});

test("laddning and the published energy campaign can be switched independently", async (t) => {
  const chargingFlag = "FLEXEXA_GRIDEX_CHARGING_INFO_REDIRECT";
  const guideFlag = "FLEXEXA_GRIDEX_ENERGY_GUIDE_REDIRECT";
  const before = [process.env[chargingFlag], process.env[guideFlag]];
  t.after(() => [chargingFlag, guideFlag].forEach((key, index) => {
    if (before[index] === undefined) delete process.env[key];
    else process.env[key] = before[index];
  }));

  const charge = campaignRequest({ route: "/ladda" });
  const guide = campaignRequest({ route: "/energy-wizard?partner=gridex" });
  const chargingPage = { params: Promise.resolve({ page: "laddning" }) };
  const guidePage = { params: Promise.resolve({ page: "energiguide" }) };
  delete process.env[chargingFlag];
  delete process.env[guideFlag];
  assert.equal((await informationGet(charge, chargingPage)).status, 404);
  assert.equal((await informationGet(guide, guidePage)).status, 404);

  process.env[chargingFlag] = "true";
  assert.equal((await informationGet(charge, chargingPage)).headers.get("location"), "https://gridex.se/laddning#");
  assert.equal((await informationGet(guide, guidePage)).status, 404);
  delete process.env[chargingFlag];
  process.env[guideFlag] = "true";
  assert.equal((await informationGet(charge, chargingPage)).status, 404);
  process.env[chargingFlag] = "true";

  for (const host of ["flexexa.com", "www.flexexa.com"]) {
    for (const [method, handle] of [["GET", informationGet], ["HEAD", informationHead]]) {
      for (const [route, page, location] of [
        ["/ladda", chargingPage, "https://gridex.se/laddning#"],
        ["/energy-wizard?partner=gridex", guidePage, "https://gridex.se/energiguide?partner=gridex#"],
      ]) {
        const reply = await handle(campaignRequest({ method, host, route }), page);
        assert.equal(reply.status, 307);
        assert.equal(reply.headers.get("location"), location);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.equal(reply.headers.get("referrer-policy"), "no-referrer");
        assert.equal(reply.headers.get("set-cookie"), null);
        assert.equal(reply.body, null);
      }
    }
  }

  for (const options of [
    { route: "/energy-wizard" },
    { route: "/energy-wizard?partner=%67ridex" },
    { route: "/energy-wizard?partner=gridex&partner=gridex" },
    { route: "/energy-wizard?partner=gridex&_rsc=fixture" },
    { route: "/energy-wizard?partner=gridex&next=https%3A%2F%2Fexample.invalid" },
    { route: "/energy-wizard?partner=other" },
    { host: "ladda.flexexa.com" },
    { host: "flexexa.com.example.invalid" },
    { method: "POST" },
    { extraHeaders: { authorization: "Bearer fixture" } },
  ]) {
    assert.equal((await informationGet(campaignRequest({ route: "/energy-wizard?partner=gridex", ...options }), guidePage)).status, 404);
  }
  assert.equal((await informationGet(campaignRequest({ route: "/ladda?token=fixture" }), chargingPage)).status, 404);
  assert.equal((await informationGet(charge, { params: Promise.resolve({ page: "okand" }) })).status, 404);
});

test("the public subscription handoff preserves only two known section links and supports navigation without Javascript", async t => {
  const flag = "FLEXEXA_GRIDEX_SUBSCRIPTIONS_REDIRECT";
  const previous = process.env[flag];
  t.after(() => {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  });
  const page = { params: Promise.resolve({ page: "laddabonnemang" }) };
  const request = campaignRequest({ route: "/elbilsabonnemang" });
  for (const disabled of [undefined, "false", "TRUE", " true "]) {
    if (disabled === undefined) delete process.env[flag];
    else process.env[flag] = disabled;
    assert.equal((await informationGet(request, page)).status, 404);
  }

  process.env[flag] = "true";
  for (const host of ["flexexa.com", "www.flexexa.com"]) {
    const reply = await informationGet(campaignRequest({ host, route: "/elbilsabonnemang" }), page);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("location"), null);
    assert.equal(reply.headers.get("cache-control"), "no-store");
    assert.equal(reply.headers.get("referrer-policy"), "no-referrer");
    assert.equal(reply.headers.get("set-cookie"), null);
    assert.equal(reply.headers.get("x-robots-tag"), "noindex, follow");
    const html = await reply.text();
    assert.match(html, /<noscript>\s*<p>[^<]+<a href="\/elbilsabonnemang\?visa=webb">Läs om laddabonnemanget<\/a>/);
    assert.doesNotMatch(html, /\?visa=flexexa/);
    const links = Array.from(html.matchAll(/<a href="([^"]+)"/g), ([, href]) => href);
    assert.deepEqual(links, [
      ...["", "#erbjudanden", "#fragor"].map(anchor => `https://gridex.se/laddning${anchor}`),
      "/elbilsabonnemang?visa=webb",
    ]);
    const script = html.match(/<script>([\s\S]+?)<\/script>/)?.[1];
    assert.ok(script);
    const policy = reply.headers.get("content-security-policy");
    assert.match(policy, /default-src 'none'/);
    const digest = createHash("sha256").update(script).digest("base64");
    assert.ok(policy.includes(`script-src 'sha256-${digest}'`));
    assert.doesNotMatch(policy, /unsafe-inline/);
  }

  const head = await informationHead(campaignRequest({ method: "HEAD", route: "/elbilsabonnemang" }), page);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("referrer-policy"), "no-referrer");
  assert.equal(head.body, null);
  for (const options of [
    { route: "/elbilsabonnemang?token=fixture" }, { route: "/elbilsabonnemang?_rsc=fixture" },
    { route: "/elbilsabonnemang?visa=webb" }, { route: "/elbilsabonnemang?visa=flexexa" },
    { host: "ladda.flexexa.com" }, { host: "flexexa.com.example.invalid" }, { method: "POST" },
    { extraHeaders: { authorization: "Bearer fixture" } },
  ]) {
    assert.equal((await informationGet(campaignRequest({ route: "/elbilsabonnemang", ...options }), page)).status, 404);
  }
});

test("fleet information, developer documentation and planning switch independently", async t => {
  const routes = [
    { source: "/energi", page: "flottladdning", flag: "FLEXEXA_GRIDEX_FLEET_INFO_REDIRECT", location: "https://gridex.se/foretag/flottladdning#main-content" },
    { source: "/utvecklare", page: "utvecklare", flag: "FLEXEXA_GRIDEX_DEVELOPER_REDIRECT" },
    { source: "/energy-wizard/planering", page: "energiplanering", flag: "FLEXEXA_GRIDEX_ENERGY_PLANNING_REDIRECT", location: "https://gridex.se/utvecklare#planering" },
  ];
  const previous = routes.map(({ flag }) => process.env[flag]);
  t.after(() => routes.forEach(({ flag }, index) => {
    if (previous[index] === undefined) delete process.env[flag];
    else process.env[flag] = previous[index];
  }));
  for (const { flag } of routes) delete process.env[flag];

  for (const enabled of routes) {
    process.env[enabled.flag] = "true";
    for (const entry of routes) {
      const params = { params: Promise.resolve({ page: entry.page }) };
      for (const host of ["flexexa.com", "www.flexexa.com"]) {
        for (const [method, handle] of [["GET", informationGet], ["HEAD", informationHead]]) {
          const response = await handle(campaignRequest({ method, host, route: entry.source }), params);
          if (entry !== enabled) {
            assert.equal(response.status, 404);
            continue;
          }
          assert.equal(response.status, entry.location ? 307 : 200);
          assert.equal(response.headers.get("location"), entry.location ?? null);
          assert.equal(response.headers.get("cache-control"), "no-store");
          assert.equal(response.headers.get("referrer-policy"), "no-referrer");
          assert.equal(response.headers.get("set-cookie"), null);
          if (method === "HEAD" || entry.location) assert.equal(response.body, null);
          else await response.body?.cancel();
        }
      }
      for (const options of [
        { route: entry.source + "?visa=webb" }, { route: entry.source + "?_rsc=fixture" },
        { route: entry.source + "?ref=fixture" }, { host: "ladda.flexexa.com" },
        { host: "preview.example.invalid" }, { method: "POST" },
        { extraHeaders: { authorization: "Bearer fixture" } },
        { extraHeaders: { rsc: "1" } },
        { extraHeaders: { "next-router-prefetch": "1" } },
        { extraHeaders: { "next-router-segment-prefetch": "/_tree" } },
      ]) {
        const response = await informationGet(campaignRequest({ route: entry.source, ...options }), params);
        assert.equal(response.status, 404);
      }
    }
    delete process.env[enabled.flag];
  }
});

test("developer handoff retains only the planning fragment and provides a local documentation link without scripts", async t => {
  const flag = "FLEXEXA_GRIDEX_DEVELOPER_REDIRECT";
  const previous = process.env[flag];
  t.after(() => {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  });
  process.env[flag] = "true";
  const response = await informationGet(campaignRequest({ route: "/utvecklare" }), { params: Promise.resolve({ page: "utvecklare" }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, follow");
  const html = await response.text();
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href), [
    "https://gridex.se/utvecklare", "https://gridex.se/utvecklare#planering", "/utvecklare?visa=webb",
  ]);
  assert.match(html, /<noscript>.*href="\/utvecklare\?visa=webb"/);
  const script = html.match(/<script>([\s\S]+?)<\/script>/)?.[1];
  assert.ok(script);
  const digest = createHash("sha256").update(script).digest("base64");
  assert.ok(response.headers.get("content-security-policy").includes(`script-src 'sha256-${digest}'`));
  for (const hash of ["#planering", "#Planering", "#%70lanering", "#avsnitt", ""]) {
    const destinations = [];
    runInNewContext(script, { window: { location: { hash, replace: location => destinations.push(location) } } });
    assert.deepEqual(destinations, [`https://gridex.se/utvecklare${hash === "#planering" ? hash : "#"}`]);
  }
});
