import { NextResponse, type NextRequest } from "next/server";
import {
  campaignPath, campaignRedirectAllowed, campaignRedirectHeaders, campaignRedirectPath,
  informationRedirectAllowed, informationRedirectPath, informationRedirects,
} from "./lib/gridex-partner-transition.ts";
import { gridexSubscriptionHandoffHeaders } from "./lib/gridex-subscription-handoff.ts";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === campaignRedirectPath || pathname === informationRedirectPath || pathname.startsWith(informationRedirectPath + "/")) {
    return new Response(null, { status: 404 });
  }

  // Next's Proxy redirect handling strips empty fragments when it formats Location.
  if (pathname === campaignPath && campaignRedirectAllowed(request)) {
    return NextResponse.rewrite(new URL(campaignRedirectPath, request.url), { headers: campaignRedirectHeaders });
  }

  const entry = informationRedirects.find(candidate => candidate.source === pathname);
  if (entry && informationRedirectAllowed(request, entry)) {
    const internal = new URL(`${informationRedirectPath}/${entry.page}${entry.search}`, request.url);
    const headers = entry.page === "laddabonnemang" ? gridexSubscriptionHandoffHeaders : campaignRedirectHeaders;
    return NextResponse.rewrite(internal, { headers });
  }
}

export const config = {
  matcher: ["/partner/gridex", "/partner/gridex/omdirigering", "/ladda", "/energy-wizard", "/elbilsabonnemang", "/gridex-omdirigering/:page*"],
};
