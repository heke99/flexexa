import type { NextRequest } from "next/server";

export const campaignPath = "/partner/gridex";
export const campaignRedirectPath = "/partner/gridex/omdirigering";
export const informationRedirectPath = "/gridex-omdirigering";
export const gridexSubscriptionsPath = "https://gridex.se/laddning";
export const campaignRedirectHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

export const informationRedirects = [
  {
    page: "laddning", source: "/ladda", search: "",
    location: "https://gridex.se/laddning#", flag: "FLEXEXA_GRIDEX_CHARGING_INFO_REDIRECT",
  },
  {
    page: "energiguide", source: "/energy-wizard", search: "?partner=gridex",
    location: "https://gridex.se/energiguide?partner=gridex#", flag: "FLEXEXA_GRIDEX_ENERGY_GUIDE_REDIRECT",
  },
  {
    page: "laddabonnemang", source: "/elbilsabonnemang", search: "",
    location: gridexSubscriptionsPath, flag: "FLEXEXA_GRIDEX_SUBSCRIPTIONS_REDIRECT",
  },
] as const;

function publicRedirectRequest(request: NextRequest) {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    request.headers.has("authorization")
  ) return false;

  const host = request.headers.get("host")?.toLowerCase();
  return host === "flexexa.com" || host === "www.flexexa.com";
}

export function campaignRedirectAllowed(request: NextRequest) {
  return process.env.FLEXEXA_GRIDEX_PARTNER_REDIRECT === "true" &&
    request.nextUrl.search === "" && publicRedirectRequest(request);
}

export function informationRedirectAllowed(request: NextRequest, entry: typeof informationRedirects[number]) {
  return process.env[entry.flag] === "true" && request.nextUrl.search === entry.search && publicRedirectRequest(request);
}
