import {test} from 'node:test';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';

const hooks=registerHooks({resolve(specifier,context,next){return specifier==='server-only'?{shortCircuit:true,url:'data:text/javascript,export%20{}'}:next(specifier,context);}});
const {sendPendingEmails,rpc,adminRpc,networkHash,reportApplicationFailure,applicationTestStatus}=await import('../src/domains/applications/server.ts');
hooks.deregister();

test('only the explicitly configured preview delivery address becomes a test submission', t => {
 const originalEnv = process.env.VERCEL_ENV;
 const originalAddress = process.env.FLEXEXA_APPLICATION_TEST_EMAIL;
 t.after(() => {
  if (originalEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalEnv;
  if (originalAddress === undefined) delete process.env.FLEXEXA_APPLICATION_TEST_EMAIL;
  else process.env.FLEXEXA_APPLICATION_TEST_EMAIL = originalAddress;
 });
 const fixture = 'delivered+flexexa-1130@resend.dev';
 process.env.FLEXEXA_APPLICATION_TEST_EMAIL = ' Delivered+Flexexa-1130@resend.dev ';
 process.env.VERCEL_ENV = 'preview';
 assert.equal(applicationTestStatus(fixture), true);
 assert.equal(applicationTestStatus('delivered@resend.dev'), null);
 assert.equal(applicationTestStatus('bounced+flexexa-1130@resend.dev'), null);
 assert.equal(applicationTestStatus('applicant@example.invalid'), false);
 process.env.FLEXEXA_APPLICATION_TEST_EMAIL = 'applicant@example.invalid';
 assert.equal(applicationTestStatus('applicant@example.invalid'), null);
 process.env.FLEXEXA_APPLICATION_TEST_EMAIL = fixture;
 process.env.VERCEL_ENV = 'production';
 assert.equal(applicationTestStatus(fixture), null);
 assert.equal(applicationTestStatus('applicant@example.invalid'), false);
});
const jobId = '23c49560-d404-4b0e-a525-35ae2642ba3b';
const claimId = attempt => '5a8494a1-8670-4f07-a00d-' + String(attempt).padStart(12, '0');
const emailPayload = {
 to: ['queue@example.invalid'], from: 'Flexexa via Trafexa Nordic <info@trafexa.com>',
 text: 'Hej!\n\nTack för din ansökan.', subject: 'Tack för din ansökan till Flexexa', reply_to: 'info@flexexa.com',
};
const emailClaim = attempt => ({ id: jobId, claim_token: claimId(attempt), payload: emailPayload });

function setup(t,statuses){
 for(const [name,value] of Object.entries({FLEXEXA_SUPABASE_URL:'https://db.example.test',FLEXEXA_SUPABASE_KEY:'fixture',FLEXEXA_WAITLIST_SECRET:'fixture',RESEND_API_KEY:'fixture'})){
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
  if(input.action==='claim_email')return Response.json(claimed<statuses.length?emailClaim(++claimed):null);
  assert.equal(input.action,'finish_email');outcomes.push(input.data.outcome);
  return Response.json({updated:1});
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
 await assert.rejects(sendPendingEmails(2), { code: 'EMAIL_HTTP_429', status: 429 });
 assert.deepEqual(outcomes,['retry']);
});

test('only JSON null means no email job and malformed claims cause no side effects', async t => {
 setup(t, []);
 const valid = emailClaim(1);
 const invalid = [false, 0, '', [], {}, { ...valid, id: 'broken' }, { ...valid, claim_token: null },
  { ...valid, payload: [] }, { ...valid, payload: null }, { ...valid, payload: { ...emailPayload, reply_to: 1 } },
  { ...valid, payload: { ...emailPayload, to: ['a@example.invalid', 'b@example.invalid'] } },
  { ...valid, payload: { ...emailPayload, to: ['a\r\n@example.invalid'] } },
  { ...valid, payload: { ...emailPayload, subject: '' } },
  { ...valid, payload: { ...emailPayload, bcc: ['elsewhere@example.invalid'] } }];
 let claim = null;
 const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
  assert.equal(url, 'https://db.example.test/functions/v1/flexexa-applications');
  assert.equal(JSON.parse(options.body).action, 'claim_email');
  return Response.json(claim);
 });
 assert.equal(await sendPendingEmails(), 0);
 for (const candidate of invalid) {
  claim = candidate;
  await assert.rejects(sendPendingEmails(), { code: 'INVALID_EMAIL_CLAIM', status: 502 });
 }
 assert.equal(calls.mock.callCount(), invalid.length + 1);
});

test('a preview worker requires the exact simulator claim before contacting the provider', async t => {
 setup(t, []);
 const email = 'delivered+scope-test@resend.dev';
 const scopedPayload = { ...emailPayload, to: [email] };
 let claim = Response.json({}, {status:400});
 const actions = [];
 t.mock.method(globalThis, 'fetch', async (url, options) => {
  if (url === 'https://api.resend.com/emails') {
   actions.push('provider');
   assert.equal(options.headers['Idempotency-Key'], 'flexexa-application-' + jobId);
   assert.deepEqual(JSON.parse(options.body), scopedPayload);
   return Response.json({id:'simulated-provider'});
  }
  const {action,data} = JSON.parse(options.body);
  actions.push(action);
  if (action === 'claim_test_email') {
   assert.deepEqual(data, {email});
   return claim;
  }
  assert.equal(action, 'finish_email');
  assert.deepEqual(data, {id:jobId,claim_token:claimId(1),outcome:'sent',error:'',provider_id:'simulated-provider'});
  return Response.json({updated:1});
 });
 await assert.rejects(sendPendingEmails(1, email), {code:'DATABASE_UNAVAILABLE',status:503});
 claim = Response.json(emailClaim(1));
 await assert.rejects(sendPendingEmails(1, email), {code:'INVALID_EMAIL_CLAIM',status:502});
 claim = Response.json(null);
 assert.equal(await sendPendingEmails(1, email), 0);
 assert.deepEqual(actions, Array(3).fill('claim_test_email'));
 claim = Response.json({ ...emailClaim(1), payload: scopedPayload });
 assert.equal(await sendPendingEmails(1, email), 1);
 assert.deepEqual(actions.slice(-3), ['claim_test_email','provider','finish_email']);
});

