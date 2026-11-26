import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { inspectCustomerPreview } from "./src/lib/customer-preview-settings.ts";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/(.*)", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
    ] }, {
      source: "/service-worker.js",
      headers: [{ key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" }],
    }];
  },
};
export default function config(phase: string) {
  if (phase === PHASE_PRODUCTION_BUILD) {
    const preview = inspectCustomerPreview(process.env);
    if (preview.state === "invalid") {
      throw new Error(`CUSTOMER_PREVIEW_CONFIGURATION_INVALID ${preview.issues.join(",")}`);
    }
  }
  return nextConfig;
}
