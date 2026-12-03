import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { createQuotaStore, isQuotaIdentity, isQuotaRetry, quotaLimits } from "../../../src/domains/applications/stats-quota-store.mjs";

export function createBridgeHandler(limits, connectionOptions) {
 const acquire = createQuotaStore(limits, connectionOptions);
 return async event => {
  if (!event || !Object.hasOwn(event, "identity") || Object.keys(event).length !== 1 || !isQuotaIdentity(event.identity)) {
   throw new Error("INVALID_STATS_IDENTITY");
  }
  let retry;
  try {
   retry = await acquire(event.identity);
  } catch {
   throw new Error("STATS_QUOTA_UNAVAILABLE");
  }
  if (!isQuotaRetry(retry)) throw new Error("INVALID_STATS_QUOTA_RESPONSE");
  return retry;
 };
}

export async function iamValkeyOptions(env) {
 const host = env.FLEXEXA_APPLICATION_STATS_CACHE_HOST;
 const cache = env.FLEXEXA_APPLICATION_STATS_CACHE_NAME;
 const username = env.FLEXEXA_APPLICATION_STATS_CACHE_USER;
 const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = env;
 const identifier = /^flexexa-(?:dev|production)-application-stats-quota$/;
 if (!host || !/^[a-z0-9.-]+\.cache\.amazonaws\.com$/.test(host) ||
   !identifier.test(cache ?? "") || cache !== username || env.AWS_REGION !== "eu-north-1" ||
   !accessKeyId || !secretAccessKey || !sessionToken) {
  throw new Error("STATS_QUOTA_IAM_NOT_CONFIGURED");
 }
 // ElastiCache IAM signs a request addressed to the replication group's
 // identifier. The real connection still uses its managed TLS DNS endpoint.
 const signer = new SignatureV4({
  service: "elasticache", region: env.AWS_REGION, sha256: Hash.bind(null, "sha256"),
  credentials: {accessKeyId, secretAccessKey, sessionToken},
 });
 const request = await signer.presign({
  method: "GET", protocol: "http:", hostname: cache, path: "/",
  headers: {host: cache}, query: {Action: "connect", User: username},
 }, {expiresIn: 900});
 const query = new URLSearchParams();
 for (const [name, value] of Object.entries(request.query)) query.set(name, value);
 return {host, port: 6379, username, password: `${cache}/?${query}`};
}

let bridge;
export async function handler(event) {
 if (!bridge) {
  const limits = quotaLimits(process.env);
  if (!limits) throw new Error("STATS_QUOTA_NOT_CONFIGURED");
  bridge = createBridgeHandler(limits, () => iamValkeyOptions(process.env));
 }
 return bridge(event);
}
