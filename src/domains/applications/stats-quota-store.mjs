import { Redis } from "ioredis";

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

function positiveLimit(value) {
 return value && /^[1-9]\d{0,6}$/.test(value) ? Number(value) : 0;
}

export function quotaLimits(env) {
 const namespace = env.FLEXEXA_APPLICATION_STATS_QUOTA_NAMESPACE;
 const clientLimit = positiveLimit(env.FLEXEXA_APPLICATION_STATS_CLIENT_LIMIT);
 const globalLimit = positiveLimit(env.FLEXEXA_APPLICATION_STATS_GLOBAL_LIMIT);
 if (!namespace || !/^[a-z0-9-]{1,40}$/.test(namespace) || !clientLimit || !globalLimit || clientLimit > globalLimit) {
  return null;
 }
 return {namespace, clientLimit, globalLimit};
}

export function isQuotaIdentity(value) {
 return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function isQuotaRetry(value) {
 return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 60;
}

export function configuredValkeyUrl(value) {
 if (!value) return null;
 try {
  const url = new URL(value);
  return url.protocol === "rediss:" && url.hostname && url.username && url.password &&
   (url.pathname === "" || url.pathname === "/") && !url.search && !url.hash ? url : null;
 } catch {
  return null;
 }
}

export function createQuotaStore({namespace, clientLimit, globalLimit}, connectionOptions) {
 const keys = `flexexa:{application-stats:${namespace}}`;
 let client;
 let connecting;
 let reconnectAfter = 0;

 async function connect() {
  const options = await connectionOptions();
  const tls = { servername: options.host, rejectUnauthorized: true };
  const next = new Redis({
   ...options, tls, lazyConnect: true, connectTimeout: 1_000, commandTimeout: 1_000,
   retryStrategy: () => null, autoResendUnfulfilledCommands: false, maxRetriesPerRequest: 0,
   enableOfflineQueue: false, enableReadyCheck: false,
  });
  // Callers log only their normalized error code.
  next.on("error", () => {});
  client = next;
  await next.connect();
 }

 return async identity => {
  if (!isQuotaIdentity(identity)) throw new Error("INVALID_STATS_IDENTITY");
  if (client?.status !== "ready") {
   if (!connecting && Date.now() >= reconnectAfter) {
    client?.disconnect();
    connecting = connect().catch(error => {
     client?.disconnect();
     reconnectAfter = Date.now() + 1_000;
     throw error;
    }).finally(() => { connecting = undefined; });
   }
   await connecting;
  }
  if (client?.status !== "ready") throw new Error("STATS_QUOTA_NOT_CONNECTED");
  return client.eval(admit, 2, `${keys}:global`, `${keys}:client:${identity}`, globalLimit, clientLimit);
 };
}

export function valkeyPasswordOptions(url) {
 return {
  host: url.hostname,
  port: Number(url.port || "6379"),
  username: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
 };
}
