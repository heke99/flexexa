import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const backend = process.argv[2];
if (!backend) throw new Error("Usage: node scripts/web/verify-customer-sandbox-global-logout.mjs CHARGING_SUBSCRIPTION_CHECKOUT");
const { chromium } = createRequire(join(resolve(backend), "package.json"))("playwright");
const gateway = "https://rez0lwot3e.execute-api.eu-north-1.amazonaws.com";
const auth = "https://auth.example.invalid";
const routePath = "/api/kundkonto/sakerhet/logga-ut-alla";
const pagePath = "/app/konto/oversikt";
const scratch = mkdtempSync(join(tmpdir(), "flexexa-global-logout-"));
const preload = join(scratch, "egress.cjs");
const children = [];
const calls = [];
const output = new Map();
const fixtureErrors = [];
const tokens = new Set();
const account = {id:"11111111-1111-4111-8111-111111111111", name:"Disponibelt provkonto", kind:"personal", role:"owner"};
let reply;
let accountReply = {status:200,body:{items:[account]}};
let heldRevocation;
let browser;

writeFileSync(preload, `
const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
 const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
 if (url.origin === ${JSON.stringify(gateway)}) return original(process.env.FX_TEST_GATEWAY + url.pathname + url.search, init);
 if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return original(input, init);
 throw Error("Unexpected egress from the disposable fixture");
};
`);

const fixture = createServer(async (request, response) => {
 const json = (status, body) => response.writeHead(status, {"Content-Type":"application/json"}).end(JSON.stringify(body));
 try {
  const parts = [];
  for await (const chunk of request) parts.push(chunk);
  const token = request.headers.authorization?.slice(7);
  if (request.url === "/v1/security/revoke-all") {
   assert.equal(request.method, "POST");
   assert.equal(request.headers.cookie, undefined);
   assert.deepEqual(JSON.parse(Buffer.concat(parts)), {});
   calls.push("revoke");
   if (reply) return json(reply.status, reply.body);
   if (heldRevocation) await heldRevocation;
   if (!tokens.has(token)) return json(401, {error:"SESSION_REVOKED"});
   tokens.clear();
   return json(200, {revoked:true});
  }
  assert.equal(request.url, "/v1/accounts");
  assert.equal(request.method, "GET");
  return tokens.has(token) ? json(accountReply.status, accountReply.body) : json(401, {error:"SESSION_REVOKED"});
 } catch (error) {
  fixtureErrors.push(error);
  return json(500, {});
 }
});

async function listen(server) {
 server.listen(0, "127.0.0.1");
 await once(server, "listening");
 return server.address().port;
}

