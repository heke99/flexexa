import type { NextRequest } from "next/server";

export const campaignPath = "/partner/gridex";
export const campaignRedirectPath = "/partner/gridex/omdirigering";
export const campaignRedirectHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

export function campaignRedirectAllowed(request: NextRequest) {
  if (
    process.env.FLEXEXA_GRIDEX_PARTNER_REDIRECT !== "true" ||
    (request.method !== "GET" && request.method !== "HEAD") ||
    request.nextUrl.search ||
    request.headers.has("authorization")
  ) return false;

  const host = request.headers.get("host")?.toLowerCase();
  return host === "flexexa.com" || host === "www.flexexa.com";
}
