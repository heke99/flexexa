import "server-only";
import { Redis } from "ioredis";
import { ApplicationError, networkHash } from "./server";

// Both counters occupy one hash slot. An exhausted budget leaves both counters
// intact, including when many distinct clients arrive after the global limit.
const admit = `
local global = tonumber(redis.call('GET', KEYS[1]) or '0')
local client = tonumber(redis.call('GET', KEYS[2]) or '0')
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local reset = (math.floor(now / 60000) + 1) * 60000
if global >= tonumber(ARGV[1]) or client >= tonumber(ARGV[2]) then
  return math.ceil((reset - now) / 1000)
end
redis.call('SET', KEYS[1], global + 1, 'PXAT', reset)
redis.call('SET', KEYS[2], client + 1, 'PXAT', reset)
return 0
`;

function positiveLimit(value: string | undefined) {
 return value && /^[1-9]\d{0,6}$/.test(value) ? Number(value) : 0;
}

function configuredValkeyUrl(value: string | undefined) {
 if (!value) return null;
 try {
  const url = new URL(value);
  return url.protocol === "rediss:" && url.hostname && url.username && url.password &&
   (url.pathname === "" || url.pathname === "/") && !url.search && !url.hash ? url : null;
 } catch {
  return null;
 }
}

let client: Redis | undefined;
let connecting: Promise<void> | undefined;
let reconnectAfter = 0;

async function quotaClient(url: URL) {
 if (client?.status === "ready") return client;
 if (!connecting && Date.now() >= reconnectAfter) {
  client?.disconnect();
  const next = new Redis(url.href, {
   tls: { servername: url.hostname, rejectUnauthorized: true },
   lazyConnect: true,
   connectTimeout: 1_000,
   commandTimeout: 1_000,
   retryStrategy: () => null,
   autoResendUnfulfilledCommands: false,
   maxRetriesPerRequest: 0,
   enableOfflineQueue: false,
   enableReadyCheck: false,
  });
  // Only the normalized error code may reach application logs.
  next.on("error", () => {});
  client = next;
  connecting = next.connect().catch((error: unknown) => {
   next.disconnect();
   reconnectAfter = Date.now() + 1_000;
   throw error;
  }).finally(() => { connecting = undefined; });
 }
 await connecting;
 if (client?.status !== "ready") throw new Error("STATS_QUOTA_NOT_CONNECTED");
 return client;
}

export async function requireStatsQuota(request: Request) {
 const enabled = process.env.FLEXEXA_APPLICATION_STATS_QUOTA;
 if (enabled === undefined || enabled === "false") return;
 const url = configuredValkeyUrl(process.env.FLEXEXA_APPLICATION_STATS_VALKEY_URL);
 const namespace = process.env.FLEXEXA_APPLICATION_STATS_QUOTA_NAMESPACE;
 const globalLimit = positiveLimit(process.env.FLEXEXA_APPLICATION_STATS_GLOBAL_LIMIT);
 const clientLimit = positiveLimit(process.env.FLEXEXA_APPLICATION_STATS_CLIENT_LIMIT);
 if (enabled !== "true" || !url || !namespace || !/^[a-z0-9-]{1,40}$/.test(namespace) ||
   !clientLimit || !globalLimit || clientLimit > globalLimit) {
  throw new ApplicationError("STATS_QUOTA_NOT_CONFIGURED", 503);
 }

 const keys = `flexexa:{application-stats:${namespace}}`;
 const identity = networkHash(request, "applications-stats-network");
 let retry: unknown;
 try {
  const connection = await quotaClient(url);
  retry = await connection.eval(admit, 2, `${keys}:global`, `${keys}:client:${identity}`, globalLimit, clientLimit);
 } catch {
  throw new ApplicationError("STATS_QUOTA_UNAVAILABLE", 503);
 }
 if (typeof retry !== "number" || !Number.isInteger(retry) || retry < 0 || retry > 60) {
  throw new ApplicationError("INVALID_STATS_QUOTA_RESPONSE", 503);
 }
 if (retry !== 0) throw new ApplicationError("STATS_RATE_LIMITED", 429, String(retry));
}
