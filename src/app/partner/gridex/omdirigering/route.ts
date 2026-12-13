import type { NextRequest } from "next/server";
import { campaignRedirectAllowed, campaignRedirectHeaders, gridexCampaignUrl } from "../../../../lib/gridex-partner-transition.ts";

function campaignRedirect(request: NextRequest) {
  if (!campaignRedirectAllowed(request)) return new Response(null, { status: 404 });

  return new Response(null, {
    status: 307,
    headers: {
      ...campaignRedirectHeaders,
      Location: `${gridexCampaignUrl}#`,
    },
  });
}

export { campaignRedirect as GET, campaignRedirect as HEAD };
