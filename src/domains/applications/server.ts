import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
export function settings(){const url=process.env.FLEXEXA_SUPABASE_URL;const key=process.env.FLEXEXA_SUPABASE_KEY;const secret=process.env.FLEXEXA_WAITLIST_SECRET;if(!url||!key||!secret)throw Error("APPLICATIONS_NOT_CONFIGURED");return {url,key,secret};}
type ServerAction = "stats" | "submit" | "claim_email" | "claim_test_email" | "finish_email" | "cleanup";
type AdminAction = "owner_login" | "admin_list" | "platform_inventory";

export class ApplicationError extends Error {
 readonly code: string;
 readonly status: number;
 readonly retryAfter: string | undefined;

 constructor(code: string, status: number, retryAfter?: string) {
  super(code);
  this.code = code;
  this.status = status;
  this.retryAfter = retryAfter;
 }
}

export function limitedApplicationResponse(response: Response) {
 const retry = response.headers.get("retry-after");
 const seconds = retry !== null && /^\d{1,5}$/.test(retry) ? Number(retry) : undefined;
 return new ApplicationError("RATE_LIMITED", 429, seconds !== undefined && seconds <= 86400 ? String(seconds) : undefined);
}

export async function readEmailReceipt(response: Response): Promise<string> {
 const result: unknown = await response.json().catch(() => null);
 if (!result || typeof result !== "object" || !("id" in result) ||
     typeof result.id !== "string" || !/^[\w-]{1,100}$/.test(result.id)) {
  throw new ApplicationError("INVALID_EMAIL_RECEIPT", 502);
 }
 return result.id;
}

async function callRpc<T>(action: ServerAction | AdminAction, data: Record<string, unknown>, token?: string): Promise<T> {
 const { url, key, secret } = settings();
 let response: Response;
 try {
  response = await fetch(url + "/functions/v1/flexexa-applications", {
   method: "POST",
   headers: { apikey: key, ...(token && { Authorization: `Bearer ${token}` }), "Content-Type": "application/json" },
   body: JSON.stringify({ action, secret, data }),
   cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
  });
 } catch (error) {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
   throw new ApplicationError("UPSTREAM_TIMEOUT", 504);
  }
  throw new ApplicationError("UPSTREAM_UNAVAILABLE", 503);
 }
 if (token && response.status === 401) throw new ApplicationError("UNAUTHENTICATED", 401);
 if (token && response.status === 403) throw new ApplicationError("ACCESS_DENIED", 403);
 if (response.status === 429) throw limitedApplicationResponse(response);
 if (response.status === 502) throw new ApplicationError("INVALID_GATEWAY_RESPONSE", 502);
 if (response.status === 504) throw new ApplicationError("UPSTREAM_TIMEOUT", 504);
 if (!response.ok) throw new ApplicationError("DATABASE_UNAVAILABLE", 503);
 try { return await response.json(); }
 catch { throw new ApplicationError("INVALID_DATABASE_RESPONSE", 502); }
}

export function rpc<T = Record<string, unknown>>(action: ServerAction, data: Record<string, unknown> = {}): Promise<T> {
 return callRpc<T>(action, data);
}

export function isAdminAccessToken(token: unknown): token is string {
 return typeof token === "string" && token.length <= 16384 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
}

export async function adminRpc<T = Record<string, unknown>>(action: AdminAction, token: string, data: Record<string, unknown> = {}): Promise<T> {
 if (!isAdminAccessToken(token)) {
  throw new ApplicationError("UNAUTHENTICATED", 401);
 }
 return callRpc<T>(action, data, token);
}

export function reportApplicationFailure(action: string, error: unknown) {
 const failure = error instanceof ApplicationError ? error : new ApplicationError("APPLICATION_FAILURE", 503);
 const requestId = crypto.randomUUID();
 console.error(JSON.stringify({ event: "applications.failure", action, code: failure.code, requestId }));
 const headers = new Headers({ "Cache-Control": "no-store" });
 if (failure.retryAfter !== undefined) headers.set("Retry-After", failure.retryAfter);
 return { failure, requestId, headers };
}

export function networkHash(request: Request, scope = "applications-network") {
 // Vercel owns this header at its ingress. Every other environment shares a
 // conservative bucket until it has an explicitly configured trusted source.
 const address = process.env.VERCEL === "1" ? request.headers.get("x-vercel-forwarded-for")?.trim() : undefined;
 const identity = address && isIP(address) ? address : "unknown";
 return createHmac("sha256", settings().secret).update(scope + ":" + identity).digest("hex");
}

