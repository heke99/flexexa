import { siteBrand } from "@/lib/site-brand";
import {cookies} from "next/headers";
import {NextResponse} from "next/server";
import {adminCookieOptions,adminInventoryCookie,inventoryTokenForLogout} from "@/domains/applications/admin-mfa";
import {randomUUID} from "node:crypto";
import {JsonRequestError,readBoundedJson} from "@/lib/bounded-json-request";
import {isCustomerResourceId} from "@/lib/customer-accounts";
import {settings,adminRpc,isAdminAccessToken,validOrigin,ApplicationError,reportApplicationFailure,limitedApplicationResponse,readEmailReceipt} from "@/domains/applications/server";
export const maxDuration=60;

async function requestAdminDependency(url: string, init: RequestInit, dependency: "AUTH" | "OWNER_LINK" | "EMAIL_PROVIDER") {
 try {
  return await fetch(url, { ...init, redirect: "error" });
 } catch (error) {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
   throw new ApplicationError(`${dependency}_TIMEOUT`, 504);
  }
  throw new ApplicationError(`${dependency}_UNAVAILABLE`, 503);
 }
}

const loginHeaders = { "Cache-Control": "private, no-store" };
type LoginInput = {mode:"token"; tokenHash:string} | {mode:"password"; email:string; password:string} | {mode:"link"; email:string};

function isOwnerLinkToken(value: unknown): value is string {
 return typeof value === "string" && /^[a-f0-9]{40,128}$/i.test(value);
}

async function readAuthReceipt(response: Response): Promise<Record<string, unknown>> {
 const body: unknown = await response.json().catch(() => null);
 if (!body || typeof body !== "object" || Array.isArray(body)) {
  throw new ApplicationError("INVALID_AUTH_RESPONSE", 502);
 }
 return body as Record<string, unknown>;
}

function loginInput(body: unknown): LoginInput | null {
 if (!body || typeof body !== "object" || Array.isArray(body)) return null;
 const {email, password, token_hash: token} = body as Record<string, unknown>;
 if (password != null && (typeof password !== "string" || password.length > 128)) return null;
 if (token != null && token !== "") {
  if (password || !isOwnerLinkToken(token)) return null;
  return {mode:"token",tokenHash:token};
 }
 if (typeof email !== "string") return null;
 const normalized = email.trim().toLowerCase();
 if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(normalized)) return null;
 return password ? {mode:"password",email:normalized,password} : {mode:"link",email:normalized};
}

