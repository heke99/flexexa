import type { NextRequest } from "next/server";

export const campaignPath = "/partner/gridex";
export const campaignRedirectPath = "/partner/gridex/omdirigering";
export const gridexCampaignUrl = `https://gridex.se${campaignPath}`;
export const gridexCampaignGuideUrl = "https://gridex.se/energiguide?partner=gridex";
export const campaignRedirectFlag = "FLEXEXA_GRIDEX_PARTNER_REDIRECT";
export const campaignGuideRedirectFlag = "FLEXEXA_GRIDEX_ENERGY_GUIDE_REDIRECT";
export const informationRedirectPath = "/gridex-omdirigering";
export const gridexSubscriptionsPath = "https://gridex.se/laddning";
export const gridexDeveloperUrl = "https://gridex.se/utvecklare";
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
    location: `${gridexCampaignGuideUrl}#`, flag: campaignGuideRedirectFlag,
  },
  {
    page: "laddabonnemang", source: "/elbilsabonnemang", search: "",
    location: gridexSubscriptionsPath, flag: "FLEXEXA_GRIDEX_SUBSCRIPTIONS_REDIRECT",
  },
  {
    page: "flottladdning", source: "/energi", search: "",
    location: "https://gridex.se/foretag/flottladdning#main-content", flag: "FLEXEXA_GRIDEX_FLEET_INFO_REDIRECT",
  },
  {
    page: "utvecklare", source: "/utvecklare", search: "",
    location: gridexDeveloperUrl, flag: "FLEXEXA_GRIDEX_DEVELOPER_REDIRECT",
  },
  {
    page: "energiplanering", source: "/energy-wizard/planering", search: "",
    location: `${gridexDeveloperUrl}#planering`, flag: "FLEXEXA_GRIDEX_ENERGY_PLANNING_REDIRECT",
  },
] as const;

function publicRedirectRequest(request: NextRequest) {
  const fetchMode = request.headers.get("sec-fetch-mode");
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    (fetchMode !== null && fetchMode !== "navigate") ||
    request.headers.has("authorization") ||
    request.headers.has("rsc") ||
    request.headers.has("next-router-prefetch") ||
    request.headers.has("next-router-segment-prefetch")
  ) return false;

  const host = request.headers.get("host")?.toLowerCase();
  return host === "flexexa.com" || host === "www.flexexa.com";
}

export function campaignRedirectAllowed(request: NextRequest) {
  return process.env[campaignRedirectFlag] === "true" &&
    request.nextUrl.search === "" && publicRedirectRequest(request);
}

export function informationRedirectAllowed(request: NextRequest, entry: typeof informationRedirects[number]) {
  return process.env[entry.flag] === "true" && request.nextUrl.search === entry.search && publicRedirectRequest(request);
}
