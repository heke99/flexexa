import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { verifiedAdminSession } from "../../../supabase/functions/_shared/verified-admin-session.ts";
import { isCustomerResourceId } from "@/lib/customer-accounts";
import { adminRpc, ApplicationError, limitedApplicationResponse, settings } from "./server";

export const adminInventoryCookie = "flexexa_admin_inventory";
export const adminCookieOptions = { httpOnly: true, secure: true, sameSite: "strict", path: "/api/admin" } as const;

function seal(purpose: string, primary: string, value: string) {
 return createHmac("sha256", settings().secret).update(JSON.stringify([purpose, primary, value])).digest("hex");
}

function readSeal(purpose: string, primary: string, value?: string) {
 if (!value || value.length > 3800) return null;
 const separator = value.indexOf(".");
 if (separator !== 64) return null;
 const digest = value.slice(0, separator);
 const content = value.slice(separator + 1);
 if (!/^[0-9a-f]{64}$/.test(digest)) return null;
 return timingSafeEqual(Buffer.from(digest,"hex"), Buffer.from(seal(purpose,primary,content),"hex")) ? content : null;
}

export function inventoryTokenForLogout(primary?: string, value?: string) {
 return primary ? readSeal("admin-inventory", primary, value) : null;
}

export function boundInventoryToken(primary?: string, value?: string) {
 if (!primary) return null;
 const token = inventoryTokenForLogout(primary,value);
 if (!token) return null;
 try {
  const { exp } = JSON.parse(Buffer.from(primary.split(".")[1]!, "base64url").toString("utf8"));
  return Number.isSafeInteger(exp) && exp > Math.floor(Date.now()/1000) ? token : null;
 } catch {
  return null;
 }
}

async function auth(token: string, path: string, input?: object) {
 if (token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new ApplicationError("UNAUTHENTICATED",401);
 const { url, key } = settings();
 let response;
 try {
  response = await fetch(new URL("/auth/v1/" + path,url), {
   headers: { apikey:key, Authorization:"Bearer " + token, ...(input && {"Content-Type":"application/json"}) },
   ...(input && { method:"POST", body:JSON.stringify(input) }),
   signal:AbortSignal.timeout(8000), redirect:"error", cache:"no-store",
  });
 } catch {
  throw new ApplicationError("AUTH_UNAVAILABLE",503);
 }
 if (response.status === 429) throw limitedApplicationResponse(response);
 if (!response.ok) throw response.status >= 500
  ? new ApplicationError("AUTH_UNAVAILABLE",503)
  : new ApplicationError(path.endsWith("/verify") ? "INVALID_CODE" : "ACCESS_DENIED",403);
 try { return await response.json(); }
 catch { throw new ApplicationError("INVALID_AUTH_RESPONSE",502); }
}

async function currentAdmin(token: string) {
 const user = await auth(token, "user");
 const verified = isCustomerResourceId(user?.id) && user.is_anonymous !== true
  ? verifiedAdminSession(token,user.id,settings().url) : null;
 if (!verified) throw new ApplicationError("ACCESS_DENIED",403);
 await adminRpc("admin_list",token,{page:0});
 const factors: unknown[] = Array.isArray(user?.factors) ? user.factors : [];
 return { ...verified, factors: factors.filter((factor): factor is {id:string} => Boolean(
  factor && typeof factor === "object" && "id" in factor && isCustomerResourceId(factor.id) &&
   "factor_type" in factor && factor.factor_type === "totp" && "status" in factor && factor.status === "verified"
 )) };
}

export async function beginAdminInventoryMfa(token: string) {
 const { factors } = await currentAdmin(token);
 const factor = factors[0];
 if (!factor) throw new ApplicationError("TOTP_REQUIRED",403);
 const challenge = await auth(token,`factors/${factor.id}/challenge`,{});
 if (!isCustomerResourceId(challenge?.id) || !Number.isSafeInteger(challenge.expires_at)) {
  throw new ApplicationError("INVALID_AUTH_RESPONSE",502);
 }
 const expires = Math.min(challenge.expires_at,Math.floor(Date.now()/1000)+180);
 if (expires <= Date.now()/1000) throw new ApplicationError("INVALID_AUTH_RESPONSE",502);
 const contents = `${factor.id}.${challenge.id}.${expires}`;
 return seal("admin-inventory-challenge",token,contents) + "." + contents;
}

export async function verifyAdminInventoryMfa(token: string, challenge: string, code: string) {
 const contents = readSeal("admin-inventory-challenge",token,challenge);
 const [factorId, challengeId, deadline, ...extra] = contents?.split(".") ?? [];
 if (!isCustomerResourceId(factorId) || !isCustomerResourceId(challengeId) || !/^\d{10}$/.test(deadline ?? "") ||
  Number(deadline) <= Date.now()/1000 || extra.length) throw new ApplicationError("INVALID_CHALLENGE",400);

 const original = await currentAdmin(token);
 if (!original.factors.some(row=>row.id===factorId)) {
  throw new ApplicationError("ACCESS_DENIED",403);
 }
 const result = await auth(token,`factors/${factorId}/verify`,{challenge_id:challengeId,code});
 const upgraded = result?.access_token;
 if (typeof upgraded !== "string" || upgraded.length > 3700) throw new ApplicationError("INVALID_AUTH_RESPONSE",502);
 const verified = await currentAdmin(upgraded);
 if (verified.assurance !== "aal2" || verified.actor !== original.actor || verified.session !== original.session) {
  throw new ApplicationError("ACCESS_DENIED",403);
 }
 const maxAge = Math.min(3600,verified.expires - Math.floor(Date.now()/1000),original.expires - Math.floor(Date.now()/1000));
 if (maxAge <= 0) throw new ApplicationError("UNAUTHENTICATED",401);
 return { value:seal("admin-inventory",token,upgraded) + "." + upgraded, maxAge };
}
