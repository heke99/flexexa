import assert from 'node:assert/strict';
import {test} from 'node:test';

const db='https://project.example.test';
const service='fixture-service-role';
const actor='fab8710c-bfbb-4b9d-93db-5d8fe07aa66e';
const bearer='Bearer header.payload.signature';
const secret='f'.repeat(64);
globalThis.Deno={env:{get:name=>({SUPABASE_URL:db,SUPABASE_SERVICE_ROLE_KEY:service})[name]},serve:()=>{}};
const {handleApplications}=await import('../supabase/functions/flexexa-applications/index.ts');

function request(action, authorization, data={}) {
 return new Request(db+'/functions/v1/flexexa-applications',{
  method:'POST', headers:authorization?{Authorization:authorization}:{},
  body:JSON.stringify({action,secret,data,actor:'untrusted'}),
 });
}

test('gateway validates the administrator before sending service-scoped data to the database', async t=>{
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push({url,...options});
  return Response.json(url.endsWith('/auth/v1/user')?{id:actor}:{ok:true});
 });
 assert.equal((await handleApplications(request('admin_list',bearer,{page:0}))).status,200);
 assert.deepEqual(calls.map(c=>c.url),[db+'/auth/v1/user',db+'/rest/v1/rpc/flexexa_applications_admin']);
 assert.equal(calls[0].headers.Authorization,bearer);
 assert.equal(calls[1].headers.Authorization,'Bearer '+service);
 assert.deepEqual(JSON.parse(calls[1].body),{p_action:'admin_list',p_secret:secret,p_data:{page:0},p_actor:actor});
});

test('gateway restricts actions and keeps rejected administrator tokens out of the database', async t=>{
 const calls=[];
 t.mock.method(globalThis,'fetch',async url=>{
  calls.push(url);
  return Response.json({}, {status:401});
 });
 assert.equal((await handleApplications(request('owner_auth',bearer))).status,400);
 assert.equal((await handleApplications(request('admin_list'))).status,401);
 assert.equal((await handleApplications(request('admin_list',bearer))).status,401);
 assert.deepEqual(calls,[db+'/auth/v1/user']);
});

test('public totals remain service scoped and access-token context is ignored', async t=>{
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,db+'/rest/v1/rpc/flexexa_applications');
  assert.equal(options.headers.Authorization,'Bearer '+service);
  assert.deepEqual(JSON.parse(options.body),{p_action:'stats',p_secret:secret,p_data:{}});
  return Response.json({count:93,remaining:907});
 });
 const response=await handleApplications(request('stats',bearer));
 assert.equal(response.status,200);
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.deepEqual(await response.json(),{count:93,remaining:907});
});

test('simulator email claims use a separate RPC and never fall back to the global queue', async t => {
 const email = 'delivered+scope-test@resend.dev';
 let dbStatus = 404;
 const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
  assert.equal(options.headers.Authorization, 'Bearer ' + service);
  if (url.endsWith('/flexexa_claim_application_test_email')) {
   assert.deepEqual(JSON.parse(options.body), { p_secret: secret, p_email: email });
   return Response.json(null, {status: dbStatus});
  }
  assert.equal(url, db+'/rest/v1/rpc/flexexa_applications');
  assert.deepEqual(JSON.parse(options.body), { p_action: 'claim_email', p_secret: secret, p_data: {} });
  return Response.json(null);
 });
 for (const invalid of [{}, {email: 'ordinary@example.invalid'}, {email: 'bounced@resend.dev'}, {email, extra: true}]) {
  assert.equal((await handleApplications(request('claim_test_email', undefined, invalid))).status, 400);
 }
 assert.equal(calls.mock.callCount(), 0);
 const unavailable = await handleApplications(request('claim_test_email', undefined, {email}));
 assert.equal(unavailable.status, 503);
 assert.equal(calls.mock.callCount(), 1);
 dbStatus = 200;
 assert.equal(await (await handleApplications(request('claim_test_email', undefined, {email}))).json(), null);
 assert.equal(await (await handleApplications(request('claim_email'))).json(), null);
 assert.equal(calls.mock.callCount(), 3);
});

test('gateway preserves retry seconds on 429 without exposing the upstream response', async t=>{
 let retry = '25';
 t.mock.method(globalThis,'fetch',async()=>Response.json({internal:'fixture'}, {
  status:429, headers:{'Retry-After':retry},
 }));
 const response=await handleApplications(request('stats'));
 assert.equal(response.status,429);
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.equal(response.headers.get('Retry-After'),'25');
 assert.deepEqual(await response.json(),{error:'RATE_LIMITED'});
 retry='99999';
 assert.equal((await handleApplications(request('stats'))).headers.get('Retry-After'),null);
});

test('platform inventory binds the verified AAL2 bearer to a specific actor and session', async t => {
 const session = '1c4364a4-b40e-47ae-81d1-08d3603086c5';
 const correlation = '87193af7-0b2a-4660-aa8a-da0c87daef7c';
 const now = Math.floor(Date.now()/1000);
 const claims = { sub:actor, iss:db+'/auth/v1', aud:'authenticated', role:'authenticated', aal:'aal2',
  session_id:session, is_anonymous:false, exp:now+60, iat:now };
 const token = (overrides={}) => 'Bearer header.'+Buffer.from(JSON.stringify({...claims,...overrides})).toString('base64url')+'.fixture';
 const calls = [];
 let authStatus = 200;
 let dbStatus = 200;
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  calls.push({url,...options});
  if(url === db+'/auth/v1/user') return Response.json({id:actor},{status:authStatus});
  return Response.json({companies:[]},{status:dbStatus});
 });
 const run = (authorization, data={correlation_id:correlation}) => handleApplications(request('platform_inventory', authorization, data));
 assert.equal((await run(undefined)).status,401);
 assert.equal((await run(token(),{correlation_id:correlation,session_id:session})).status,400);
 assert.deepEqual(calls,[]);
 authStatus = 401;
 assert.equal((await run(token())).status,401);
 assert.equal(calls.length,1);
 authStatus = 200;
 for (const invalid of [{aal:'aal1'}, {sub:session}, {session_id:null}, {exp:now-1},
  {iss:'https://other.example.test/auth/v1'}, {client_id:session}, {amr:[{method:'recovery'}]}, {is_anonymous:true}]) {
  assert.equal((await run(token(invalid))).status,403);
 }
 assert.ok(calls.every(({url})=>url===db+'/auth/v1/user'));
 const response = await run(token());
 assert.equal(response.status,200);
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.deepEqual(calls.slice(-2).map(({url})=>url),[
  db+'/auth/v1/user',db+'/rest/v1/rpc/flexexa_platform_charging_inventory_for_actor',
 ]);
 assert.equal(calls.at(-2).headers.Authorization,token());
 assert.equal(calls.at(-1).headers.Authorization,'Bearer '+service);
 const pageArgs = {p_secret:secret,p_actor:actor,p_session:session,p_correlation:correlation,p_after:null,p_page:true};
 assert.deepEqual(JSON.parse(calls.at(-1).body),pageArgs);
 const callsBeforeInvalid = calls.length;
 assert.equal((await run(token(),{correlation_id:correlation,cursor:'invalid'})).status,400);
 assert.equal(calls.length,callsBeforeInvalid);
 assert.equal((await run(token(),{correlation_id:correlation,cursor:session})).status,200);
 assert.deepEqual(JSON.parse(calls.at(-1).body),{...pageArgs,p_after:session});
 dbStatus = 403;
 const denied = await run(token());
 assert.equal(denied.status,403);
 assert.deepEqual(await denied.json(),{error:'ACCESS_DENIED'});
});
