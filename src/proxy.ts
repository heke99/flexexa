import type { NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  if (
    process.env.FLEXEXA_GRIDEX_FLEET_INFO_REDIRECT !== "true" ||
    (request.method !== "GET" && request.method !== "HEAD") ||
    request.nextUrl.pathname !== "/energi" ||
    request.nextUrl.search !== "" ||
    request.headers.has("authorization") ||
    request.headers.has("rsc") ||
    request.headers.has("next-router-prefetch") ||
    request.headers.has("next-router-segment-prefetch")
  ) return;

  const host = request.headers.get("host")?.toLowerCase();
  if (host !== "flexexa.com" && host !== "www.flexexa.com") return;

  return new Response(null, {
    status: 307,
    headers: {
      "Location": "https://gridex.se/foretag/flottladdning#main-content",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export const config = { matcher: "/energi" };
