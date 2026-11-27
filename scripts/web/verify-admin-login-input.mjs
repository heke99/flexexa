import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const owner = "admin@example.invalid";
const testPassword = "old-pass";
const tokenHash = "ae".repeat(28);
const token = "fixture.login.session";
const privateDetail = "private-upstream-auth-receipt";
const providerId = "48ec5763-60c0-465a-bb06-12aa8a2491c9";
const actions = [];
const failures = [];
let sessionReceipt = { access_token: token, expires_in: 120 };
let linkReceipt = { email: owner, token_hash: tokenHash };
let mailStatus = 200;
let mailReceipt = { id: providerId };
const fixture = createServer(async (request, response) => {
 const reply = (result, status = 200) => response.writeHead(status, {"Content-Type":"application/json"}).end(JSON.stringify(result));
 const receipt = result => result === privateDetail ? response.writeHead(200).end(result) : reply(result);
 try {
  const parts = [];
  for await (const chunk of request) parts.push(chunk);
  const input = JSON.parse(Buffer.concat(parts));
  assert.equal(request.method, "POST");
  if (request.url === "/auth/v1/token?grant_type=password") {
   actions.push("password");
   assert.deepEqual(input, {email:owner,password:testPassword});
   return receipt(sessionReceipt);
  }
  if (request.url === "/auth/v1/verify") {
   actions.push("token");
   assert.deepEqual(input, {token_hash:tokenHash,type:"email"});
   return receipt(sessionReceipt);
  }
  if (request.url === "/functions/v1/flexexa-applications") {
   assert.equal(request.headers.authorization, "Bearer " + token);
   assert.ok(input.action === "owner_login" || input.action === "admin_list");
   actions.push(input.action);
   return reply({ok:true});
  }
  if (request.url === "/functions/v1/flexexa-owner-auth") {
   actions.push("link");
   assert.equal(input.email, owner);
   return receipt(linkReceipt);
  }
  assert.equal(request.url, "/fixture-resend");
  actions.push("mail");
  assert.deepEqual(input.to, [owner]);
  assert.match(request.headers["idempotency-key"], /^flexexa-owner-[0-9a-f-]{36}$/);
  const match = input.text.match(/https:\/\/localhost:\d+\/admin#token_hash=[a-f0-9]+/);
  assert.ok(match);
  assert.equal(match[0], `${secureOrigin}/admin#token_hash=${tokenHash}`);
  if (mailStatus === 429) return response.writeHead(429, {"Retry-After":"27"}).end(privateDetail);
  if (mailStatus === 204) return response.writeHead(204).end();
  if (mailStatus !== 200) return reply({error:privateDetail}, mailStatus);
  return receipt(mailReceipt);
 } catch (error) {
  failures.push(error);
  reply({}, 500);
 }
});

async function listen(server) {
 server.listen(0, "127.0.0.1");
 await once(server, "listening");
 return server.address().port;
}

const scratch = mkdtempSync(join(tmpdir(), "fx-admin-login-input-"));
const preload = join(scratch, "fetch-fixture.cjs");
writeFileSync(preload, `
const original=globalThis.fetch;
globalThis.fetch=(input,init)=>{
 const url=new URL(typeof input==="string"||input instanceof URL?input:input.url);
 if(url.href==="https://api.resend.com/emails") return original(process.env.FIXTURE_SUPABASE_URL+"/fixture-resend",init);
 if(url.hostname==="127.0.0.1"||url.hostname==="localhost") return original(input,init);
 throw Error("Unexpected fetch outside loopback");
};
`);
const fixtureUrl = "http://127.0.0.1:" + await listen(fixture);
const probe = createServer();
const port = await listen(probe);
await new Promise(done => probe.close(done));
const base = "http://127.0.0.1:" + port;
const localOrigin = "http://localhost:" + port;
const secureOrigin = "https://localhost:" + port;
const child = spawn(process.execPath,[resolve("node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port)],{
 stdio:["ignore", "pipe", "pipe"],
 env:{...process.env,NODE_OPTIONS:`--require=${preload}`,NEXT_TELEMETRY_DISABLED:"1",
  FIXTURE_SUPABASE_URL:fixtureUrl,FLEXEXA_SUPABASE_URL:fixtureUrl,FLEXEXA_SUPABASE_KEY:"fixture",
  FLEXEXA_WAITLIST_SECRET:"fixture",FLEXEXA_ADMIN_EMAIL:owner,FLEXEXA_ADMIN_ORIGIN:secureOrigin,RESEND_API_KEY:"fixture"},
});
let logs = "";
for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { logs += chunk; });

async function post(status, body, options = {}) {
 const response = await fetch(base + "/api/admin/session", {
  method:"POST",body,signal:AbortSignal.timeout(5_000),
  headers:{Origin:localOrigin,"Content-Type":"application/json",...options.headers},
  ...(options.duplex ? {duplex:"half"} : {}),
 });
 const result = await response.json();
 if (failures.length) throw failures[0];
 assert.equal(response.status, status, JSON.stringify(result));
 assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
 return {response,result};
}

async function expectFailure(body, options, {status, code, expectedActions, retryAfter = null}) {
 const before = actions.length;
 const {response,result} = await post(status, JSON.stringify(body), options);
 assert.equal(response.headers.get("set-cookie"), null);
 assert.equal(response.headers.get("retry-after"), retryAfter);
 assert.match(result.requestId, /^[0-9a-f-]{36}$/);
 const error = status === 429 ? "För många inloggningsförsök. Försök igen senare." : "Inloggningstjänsten är tillfälligt otillgänglig.";
 assert.deepEqual(result,{error,requestId:result.requestId});
 assert.deepEqual(actions.slice(before), expectedActions);
 for (let attempt = 0; attempt < 40 && !logs.includes(result.requestId); attempt++) await delay(25);
 assert.ok(logs.includes(JSON.stringify({event:"applications.failure", action:"admin_login", code, requestId:result.requestId})));
}

function rejectReceipt(body, action, options) {
 return expectFailure(body, options, {status:502, code:"INVALID_AUTH_RESPONSE", expectedActions:[action]});
}

try {
 let ready = false;
 for (let attempt=0; attempt<100 && child.exitCode===null; attempt++) {
  const response = await fetch(base + "/robots.txt", {signal:AbortSignal.timeout(500)}).catch(() => null);
  if (response?.ok) {await response.body.cancel();ready=true;break;}
  await delay(100);
 }
 assert.ok(ready,"Production Next fixture did not start");
 const pass = {email:owner,password:testPassword};
 await post(403, JSON.stringify(pass), {headers:{Origin:"https://wrong.example.invalid"}});
 await post(415, JSON.stringify(pass), {headers:{"Content-Type":"text/plain"}});
 for (const payload of ["{", "null", "[]", JSON.stringify({email:owner,password:{bad:true}}),
   JSON.stringify({...pass,token_hash:tokenHash}), JSON.stringify({token_hash:"no"}),
   JSON.stringify({email:123,password:testPassword}), JSON.stringify({email:owner,password:"x".repeat(129)})]) {
  await post(400,payload);
 }
 const text = new TextEncoder();
 const oversize = new ReadableStream({start(controller){
  controller.enqueue(text.encode('{"email":"' + "å".repeat(3_000)));
  controller.enqueue(text.encode("å".repeat(2_000) + '"}'));
  controller.close();
 }});
 await post(413,oversize,{duplex:true});
 assert.deepEqual(actions,[]);

 const {response:login,result} = await post(200,JSON.stringify({...pass,email:"  ADMIN@EXAMPLE.INVALID  "}),
  {headers:{"Content-Type":"Application/JSON; Charset=UTF-8"}});
 assert.deepEqual(result,{ok:true});
 assert.match(login.headers.get("set-cookie") ?? "",/^flexexa_admin=.*HttpOnly/);
 assert.match(login.headers.get("set-cookie") ?? "",/Max-Age=120\b/);
 sessionReceipt = { access_token: token, expires_in: 7200 };
 const confirmed = await post(200,JSON.stringify({token_hash:tokenHash}));
 assert.match(confirmed.response.headers.get("set-cookie") ?? "",/Max-Age=3600\b/);
 const neutral=await post(200,JSON.stringify({email:"other@example.invalid",password:""}));
 assert.equal(neutral.result.message,"Om adressen är behörig skickas en inloggningslänk.");
 assert.deepEqual(actions,["password","owner_login","admin_list","token","owner_login","admin_list"]);
 const linkOptions = {headers:{Origin:secureOrigin,"x-forwarded-proto":"https"}};
 const linkRequest = {email:owner,password:""};
 const link=await post(200, JSON.stringify(linkRequest), linkOptions);
 assert.deepEqual(link.result,{message:"En inloggningslänk har skickats. Kontrollera även skräpposten."});
 assert.deepEqual(actions.slice(-2),["link","mail"]);
 for (const invalid of [privateDetail, null, [], {}, {access_token:"bad",expires_in:120},
  ...["120", 0, -1, 1.5, null].map(expires_in => ({access_token:token,expires_in}))]) {
  sessionReceipt = invalid;
  await rejectReceipt(pass, "password");
 }
 sessionReceipt = {access_token: token};
 await rejectReceipt({token_hash:tokenHash}, "token");
 for (const invalid of [privateDetail, [], {email:owner,token_hash:"z".repeat(64)},
  {email:owner,token_hash:"a".repeat(129)}, {email:owner,token_hash:null}, {email:"different@example.invalid",token_hash:tokenHash}]) {
  linkReceipt = invalid;
  await rejectReceipt(linkRequest, "link", linkOptions);
 }
 linkReceipt = { email: owner, token_hash: tokenHash };
 const expectedActions = ["link", "mail"];
 const invalidEmailReceipt = {status:502, code:"INVALID_EMAIL_RECEIPT", expectedActions};
 for (const invalid of [privateDetail, null, [], {}, {id:0}, {id:""}, {id:"two words"}, {id:"x".repeat(101)}]) {
  mailReceipt = invalid;
  await expectFailure(linkRequest, linkOptions, invalidEmailReceipt);
 }
 mailStatus = 204;
 await expectFailure(linkRequest, linkOptions, invalidEmailReceipt);
 mailStatus = 429;
 await expectFailure(linkRequest, linkOptions, {status:429, code:"RATE_LIMITED", expectedActions, retryAfter:"27"});
 mailStatus = 503;
 await expectFailure(linkRequest, linkOptions, {status:503, code:"EMAIL_PROVIDER_ERROR", expectedActions});
 for (const value of [privateDetail, owner, testPassword, token, tokenHash, providerId]) assert.ok(!logs.includes(value));
 console.log("Admin login production HTTP: bounded input, password and token checks, exact emailed-link origin, and correlated Auth/provider receipt failures.");
} finally {
 if(child.exitCode===null&&child.signalCode===null){const stopped=once(child,"exit");child.kill();await stopped;}
 await new Promise(done=>{fixture.close(done);fixture.closeAllConnections();});
 rmSync(scratch,{recursive:true,force:true});
}
