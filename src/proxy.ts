import { NextResponse, type NextRequest } from "next/server.js";
import {
  campaignPath, campaignRedirectAllowed, campaignRedirectHeaders, campaignRedirectPath,
  informationRedirectAllowed, informationRedirectPath, informationRedirects,
} from "./lib/gridex-partner-transition.ts";
import { gridexSectionHandoff } from "./lib/gridex-section-handoff.ts";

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
    const headers = gridexSectionHandoff(entry.page)?.headers ?? campaignRedirectHeaders;
    return NextResponse.rewrite(internal, { headers });
  }
}

export const config = {
  matcher: [
    "/partner/gridex", "/partner/gridex/omdirigering", "/ladda", "/energy-wizard", "/elbilsabonnemang",
    "/energi", "/utvecklare", "/energy-wizard/planering", "/gridex-omdirigering/:page*",
  ],
};
