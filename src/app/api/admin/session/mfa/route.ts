import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { adminCookieOptions, adminInventoryCookie, beginAdminInventoryMfa, verifyAdminInventoryMfa } from "@/domains/applications/admin-mfa";
import { ApplicationError, reportApplicationFailure, validOrigin } from "@/domains/applications/server";

const headers = { "Cache-Control":"private, no-store", Vary:"Cookie" };

async function input(request: Request) {
 if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return null;
 const reader = request.body?.getReader();
 if (!reader) return null;
 try {
  const bytes = new Uint8Array(1024);
  let size = 0;
  while (true) {
   const { done, value } = await reader.read();
   if (done) break;
   if (size + value.length > bytes.length) {
    await reader.cancel();
    return null;
   }
   bytes.set(value,size);
   size += value.length;
  }
  const body = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,size)));
  if (body?.action === "challenge" && Object.keys(body).length === 1) return { action:"challenge" } as const;
  if (body?.action === "verify" && Object.keys(body).length === 3 && typeof body.challenge === "string" &&
    typeof body.code === "string" && /^\d{6}$/.test(body.code)) {
   return { action:"verify", challenge:body.challenge as string, code:body.code as string } as const;
  }
 } catch { return null; }
 finally { reader.releaseLock(); }
 return null;
}

export async function POST(request: Request) {
 if (!validOrigin(request)) return NextResponse.json({ error:"ACCESS_DENIED" },{status:403,headers});
 const token = (await cookies()).get("flexexa_admin")?.value;
 if (!token) return NextResponse.json({ error:"UNAUTHENTICATED" },{status:401,headers});
 const body = await input(request);
 if (!body) return NextResponse.json({ error:"INVALID_INPUT" },{status:400,headers});
 try {
  if (body.action === "challenge") {
   return NextResponse.json({ challenge:await beginAdminInventoryMfa(token) },{headers});
  }
  const upgrade = await verifyAdminInventoryMfa(token,body.challenge,body.code);
  const response = NextResponse.json({ verified:true },{headers});
  response.cookies.set(adminInventoryCookie,upgrade.value,{...adminCookieOptions,maxAge:upgrade.maxAge});
  return response;
 } catch (error) {
  if (error instanceof ApplicationError && error.status < 500) {
   return NextResponse.json({error:error.code},{status:error.status,headers:{
    ...headers,...(error.retryAfter && {"Retry-After":error.retryAfter}),
   }});
  }
  const failure = reportApplicationFailure("admin_inventory_mfa",error);
  return NextResponse.json({error:"MFA_UNAVAILABLE",requestId:failure.requestId},{status:failure.failure.status,headers});
 }
}
