import type { NextRequest } from "next/server";
import { campaignRedirectHeaders, informationRedirectAllowed, informationRedirects } from "../../../lib/gridex-partner-transition.ts";
import { gridexSubscriptionHandoff } from "../../../lib/gridex-subscription-handoff.ts";

async function informationRedirect(request: NextRequest, { params }: { params: Promise<{ page: string }> }) {
  const { page } = await params;
  const entry = informationRedirects.find(candidate => candidate.page === page);
  if (!entry || !informationRedirectAllowed(request, entry)) return new Response(null, { status: 404 });

  if (entry.page === "laddabonnemang") return gridexSubscriptionHandoff(request.method === "HEAD");

  return new Response(null, {
    status: 307,
    headers: { ...campaignRedirectHeaders, Location: entry.location },
  });
}

export { informationRedirect as GET, informationRedirect as HEAD };
