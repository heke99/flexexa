import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { config, proxy } from "../src/proxy.ts";
import { GET, HEAD } from "../src/app/gridex-omdirigering/[page]/route.ts";
import { assessProfile, emptyProfile } from "../src/domains/energy-wizard/assessment.ts";

const flag = "FLEXEXA_GRIDEX_FLEET_INFO_REDIRECT";
const location = "https://gridex.se/foretag/flottladdning#main-content";
const request = ({ path = "/energi", host = "flexexa.com", method = "GET", headers = {} } = {}) =>
  new NextRequest("https://flexexa.com" + path, { method, headers: { host, ...headers } });

test("only exact opted-in document requests reach the fixed Gridex fleet destination", async t => {
  const previous = process.env[flag];
  t.after(() => {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  });

  assert.ok(config.matcher.includes("/energi"));
  delete process.env[flag];
  assert.equal(proxy(request()), undefined);
  for (const value of ["false", "TRUE", "1", " true "]) {
    process.env[flag] = value;
    assert.equal(proxy(request()), undefined);
  }

  process.env[flag] = "true";
  for (const host of ["flexexa.com", "www.flexexa.com"]) {
    for (const method of ["GET", "HEAD"]) {
      const rewrote = proxy(request({ host, method }));
      const internal = new URL(rewrote.headers.get("x-middleware-rewrite"));
      assert.equal(internal.pathname, "/gridex-omdirigering/flottladdning");
      const response = await (method === "HEAD" ? HEAD : GET)(new NextRequest(internal, { method, headers: { host } }),
        { params: Promise.resolve({ page: "flottladdning" }) });
      assert.equal(response.status, 307);
      assert.equal(response.headers.get("location"), location);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(response.body, null);
    }
  }

  for (const options of [
    { path: "/energi?visa=webb" },
    { path: "/energi?token=fixture&next=https://example.invalid" },
    { path: "/energi?_rsc=fixture" },
    { path: "/energi?_rsc=" },
    { path: "/energi/detaljer" },
    { path: "/energy-wizard" },
    { path: "/ladda" },
    { path: "/elbilsabonnemang" },
    { path: "/partner/gridex" },
    { host: "preview.test", headers: { "x-forwarded-host": "flexexa.com" } },
    { host: "flexexa.com.example.invalid" },
    { host: "ladda.flexexa.com" },
    { host: "flexexa.com:443" },
    { method: "POST" },
    { method: "OPTIONS" },
    { headers: { authorization: "Bearer fixture" } },
    { headers: { authorization: "" } },
    { headers: { "sec-fetch-mode": "cors" } },
    { headers: { rsc: "1" } },
    { headers: { "next-router-prefetch": "1" } },
    { headers: { "next-router-segment-prefetch": "/_tree" } },
  ]) {
    assert.equal(proxy(request(options)), undefined, JSON.stringify(options));
  }
});

test("private energy recommendations keep their Flexexa information page", () => {
  const overview = assessProfile({ ...emptyProfile }).recommendations.find(r => r.id === "overview");
  const recommendations = assessProfile({
    ...emptyProfile, heating: "heat_pump", tariff: "quarterly",
  }).recommendations;
  for (const recommendation of [overview, ...["energy", "tariff"].map(id => recommendations.find(r => r.id === id))]) {
    assert.equal(recommendation?.href, "/energi?visa=webb");
  }
});