async function next(overrides = {}) {
 const socket = createServer();
 const port = await listen(socket);
 await new Promise(done => socket.close(done));
 const child = spawn(process.execPath, [resolve("node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  stdio:["ignore","pipe","pipe"],
  env:{...process.env,NODE_OPTIONS:`--require=${preload}`,NEXT_TELEMETRY_DISABLED:"1",
   FX_TEST_GATEWAY:`http://127.0.0.1:${fixture.address().port}`,VERCEL_ENV:"preview",
   FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW:"true",FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW:"false",
   FLEXEXA_CUSTOMER_SANDBOX_GLOBAL_LOGOUT:"true",FLEXEXA_CUSTOMER_AUTH_URL:auth,
   FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY:"sb_publishable_local_fixture",FLEXEXA_CUSTOMER_API_URL:gateway,...overrides},
 });
 children.push(child);
 const origin = `http://127.0.0.1:${port}`;
 output.set(origin, "");
 for (const stream of [child.stdout, child.stderr]) {
  stream.on("data", chunk => output.set(origin, output.get(origin) + chunk.toString()));
 }
 for (let attempt=0;attempt<100 && child.exitCode===null;attempt++) {
  const result=await fetch(origin+"/robots.txt",{signal:AbortSignal.timeout(500)}).catch(()=>null);
  if(result?.ok){await result.body.cancel();return origin;}
  await delay(100);
 }
 throw Error("Production Next did not start");
}

async function post(base,status, payload, overrides={}) {
 const response = await fetch(base+routePath,{method:"POST", signal:AbortSignal.timeout(5000), headers:{
  Origin:base,Authorization:"Bearer fixture.synthetic.token",...overrides,
 }});
 assert.equal(response.status,status);
 assert.equal(response.headers.get("cache-control"),"no-store");
 assert.deepEqual(await response.json(),payload);
}

try {
 await listen(fixture);
 const [enabled,production,otherOrigin,flagOff] = await Promise.all([next(),next({VERCEL_ENV:"production"}),
  next({FLEXEXA_CUSTOMER_API_URL:"https://wrong.example.invalid"}),next({FLEXEXA_CUSTOMER_SANDBOX_GLOBAL_LOGOUT:"false"})]);
 for(const blocked of [production,otherOrigin,flagOff]) {
  await post(blocked,404,{error:"UNAVAILABLE"});
  const html = await fetch(blocked+pagePath).then(response=>response.text());
  assert.doesNotMatch(html,/Logga ut alla enheter/);
 }
 await post(enabled,401,{error:"UNAUTHENTICATED"},{Authorization:""});
 await post(enabled,403,{error:"ACCESS_DENIED"},{Origin:"https://wrong.example.invalid"});
 assert.deepEqual(calls,[]);
 reply={status:403,body:{error:"REAUTHENTICATION_REQUIRED",internal:"must not escape"}};
 await post(enabled,403,{error:"REAUTHENTICATION_REQUIRED"});
 reply={status:200,body:{revoked:false}};
 await post(enabled,503,{error:"UNAVAILABLE"});
 reply={status:200,body:{revoked:true,internal:"must not escape"}};
 await post(enabled,200,{revoked:true});
 assert.equal(calls.length,3);
 reply=undefined;

 browser = await chromium.launch({executablePath:process.env.CHROME_BINARY || "/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
 const user = {id:"22222222-2222-4222-8222-222222222222",email:"fixture@example.invalid",app_metadata:{},user_metadata:{}};
 const contexts = [];
 async function signIn(expected = account.name) {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  contexts.push(context);
  await context.route(auth+"/**", route=>{
   const url=new URL(route.request().url());
   const headers={"Access-Control-Allow-Origin":enabled,"Access-Control-Allow-Headers":"*","Access-Control-Allow-Methods":"POST, GET, OPTIONS"};
   if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
   if(url.pathname==="/auth/v1/logout") return route.fulfill({status:204,headers});
   assert.equal(url.pathname,"/auth/v1/token");
   const now=Math.floor(Date.now()/1000);
   const exp=now+1800;
   const access_token="eyJhbGciOiJIUzI1NiJ9."+Buffer.from(JSON.stringify({sub:user.id,exp,iat:now,jti:randomUUID()})).toString("base64url")+".fixture";
   tokens.add(access_token);
   return route.fulfill({status:200,headers,json:{access_token,refresh_token:"fixture-only",expires_in:1800,expires_at:exp,token_type:"bearer",user}});
  });
  const page=await context.newPage();
  await page.goto(enabled+pagePath);
  await page.getByLabel("E-post").fill(user.email);
  await page.getByLabel("Lösenord").fill("fixture-password");
  await page.getByRole("button",{name:"Logga in",exact:true}).click();
  await page.getByText(expected,{exact:true}).waitFor({timeout:8_000});
  return page;
 }
 accountReply={status:503,body:{error:"fixture-private-provider-error"}};
 const unavailable=await signIn("Kontona kunde inte hämtas. Försök igen eller öppna kundportalen.");
 const global = unavailable.getByRole("button",{name:"Logga ut alla enheter"});
 assert.equal(await global.count(),0);
 await unavailable.getByRole("button",{name:"Logga ut",exact:true}).waitFor();
 accountReply={status:200,body:{items:[]}};
 await unavailable.getByRole("button",{name:"Uppdatera"}).click();
 await unavailable.getByText("Du har inga konton att visa ännu.").waitFor();
 await global.click();
 await unavailable.getByRole("button",{name:"Bekräfta utloggning av alla"}).waitFor();
 accountReply={status:503,body:{error:"fixture-private-provider-error"}};
 await unavailable.getByRole("button",{name:"Uppdatera"}).click();
 await unavailable.getByText("Kontona kunde inte hämtas. Försök igen eller öppna kundportalen.").waitFor();
 assert.equal(await global.count(),0);
 assert.equal(await unavailable.getByRole("button",{name:"Bekräfta utloggning av alla"}).count(),0);
 assert.equal(calls.length,3);
 await unavailable.context().close();
 tokens.clear();
 accountReply={status:200,body:{items:[account]}};

 const a=await signIn(), b=await signIn(), trigger=await signIn();
 assert.equal(tokens.size,3);
 await trigger.getByRole("button",{name:"Logga ut alla enheter"}).click();
 await trigger.getByRole("button",{name:"Avbryt",exact:true}).click();
 assert.equal(calls.length,3);
 await trigger.getByRole("button",{name:"Logga ut alla enheter"}).click();
 const hold = Promise.withResolvers();
 heldRevocation = hold.promise;
 try {
  await trigger.getByRole("button",{name:"Bekräfta utloggning av alla"}).click();
  for (let attempt=0;attempt<100 && calls.length<4;attempt++) await delay(10);
  assert.equal(calls.length,4);
  await trigger.evaluate(() => {
   Object.defineProperty(document, "visibilityState", {configurable:true,value:"visible"});
   document.dispatchEvent(new Event("visibilitychange"));
  });
 } finally {
  heldRevocation = undefined;
  hold.resolve();
 }
 await trigger.getByText("Du har loggats ut på alla enheter.").waitFor();
 assert.equal(calls.length,4);
 assert.equal(tokens.size,0);
 for(const previous of [a,b]) {
  await previous.getByRole("button",{name:"Uppdatera"}).click();
  await previous.getByRole("button",{name:"Logga in",exact:true}).waitFor();
  assert.equal(await previous.getByText(account.name,{exact:true}).count(),0);
 }
 await signIn();
 for(const context of contexts) await context.close();
 assert.equal(fixtureErrors.length,0);
 const diagnostics = () => output.get(enabled).split("\n").flatMap(line => {
  try {
   const entry = JSON.parse(line);
   return entry.event === "customer_sandbox_auth_probe" ? [entry] : [];
  } catch { return []; }
 });
 for(let attempt=0;attempt<100 && diagnostics().filter(entry=>entry.route==="accounts").length<9;attempt++) await delay(10);
 const records = diagnostics();
 assert.ok(records.some(entry=>entry.route==="accounts" && entry.status===503 && entry.upstreamStatus===503));
 assert.ok(records.some(entry=>entry.route==="accounts" && entry.status===200 && entry.upstreamStatus===200));
 assert.ok(records.some(entry=>entry.route==="revoke-all" && entry.status===403 && entry.upstreamStatus===undefined));
 assert.ok(records.some(entry=>entry.route==="revoke-all" && entry.status===200 && entry.upstreamStatus===200));
 for(const entry of records) {
  assert.match(entry.requestId,/^[\da-f-]{36}$/);
  assert.ok(Object.keys(entry).every(key=>["event","requestId","route","status","upstreamStatus"].includes(key)));
 }
 for(const blocked of [production,otherOrigin,flagOff]) assert.doesNotMatch(output.get(blocked),/customer_sandbox_auth_probe/);
 assert.doesNotMatch(output.get(enabled),/fixture-private-provider-error|fixture\.synthetic\.token|fixture@example\.invalid|Disponibelt provkonto/);
 console.log("Production HTTP and mobile Chromium passed: failed bootstrap hides global action, empty bootstrap allows it, preview logs are sanitized, and three-session revocation works.");
} finally {
 await browser?.close();
 await Promise.all(children.map(async child=>{
  if(child.exitCode===null&&child.signalCode===null){const exited=once(child,"exit");child.kill();await exited;}
 }));
 await new Promise(done=>{fixture.close(done);fixture.closeAllConnections();});
 rmSync(scratch,{recursive:true,force:true});
}
