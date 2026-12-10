import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { inspectCustomerPreview } from "./src/lib/customer-preview-settings.ts";
import { baseContentSecurityPolicy, siteContentSecurityPolicy } from "./src/lib/site-content-security-policy.ts";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The campaign gate must see the original query, including Next's navigation parameters.
  skipProxyUrlNormalize: true,
  async headers() {
    const preview = inspectCustomerPreview(process.env);
    const authOrigin = preview.state === "enabled" ? preview.config.authUrl : null;
    const pilot = preview.state === "enabled" && preview.config.pilotAccounts !== null;
    const policy = process.env.NODE_ENV === "production" ? siteContentSecurityPolicy(pilot ? null : authOrigin) : baseContentSecurityPolicy;
    return [{ source: "/(.*)", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Content-Security-Policy", value: policy },
    ] }, ...(pilot && process.env.NODE_ENV === "production" ? [{
      source: "/app/konto/pilot",
      headers: [{ key: "Content-Security-Policy", value: siteContentSecurityPolicy(authOrigin) }],
    }] : []), {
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