export async function POST(request:Request){
 if(!validOrigin(request))return NextResponse.json({error:"Nekad åtkomst"},{status:403,headers:loginHeaders});
 if(request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")
  return NextResponse.json({error:"JSON krävs."},{status:415,headers:loginHeaders});
 try{
  const input=loginInput(await readBoundedJson(request,8192));
  if(!input)return NextResponse.json({error:"Ogiltiga inloggningsuppgifter."},{status:400,headers:loginHeaders});
  const c=settings();
  if(input.mode!=="link"){
   const path=input.mode==="password"?"/auth/v1/token?grant_type=password":"/auth/v1/verify";
   const credentials=input.mode==="password"?{email:input.email,password:input.password}:{token_hash:input.tokenHash,type:"email"};
   const verified=await requestAdminDependency(c.url+path,{method:"POST",headers:{apikey:c.key,"Content-Type":"application/json"},body:JSON.stringify(credentials),cache:"no-store",signal:AbortSignal.timeout(15000)}, "AUTH");
   if(verified.status===429)throw limitedApplicationResponse(verified);
   if(!verified.ok)throw new ApplicationError(verified.status>=500?"AUTH_UNAVAILABLE":"UNAUTHENTICATED",verified.status>=500?503:401);
   const { access_token: token, expires_in: lifetime } = await readAuthReceipt(verified);
   if (!isAdminAccessToken(token) || typeof lifetime !== "number" || !Number.isSafeInteger(lifetime) || lifetime < 1) {
    throw new ApplicationError("INVALID_AUTH_RESPONSE", 502);
   }
   await adminRpc("owner_login", token);
   await adminRpc("admin_list", token, { page: 0 });
   const response = NextResponse.json({ ok: true }, { headers: loginHeaders });
   response.cookies.set("flexexa_admin", token, {
    httpOnly: true, secure: true, sameSite: "strict", path: "/api/admin", maxAge: Math.min(lifetime, 3600),
   });
   return response;
  }
  const {email}=input;
  const configuredEmail=process.env.FLEXEXA_ADMIN_EMAIL?.trim().toLowerCase();
  if(!configuredEmail)throw new ApplicationError("ADMIN_EMAIL_NOT_CONFIGURED",503);
  if(email!==configuredEmail)return NextResponse.json({message:"Om adressen är behörig skickas en inloggningslänk."},{headers:loginHeaders});
  const mailKey=process.env.RESEND_API_KEY;
  const configuredOrigin=process.env.FLEXEXA_ADMIN_ORIGIN;
  if(!mailKey || !configuredOrigin)throw new ApplicationError("ADMIN_EMAIL_NOT_CONFIGURED",503);
  const returnUrl=new URL(configuredOrigin);
  if(returnUrl.protocol!=="https:"||returnUrl.username||returnUrl.password||returnUrl.origin!==configuredOrigin||new URL(request.url).origin!==returnUrl.origin)
   throw new ApplicationError("INVALID_ADMIN_ORIGIN",503);
  returnUrl.pathname="/admin";
  const generated=await requestAdminDependency(c.url+"/functions/v1/flexexa-owner-auth",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret:c.secret,email}),cache:"no-store",signal:AbortSignal.timeout(20000)}, "OWNER_LINK");
  if(generated.status===429)throw limitedApplicationResponse(generated);
  if(!generated.ok)throw new ApplicationError("OWNER_LINK_UNAVAILABLE",503);
  const { token_hash: tokenHash, email: linkedEmail } = await readAuthReceipt(generated);
  if (!isOwnerLinkToken(tokenHash) || linkedEmail !== email) throw new ApplicationError("INVALID_AUTH_RESPONSE", 502);
  returnUrl.hash = new URLSearchParams({ token_hash: tokenHash }).toString();
  const sent=await requestAdminDependency("https://api.resend.com/emails",{method:"POST",headers:{Authorization:`Bearer ${mailKey}`,"Content-Type":"application/json","Idempotency-Key":`flexexa-owner-${randomUUID()}`},body:JSON.stringify({from:siteBrand.name+" via Trafexa Nordic <info@trafexa.com>",to:[email],reply_to:siteBrand.contactEmail,subject:"Logga in som superadmin på "+siteBrand.name,text:`Öppna länken och välj Bekräfta inloggning:\n\n${returnUrl.href}\n\nLänken är personlig, gäller en gång och slutar gälla efter en timme. Dela den inte. Begär en ny länk om den har gått ut.\n\n${siteBrand.name} / Trafexa Nordic AB`}),signal:AbortSignal.timeout(15000)}, "EMAIL_PROVIDER");
  if(sent.status===429)throw limitedApplicationResponse(sent);
  if(!sent.ok)throw new ApplicationError("EMAIL_PROVIDER_ERROR",503);
  await readEmailReceipt(sent);
  return NextResponse.json({message:"En inloggningslänk har skickats. Kontrollera även skräpposten."},{headers:loginHeaders});
 }catch(error){
  if(error instanceof JsonRequestError)return NextResponse.json({error:error.message},{status:error.status,headers:loginHeaders});
  const safe=error instanceof ApplicationError?error:new ApplicationError("ADMIN_LOGIN_FAILED",503);
  const {requestId,headers}=reportApplicationFailure("admin_login",safe);
  const message = safe.status === 429 ? "För många inloggningsförsök. Försök igen senare."
   : safe.status < 500 ? "Inloggningen kunde inte verifieras. Begär en ny länk."
   : "Inloggningstjänsten är tillfälligt otillgänglig.";
  return NextResponse.json({error:message,requestId},{status:safe.status,headers});
 }
}
function hasScopedLogoutSession(token: unknown): token is string {
 if (!isAdminAccessToken(token)) return false;
 try {
  // GoTrue can fall back to global logout without a session claim. It still verifies the token.
  const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"));
  return isCustomerResourceId(claims?.session_id);
 } catch {
  return false;
 }
}

