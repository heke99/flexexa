import "server-only";

import { inspectCustomerPreview } from "@/lib/customer-preview-settings";

export function customerAccountConfig() {
  const preview = inspectCustomerPreview(process.env);
  return preview.state === "enabled" && preview.config.pilotAccounts === null ? preview.config : null;
}

export function customerPilotConfig() {
  const preview = inspectCustomerPreview(process.env);
  if (preview.state !== "enabled" || !preview.config.pilotAccounts) return null;
  const { authUrl, publishableKey } = preview.config;
  return { authUrl, publishableKey };
}
