import { NextResponse, type NextRequest } from "next/server";
import { campaignPath, campaignRedirectAllowed, campaignRedirectHeaders, campaignRedirectPath } from "./lib/gridex-partner-transition.ts";

export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === campaignRedirectPath) return new Response(null, { status: 404 });
  if (request.nextUrl.pathname !== campaignPath || !campaignRedirectAllowed(request)) return;

  // Next's Proxy redirect handling strips empty fragments when it formats Location.
  return NextResponse.rewrite(new URL(campaignRedirectPath, request.url), { headers: campaignRedirectHeaders });
}

export const config = { matcher: ["/partner/gridex", "/partner/gridex/omdirigering"] };