export function applicationTestStatus(email: string): boolean | null {
 const configured = process.env.VERCEL_ENV === "preview"
  ? process.env.FLEXEXA_APPLICATION_TEST_EMAIL?.trim().toLowerCase()
  : undefined;
 if (email === configured) {
  return /^delivered(?:\+[a-z0-9][a-z0-9._-]{0,53})?@resend\.dev$/.test(email) ? true : null;
 }
 return email.endsWith("@resend.dev") ? null : false;
}

export function validOrigin(request:Request){return request.headers.get("origin")===new URL(request.url).origin;}

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const mailboxPattern = /^[^\s@\p{Cc}\p{Cs}]+@[^\s@\p{Cc}\p{Cs}]+\.[^\s@\p{Cc}\p{Cs}]+$/u;

function parseEmailClaim(value: unknown) {
 if (!value || typeof value !== "object" || Array.isArray(value)) return null;
 const { id, claim_token, payload } = value as Record<string, unknown>;
 if (typeof id !== "string" || !uuidPattern.test(id) ||
     typeof claim_token !== "string" || !uuidPattern.test(claim_token) ||
     !payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 5) return null;
 const { from, reply_to, to, subject, text } = payload as Record<string, unknown>;
 if (typeof from !== "string" || !from.trim() || /[\p{Cc}\p{Cs}]/u.test(from) ||
     typeof reply_to !== "string" || !mailboxPattern.test(reply_to) ||
     !Array.isArray(to) || to.length !== 1 || typeof to[0] !== "string" || !mailboxPattern.test(to[0]) ||
     typeof subject !== "string" || !subject.trim() || /[\p{Cc}\p{Cs}]/u.test(subject) ||
     typeof text !== "string" || !text.trim()) return null;
 // Keep the serialized payload unchanged when retrying under the same provider key.
 return { id, claim_token, payload, recipient: to[0] };
}

export async function sendPendingEmails(max = 5, testRecipient?: string) {
 let sent = 0;
 for (let i = 0; i < max; i++) {
  const claim = testRecipient === undefined
   ? await rpc<unknown>("claim_email")
   : await rpc<unknown>("claim_test_email", { email: testRecipient });
  if (claim === null) break;
  const job = parseEmailClaim(claim);
  if (!job || (testRecipient !== undefined && job.recipient !== testRecipient)) {
   throw new ApplicationError("INVALID_EMAIL_CLAIM", 502);
  }

  let outcome = "retry";
  let error = "TRANSPORT_UNCERTAIN";
  let providerId: string | undefined;
  let retryFailure: ApplicationError | undefined;
  try {
   const key = process.env.RESEND_API_KEY;
   if (!key) throw new ApplicationError("EMAIL_NOT_CONFIGURED", 503);
   const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
     Authorization: `Bearer ${key}`,
     "Content-Type": "application/json",
     "Idempotency-Key": `flexexa-application-${job.id}`,
    },
    body: JSON.stringify(job.payload),
    redirect: "error",
    signal: AbortSignal.timeout(12000),
   });
   if (response.ok) {
    providerId = await readEmailReceipt(response);
    outcome = "sent";
    error = "";
   } else {
    outcome = response.status === 429 || response.status >= 500 ? "retry" : "permanent";
    error = `EMAIL_HTTP_${response.status}`;
    if (outcome === "retry") {
     retryFailure = response.status === 429
      ? new ApplicationError(error, 429, limitedApplicationResponse(response).retryAfter)
      : new ApplicationError(error, 503);
    }
   }
  } catch (cause) {
   // A timeout is uncertain. Preserve the same idempotency key for a bounded retry.
   retryFailure = cause instanceof ApplicationError ? cause : new ApplicationError("TRANSPORT_UNCERTAIN", 503);
   error = retryFailure.code;
  }

  const completion = await rpc<{ updated: number } | null>("finish_email", {
   id: job.id,
   claim_token: job.claim_token,
   outcome,
   error,
   ...(providerId && { provider_id: providerId }),
  });
  if (completion?.updated !== 0 && completion?.updated !== 1) {
   throw new ApplicationError("INVALID_EMAIL_COMPLETION", 502);
  }
  if (completion.updated === 1 && outcome === "sent") sent++;
  // Only report the upstream retry after acknowledging its outcome to the queue.
  if (retryFailure) throw retryFailure;
 }
 return sent;
}
