import assert from "node:assert/strict";
import test from "node:test";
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
