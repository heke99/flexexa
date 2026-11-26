import {test} from 'node:test';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';

const hooks=registerHooks({resolve(specifier,context,next){return specifier==='server-only'?{shortCircuit:true,url:'data:text/javascript,export%20{}'}:next(specifier,context);}});
const {sendPendingEmails,rpc,adminRpc,networkHash}=await import('../src/domains/applications/server.ts');
hooks.deregister();

function setup(t,statuses){
 for(const [name,value] of Object.entries({FLEXEXA_SUPABASE_URL:'https://db.example.test',FLEXEXA_SUPABASE_KEY:'fixture',FLEXEXA_APPLICATIONS_SERVICE_KEY:'sb_secret_fixture',FLEXEXA_WAITLIST_SECRET:'fixture',RESEND_API_KEY:'fixture'})){
  const previous=process.env[name];process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 let claimed=0;
 const outcomes=[];
 t.mock.method(globalThis,'fetch',async(url,{body})=>{
  if(url==='https://api.resend.com/emails'){
   const status=statuses[claimed-1];
   return Response.json(status===200?{id:'provider-job-'+claimed}:{},{status});
  }
  const input=JSON.parse(body);
  if(input.p_action==='claim_email')return Response.json(claimed<statuses.length?{id:String(++claimed),claim_token:'claim-'+claimed,payload:{}}:null);
  assert.equal(input.p_action,'finish_email');outcomes.push(input.p_data.outcome);
  return Response.json({});
 });
 return outcomes;
}

test('permanent email failure does not stop a later job in the same batch',async t=>{
 const outcomes=setup(t,[422,200]);
 assert.equal(await sendPendingEmails(2),1);
 assert.deepEqual(outcomes,['permanent','sent']);
});

test('retryable email failure stops the current batch rather than retrying in a loop',async t=>{
 const outcomes=setup(t,[429,200]);
 assert.equal(await sendPendingEmails(2),0);
 assert.deepEqual(outcomes,['retry']);
});
test('public operations and admin database calls use the service identity while Auth validates the user token', async t => {
 setup(t, []);
 const actor = 'fab8710c-bfbb-4b9d-93db-5d8fe07aa66e';
 const userToken = 'header.payload.signature';
 const seen = [];
 t.mock.method(globalThis, 'fetch', async (url, options) => {
  seen.push({ url, ...options });
  return Response.json(url.endsWith('/auth/v1/user') ? { id: actor } : { ok: true });
 });
 await rpc('stats');
 await adminRpc('admin_list', userToken, { page: 1 });
 assert.deepEqual(seen.map(x => new URL(x.url).pathname), [
  '/rest/v1/rpc/flexexa_applications', '/auth/v1/user', '/rest/v1/rpc/flexexa_applications_admin',
 ]);
 assert.equal(seen[0].headers.apikey, 'sb_secret_fixture');
 assert.equal(seen[1].headers.Authorization, 'Bearer ' + userToken);
 assert.equal(seen[2].headers.apikey, 'sb_secret_fixture');
 assert.equal(seen[2].headers.Authorization, undefined);
 assert.deepEqual(JSON.parse(seen[2].body), {
  p_action: 'admin_list', p_secret: 'fixture', p_actor: actor, p_data: { page: 1 },
 });
});

test('rejected Auth token never reaches the admin RPC and rate limits retain their status', async t => {
 setup(t, []);
 let hits = 0;
 t.mock.method(globalThis, 'fetch', async url => {
  hits++;
  return Response.json({}, { status: url.endsWith('/auth/v1/user') ? 401 : 429 });
 });
 await assert.rejects(adminRpc('admin_list', 'header.payload.signature'), { code: 'UNAUTHENTICATED', status: 401 });
 assert.equal(hits, 1);
 await assert.rejects(rpc('stats'), { code: 'RATE_LIMITED', status: 429 });
});

test('network budget ignores generic forwarding headers and uses only a single trusted IP', t => {
 setup(t, []);
 const original = process.env.VERCEL;
 t.after(() => { if (original === undefined) delete process.env.VERCEL; else process.env.VERCEL = original; });
 const request = headers => new Request('https://app.example.test', { headers });
 delete process.env.VERCEL;
 const conservative = networkHash(request({}));
 assert.equal(networkHash(request({ 'x-vercel-forwarded-for': '192.0.2.1' })), conservative);
 process.env.VERCEL = '1';
 assert.equal(networkHash(request({ 'x-forwarded-for': '192.0.2.1' })), conservative);
 assert.equal(networkHash(request({ 'x-vercel-forwarded-for': '192.0.2.1, 192.0.2.2' })), conservative);
 assert.notEqual(networkHash(request({ 'x-vercel-forwarded-for': '192.0.2.1' })), conservative);
});