async function revokeAdminSession(token: string) {
 const { url, key } = settings();
 const result = await requestAdminDependency(url + "/auth/v1/logout?scope=local", {
  method: "POST", headers: { apikey: key, Authorization: "Bearer " + token },
  cache: "no-store", signal: AbortSignal.timeout(8000),
 }, "AUTH");
 if (result.status === 204) return;
 if (result.status === 429) throw limitedApplicationResponse(result);
 const body = result.status === 401 || result.status === 403 ? await result.json().catch(() => null) : null;
 const reason = body?.error_code;
 if (reason === "bad_jwt" || reason === "session_not_found" || reason === "user_not_found") return reason;
 throw new ApplicationError("AUTH_LOGOUT_UNAVAILABLE", 503);
}

export async function DELETE(request: Request) {
 const headers = { ...loginHeaders, Vary: "Cookie" };
 if (!validOrigin(request)) return NextResponse.json({ error: "Nekad åtkomst" }, { status: 403, headers });
 try {
  const stored = await cookies();
  const token = stored.get("flexexa_admin")?.value;
  if (hasScopedLogoutSession(token) && await revokeAdminSession(token) === "bad_jwt") {
   // The inventory cookie binds a newer token from the same verified Auth session.
   const proof = inventoryTokenForLogout(token,stored.get(adminInventoryCookie)?.value);
   if (hasScopedLogoutSession(proof)) await revokeAdminSession(proof);
  }
  const response = NextResponse.json({ ok: true }, { headers });
  response.cookies.set("flexexa_admin", "", { ...adminCookieOptions, maxAge: 0 });
  response.cookies.set(adminInventoryCookie, "", { ...adminCookieOptions, maxAge: 0 });
  return response;
 } catch (error) {
  const { failure, requestId, headers: responseHeaders } = reportApplicationFailure("admin_logout", error);
  responseHeaders.set("Vary", "Cookie");
  return NextResponse.json({ error: "Utloggningen kunde inte bekräftas.", requestId }, {
   status: failure.status, headers: responseHeaders,
  });
 }
}

export async function PATCH(request: Request) {
 const headers = { "Cache-Control": "private, no-store" };
 if (!validOrigin(request)) return NextResponse.json({error:"Nekad åtkomst"},{status:403,headers});
 const token = (await cookies()).get("flexexa_admin")?.value;
 if (!token) return NextResponse.json({error:"Logga in på nytt."},{status:401,headers});
 try {
  await adminRpc("admin_list", token, {page:0});
  const body = await request.json().catch(() => null);
  const password: unknown = body?.password;
  if (typeof password !== "string" || password.length < 12 || password.length > 128) {
   return NextResponse.json({error:"Använd 12–128 tecken."},{status:400,headers});
  }
  const {url,key} = settings();
  const response = await requestAdminDependency(url + "/auth/v1/user", {
   method:"PUT", headers:{apikey:key,Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
   body:JSON.stringify({password}), cache:"no-store", signal:AbortSignal.timeout(15_000),
  }, "AUTH");
  if (response.status === 429) throw limitedApplicationResponse(response);
  if (response.status === 401) throw new ApplicationError("UNAUTHENTICATED",401);
  if (response.status === 403) throw new ApplicationError("ACCESS_DENIED",403);
  if (response.status === 400 || response.status === 422) {
   return NextResponse.json({error:"Lösenordet kunde inte sparas. Logga in med en ny länk och försök igen."},
    {status:400,headers});
  }
  if (!response.ok) throw new ApplicationError("AUTH_UNAVAILABLE",503);
  return NextResponse.json({message:"Lösenordet är sparat."},{headers});
 } catch (error) {
  if (error instanceof ApplicationError && error.status === 401) {
   return NextResponse.json({error:"Logga in på nytt."},{status:401,headers});
  }
  if (error instanceof ApplicationError && error.status === 403) {
   return NextResponse.json({error:"Nekad åtkomst"},{status:403,headers});
  }
  const {failure,requestId,headers: failureHeaders} = reportApplicationFailure("admin_password_change",error);
  const message = failure.status === 429 ? "För många försök. Försök igen senare." : "Lösenordstjänsten är tillfälligt otillgänglig.";
  return NextResponse.json({error:message,requestId},{status:failure.status,headers:failureHeaders});
 }
}