test('an accepted email whose response was lost is reconciled with the same provider key', async t => {
 setup(t, []);
 const completions = [];
 const accepted = new Map();
 let attempt = 0;
 t.mock.method(globalThis, 'fetch', async (url, options) => {
  if (url === 'https://api.resend.com/emails') {
   const key = options.headers['Idempotency-Key'];
   assert.equal(key, 'flexexa-application-' + jobId);
   assert.equal(options.body, JSON.stringify(emailPayload));
   if (!accepted.has(key)) {
    accepted.set(key, { id: 'provider-1', body: options.body });
    throw new Error('fixture dropped response after provider acceptance');
   }
   assert.equal(options.body, accepted.get(key).body);
   return Response.json({ id: accepted.get(key).id });
  }
  const { action, data } = JSON.parse(options.body);
  if (action === 'claim_email') {
   attempt++;
   return Response.json(emailClaim(attempt));
  }
  assert.equal(action, 'finish_email');
  completions.push(data);
  return Response.json({ updated: 1 });
 });
 await assert.rejects(sendPendingEmails(1), { code: 'TRANSPORT_UNCERTAIN', status: 503 });
 assert.equal(await sendPendingEmails(1), 1);
 assert.equal(accepted.size, 1);
 assert.deepEqual(completions, [
  { id: jobId, claim_token: claimId(1), outcome: 'retry', error: 'TRANSPORT_UNCERTAIN' },
  { id: jobId, claim_token: claimId(2), outcome: 'sent', error: '', provider_id: 'provider-1' },
 ]);
});

test('empty provider receipts and stale or invalid database confirmations cannot count as sent', async t => {
 setup(t, []);
 const completions = [];
 let receipt = { id: '' };
 let confirmation = { updated: 1 };
 t.mock.method(globalThis, 'fetch', async (url, options) => {
  if (url === 'https://api.resend.com/emails') return Response.json(receipt);
  const { action, data } = JSON.parse(options.body);
  if (action === 'claim_email') return Response.json(emailClaim(1));
  assert.equal(action, 'finish_email');
  completions.push(data);
  return Response.json(confirmation);
 });
 await assert.rejects(sendPendingEmails(1), { code: 'INVALID_EMAIL_RECEIPT', status: 502 });
 assert.deepEqual(completions[0], { id: jobId, claim_token: claimId(1), outcome: 'retry', error: 'INVALID_EMAIL_RECEIPT' });
 receipt = { id: 'provider-1' };
 confirmation = { updated: 0 };
 assert.equal(await sendPendingEmails(1), 0);
 confirmation = {};
 await assert.rejects(sendPendingEmails(1), { code: 'INVALID_EMAIL_COMPLETION', status: 502 });
});

test('application requests use the scoped gateway and only admin calls forward a user token', async t => {
 setup(t, []);
 const userToken = 'header.payload.signature';
 const seen = [];
 t.mock.method(globalThis, 'fetch', async (url, options) => {
  seen.push({ url, ...options });
  return Response.json({ ok: true });
 });
 await rpc('stats');
 await adminRpc('admin_list', userToken, { page: 1 });
 assert.ok(seen.every(call => new URL(call.url).pathname === '/functions/v1/flexexa-applications'));
 assert.ok(seen.every(call => call.headers.apikey === 'fixture'));
 assert.equal(seen[0].headers.Authorization, undefined);
 assert.equal(seen[1].headers.Authorization, 'Bearer ' + userToken);
 assert.deepEqual(JSON.parse(seen[1].body), { action: 'admin_list', secret: 'fixture', data: { page: 1 } });
});

test('local input rejects malformed tokens and the gateway preserves authentication and rate outcomes', async t => {
 setup(t, []);
 let hits = 0;
 t.mock.method(globalThis, 'fetch', async (_url, options) => {
  hits++;
  return options.headers.Authorization ? Response.json({}, { status: 401 }) :
    Response.json({}, { status: 429, headers: { 'Retry-After': '30' } });
 });
 await assert.rejects(adminRpc('admin_list', 'bad token'), { code: 'UNAUTHENTICATED', status: 401 });
 assert.equal(hits, 0);
 await assert.rejects(adminRpc('admin_list', 'header.payload.signature'), { code: 'UNAUTHENTICATED', status: 401 });
 await assert.rejects(rpc('stats'), error => {
  assert.equal(error.code, 'RATE_LIMITED');
  assert.equal(error.status, 429);
  const { headers } = reportApplicationFailure('stats', error);
  assert.equal(headers.get('Cache-Control'), 'no-store');
  assert.equal(headers.get('Retry-After'), '30');
  return true;
 });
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
