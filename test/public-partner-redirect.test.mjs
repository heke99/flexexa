import assert from "node:assert/strict";
import test from "node:test";
import { GET, HEAD } from "../src/app/partner/gridex/omdirigering/route.ts";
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
