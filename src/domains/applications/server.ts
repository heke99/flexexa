import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
export function settings(){const url=process.env.FLEXEXA_SUPABASE_URL;const key=process.env.FLEXEXA_SUPABASE_KEY;const secret=process.env.FLEXEXA_WAITLIST_SECRET;if(!url||!key||!secret)throw Error("APPLICATIONS_NOT_CONFIGURED");return {url,key,secret};}
type ServerAction = "stats" | "submit" | "claim_email" | "finish_email" | "cleanup";
type AdminAction = "owner_login" | "admin_list";

export class ApplicationError extends Error {
 readonly code: string;
 readonly status: number;

 constructor(code: string, status: number) {
  super(code);
  this.code = code;
  this.status = status;
 }
}

function serviceKey() {
 const key = process.env.FLEXEXA_APPLICATIONS_SERVICE_KEY;
 if (!key || /^(sb_publishable_|anon)/.test(key)) throw new ApplicationError("APPLICATIONS_NOT_CONFIGURED", 503);
 return key;
}

async function upstream(url: string, options: RequestInit) {
 try {
  return await fetch(url, { ...options, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) });
 } catch (error) {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
   throw new ApplicationError("UPSTREAM_TIMEOUT", 504);
  }
  throw new ApplicationError("UPSTREAM_UNAVAILABLE", 503);
 }
}

async function callRpc<T>(name: string, body: Record<string, unknown>): Promise<T> {
 const { url } = settings();
 const key = serviceKey();
 const response = await upstream(url + "/rest/v1/rpc/" + name, {
  method: "POST",
  headers: { apikey: key, ...(!key.startsWith("sb_secret_") && { Authorization: `Bearer ${key}` }), "Content-Type": "application/json" },
  body: JSON.stringify(body),
 });
 if (response.status === 429) throw new ApplicationError("RATE_LIMITED", 429);
 if (name === "flexexa_applications_admin" && response.status === 403) {
  throw new ApplicationError("ACCESS_DENIED", 403);
 }
 if (!response.ok) throw new ApplicationError("DATABASE_UNAVAILABLE", 503);
 try { return await response.json(); }
 catch { throw new ApplicationError("INVALID_DATABASE_RESPONSE", 502); }
}

export async function rpc<T = Record<string, unknown>>(action: ServerAction, data: Record<string, unknown> = {}): Promise<T> {
 const { secret } = settings();
 return callRpc<T>("flexexa_applications", { p_action: action, p_secret: secret, p_data: data });
}

export async function adminRpc<T = Record<string, unknown>>(action: AdminAction, token: string, data: Record<string, unknown> = {}): Promise<T> {
 const { url, key, secret } = settings();
 if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) || token.length > 16384) {
  throw new ApplicationError("UNAUTHENTICATED", 401);
 }
 const response = await upstream(url + "/auth/v1/user", { headers: { apikey: key, Authorization: `Bearer ${token}` } });
 if (response.status === 401 || response.status === 403) throw new ApplicationError("UNAUTHENTICATED", 401);
 if (response.status === 429) throw new ApplicationError("RATE_LIMITED", 429);
 if (!response.ok) throw new ApplicationError("AUTH_UNAVAILABLE", 503);
 const user = await response.json().catch(() => null);
 if (!user || typeof user.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user.id)) {
  throw new ApplicationError("INVALID_AUTH_RESPONSE", 502);
 }
 return callRpc<T>("flexexa_applications_admin", { p_action: action, p_secret: secret, p_actor: user.id, p_data: data });
}

export function reportApplicationFailure(action: string, error: unknown) {
 const failure = error instanceof ApplicationError ? error : new ApplicationError("APPLICATION_FAILURE", 503);
 const requestId = crypto.randomUUID();
 console.error(JSON.stringify({ event: "applications.failure", action, code: failure.code, requestId }));
 return { failure, requestId };
}

export function networkHash(request: Request) {
 // Vercel owns this header at its ingress. Every other environment shares a
 // conservative bucket until it has an explicitly configured trusted source.
 const address = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for")?.trim() : undefined;
 const identity = address && isIP(address) ? address : "unknown";
 return createHmac("sha256", settings().secret).update("applications-network:" + identity).digest("hex");
}
export function validOrigin(request:Request){return request.headers.get("origin")===new URL(request.url).origin;}
export async function sendPendingEmails(max=5){let sent=0;for(let i=0;i<max;i++){
 const job=await rpc<{id:string;claim_token:string;payload:unknown}|null>("claim_email");if(!job)break;
 let outcome="retry",error="TRANSPORT_UNCERTAIN",provider_id:string|undefined;
 try{const key=process.env.RESEND_API_KEY;if(!key)throw new ApplicationError("EMAIL_NOT_CONFIGURED", 503);const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json","Idempotency-Key":`flexexa-application-${job.id}`},body:JSON.stringify(job.payload),signal:AbortSignal.timeout(12000)});
 if(response.ok){const result=await response.json();if(typeof result.id!=="string")throw new ApplicationError("INVALID_EMAIL_RECEIPT", 502);provider_id=result.id;outcome="sent";error="";sent++;}else{outcome=response.status===429||response.status>=500?"retry":"permanent";error=`EMAIL_HTTP_${response.status}`;}
 }catch(cause){
  // A timeout is uncertain; preserve the same idempotency key for a bounded retry.
  const {failure} = reportApplicationFailure("send_email", cause instanceof ApplicationError ? cause : new ApplicationError("TRANSPORT_UNCERTAIN", 503));
  error = failure.code;
 }
 await rpc("finish_email",{id:job.id,claim_token:job.claim_token,outcome,error,...(provider_id?{provider_id}:{})});
 if(outcome==="retry")break;
 }return sent;}
