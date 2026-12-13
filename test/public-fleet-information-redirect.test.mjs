import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { config, proxy } from "../src/proxy.ts";
import { assessProfile, emptyProfile } from "../src/domains/energy-wizard/assessment.ts";
import sitemap from "../src/app/sitemap.ts";

const flag = "FLEXEXA_GRIDEX_FLEET_INFO_REDIRECT";
const location = "https://gridex.se/foretag/flottladdning#main-content";
const request = ({ path = "/energi", host = "flexexa.com", method = "GET", headers = {} } = {}) =>
  new NextRequest("https://flexexa.com" + path, { method, headers: { host, ...headers } });

test("only exact opted-in document requests reach the fixed Gridex fleet destination", t => {
  const previous = process.env[flag];
  t.after(() => {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  });

  assert.equal(config.matcher, "/energi");
  delete process.env[flag];
  assert.equal(proxy(request()), undefined);
  const originalSitemap = sitemap();
  for (const value of ["false", "TRUE", "1", " true "]) {
    process.env[flag] = value;
    assert.equal(proxy(request()), undefined);
  }

  process.env[flag] = "true";
  assert.deepEqual(sitemap(), originalSitemap.filter(({ url }) => url !== "https://flexexa.com/energi"));
  for (const host of ["flexexa.com", "www.flexexa.com"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = proxy(request({ host, method }));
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
    { headers: { rsc: "1" } },
    { headers: { "next-router-prefetch": "1" } },
    { headers: { "next-router-segment-prefetch": "/_tree" } },
  ]) {
    assert.equal(proxy(request(options)), undefined, JSON.stringify(options));
  }
  process.env[flag] = "false";
  assert.equal(proxy(request()), undefined);
  assert.deepEqual(sitemap(), originalSitemap);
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
