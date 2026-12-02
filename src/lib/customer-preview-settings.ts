import { httpsOrigin } from "./https-origin.ts";
import { isCustomerResourceId } from "./customer-accounts.ts";

type Environment = Record<string, string | undefined>;

function parsePilotAccounts(raw: string | undefined): ReadonlyMap<string, string> | null {
  if (!raw || raw.length > 8192) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const accounts = new Map<string, string>();
    for (const [subject, account] of Object.entries(parsed)) {
      if (!isCustomerResourceId(subject) || !isCustomerResourceId(account)) return null;
      const key = subject.toLowerCase();
      if (accounts.has(key)) return null;
      accounts.set(key, account.toLowerCase());
    }
    return accounts.size ? accounts : null;
  } catch {
    return null;
  }
}

export function inspectCustomerPreview(env: Environment) {
  const preview = env.FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW;
  const pilot = env.FLEXEXA_CUSTOMER_PILOT_ENABLED;
  const emailOtp = env.FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW;
  const issues = [];
  if (
    (preview !== undefined && preview !== "true" && preview !== "false") ||
    (env.VERCEL_ENV === "production" && preview === "true")
  ) {
    issues.push("FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW");
  }
  if (pilot !== undefined && pilot !== "true" && pilot !== "false") {
    issues.push("FLEXEXA_CUSTOMER_PILOT_ENABLED");
  }
  if ((emailOtp !== undefined && emailOtp !== "true" && emailOtp !== "false") || (emailOtp === "true" && (preview !== "true" || pilot === "true"))) {
    issues.push("FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW");
  }
  if (issues.length) return { state: "invalid" as const, issues };
  if (preview !== "true" && pilot !== "true") return { state: "disabled" as const };

  const authUrl = httpsOrigin(env.FLEXEXA_CUSTOMER_AUTH_URL);
  const apiUrl = httpsOrigin(env.FLEXEXA_CUSTOMER_API_URL);
  const publishableKey = env.FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY;
  const rawPilot = env.FLEXEXA_CUSTOMER_PILOT_ACCOUNTS;
  const pilotAccounts = parsePilotAccounts(rawPilot);
  if (!authUrl) issues.push("FLEXEXA_CUSTOMER_AUTH_URL");
  if (!apiUrl) issues.push("FLEXEXA_CUSTOMER_API_URL");
  if (!publishableKey || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) issues.push("FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY");
  if ((pilot === "true" || rawPilot !== undefined) && !pilotAccounts) {
    issues.push("FLEXEXA_CUSTOMER_PILOT_ACCOUNTS");
  }
  if (!authUrl || !apiUrl || !publishableKey || issues.length) return { state: "invalid" as const, issues };
  return { state: "enabled" as const, config: { authUrl, apiUrl, publishableKey, emailOtpEnabled: emailOtp === "true", pilotAccounts } };
}

const commerceSandboxOrigin = "https://rez0lwot3e.execute-api.eu-north-1.amazonaws.com";

export function customerSandboxGlobalLogoutEnabled(env: Environment) {
  if (env.VERCEL_ENV !== "preview" || env.FLEXEXA_CUSTOMER_SANDBOX_GLOBAL_LOGOUT !== "true") return false;
  const preview = inspectCustomerPreview(env);
  return preview.state === "enabled" && !preview.config.pilotAccounts && preview.config.apiUrl === commerceSandboxOrigin;
}
