import "server-only";
import { ApplicationError, networkHash } from "./server";
import { configuredValkeyUrl, createQuotaStore, isQuotaRetry, quotaLimits, valkeyPasswordOptions } from "./stats-quota-store.mjs";
import { createLambdaQuotaInvoker } from "./stats-quota-lambda";

type AcquireQuota = (identity: string) => Promise<unknown>;
let acquireQuota: AcquireQuota | undefined;

function configuredQuota(mode: string): AcquireQuota {
 if (mode === "lambda") {
  const invoke = createLambdaQuotaInvoker(process.env);
  if (invoke) return invoke;
 }
 if (mode === "direct") {
  const url = configuredValkeyUrl(process.env.FLEXEXA_APPLICATION_STATS_VALKEY_URL);
  const limits = quotaLimits(process.env);
  if (url && limits) return createQuotaStore(limits, () => valkeyPasswordOptions(url));
 }
 throw new ApplicationError("STATS_QUOTA_NOT_CONFIGURED", 503);
}

export async function requireStatsQuota(request: Request) {
 const enabled = process.env.FLEXEXA_APPLICATION_STATS_QUOTA;
 if (enabled === undefined || enabled === "false") return;
 if (enabled !== "true") throw new ApplicationError("STATS_QUOTA_NOT_CONFIGURED", 503);
 acquireQuota ??= configuredQuota(process.env.FLEXEXA_APPLICATION_STATS_QUOTA_MODE ?? "direct");
 const identity = networkHash(request, "applications-stats-network");
 let retry: unknown;
 try {
  retry = await acquireQuota(identity);
 } catch {
  throw new ApplicationError("STATS_QUOTA_UNAVAILABLE", 503);
 }
 if (!isQuotaRetry(retry)) throw new ApplicationError("INVALID_STATS_QUOTA_RESPONSE", 503);
 if (retry !== 0) throw new ApplicationError("STATS_RATE_LIMITED", 429, String(retry));
}
