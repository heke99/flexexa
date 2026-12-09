import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startGoTrue, verifyWithGoTrue } from './platform-inventory-gotrue.mjs';

const backend = process.argv[2];
if (!backend) throw new Error('Usage: node scripts/web/verify-platform-charging-inventory-native.mjs CHARGING_SUBSCRIPTION_CHECKOUT [--http|--browser|--gotrue|--gotrue-staggered-expiry]');
const verifyBrowser = process.argv.includes('--browser');
const staggeredExpiry = process.argv.includes('--gotrue-staggered-expiry');
const useGoTrue = process.argv.includes('--gotrue') || staggeredExpiry;
if (useGoTrue && (!process.env.FLEXEXA_GOTRUE_BINARY || verifyBrowser || process.argv.includes('--http'))) {
  throw new Error('--gotrue requires FLEXEXA_GOTRUE_BINARY and runs independently of --http and --browser');
}
const requireBackend = createRequire(join(resolve(backend), 'package.json'));
const { default: EmbeddedPostgres } = await import(requireBackend.resolve('embedded-postgres'));
const { Pool } = requireBackend('pg');
const migrations = await Promise.all([
  '20261126104000_verified_platform_charging_inventory.sql',
  '20261209161500_page_platform_charging_inventory.sql',
].map(name => readFile(new URL('../../supabase/migrations/' + name, import.meta.url), 'utf8')));
const scratch = await mkdtemp(join(tmpdir(), 'platform-inventory-'));
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
await new Promise(done => socket.close(done));
const password = randomUUID();
const cluster = new EmbeddedPostgres({ databaseDir: join(scratch, 'db'), user: 'postgres', password, port,
  postgresFlags: ['-h', '127.0.0.1'], onLog: () => {}, onError: () => {} });
const admin = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', password });
const openConnections = new Set();
admin.on('connect', client => {
  const closed = new Promise(done => client.once('end', done));
  openConnections.add(closed);
  void closed.then(() => openConnections.delete(closed));
});
let started = false;
let gotrue;
try {
  await cluster.initialise();
  await cluster.start();
  started = true;
  await admin.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
  `);
  if (useGoTrue) {
    gotrue = await startGoTrue(process.env.FLEXEXA_GOTRUE_BINARY, { admin, password, port, ...(staggeredExpiry && { jwtLifetime: 18 }) });
  } else {
    await admin.query(`
      create type auth.aal_level as enum ('aal1','aal2','aal3');
      create table auth.users(id uuid primary key, deleted_at timestamptz, is_anonymous boolean not null default false, banned_until timestamptz);
      create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users, aal auth.aal_level, not_after timestamptz);
    `);
  }
  // Minimal fixture for the canonical application tables read or written by the production inventory migration.
  await admin.query(`
    create schema private;
    create schema flexexa_acquisition;
    create table private.flexexa_machine_principals(auth_user_id uuid primary key references auth.users);
    create table flexexa_acquisition.settings(singleton boolean primary key, secret_hash text);
    create table public.platform_memberships(id uuid primary key, user_id uuid not null references auth.users, status text not null);
    create table public.roles(id uuid primary key, role_key text not null, scope_type text not null, status text not null);
    create table public.platform_membership_roles(platform_membership_id uuid references public.platform_memberships, role_id uuid references public.roles,
      primary key(platform_membership_id, role_id));
    create table public.tenants(id uuid primary key, name text not null, status text not null);
    create table public.assets(id uuid primary key, tenant_id uuid not null references public.tenants, asset_type text not null);
    create table public.idempotency_records(id uuid primary key default gen_random_uuid(), scope_type text not null,
      tenant_id uuid references public.tenants, actor_type text not null, actor_id uuid not null, operation_key text not null,
      idempotency_key text not null, request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
      response_reference uuid not null, response_json jsonb not null, status text not null, correlation_id uuid not null,
      check(scope_type='platform' and tenant_id is null and actor_type='user' and status='completed'));
    create table public.audit_events(id uuid primary key default gen_random_uuid(), scope_type text not null,
      tenant_id uuid references public.tenants, actor_type text not null, actor_id uuid not null, action text not null,
      resource_type text not null, resource_id uuid not null, correlation_id uuid not null,
      idempotency_record_id uuid not null references public.idempotency_records, metadata_json jsonb not null,
      check(scope_type='platform' and tenant_id is null and actor_type='user'));
    create function public.flexexa_platform_charging_inventory(uuid) returns jsonb language sql as 'select null::jsonb';
    create function public.flexexa_charging_inventory(uuid) returns jsonb language sql as 'select null::jsonb';
    revoke all on function public.flexexa_platform_charging_inventory(uuid), public.flexexa_charging_inventory(uuid) from public;
    grant execute on function public.flexexa_platform_charging_inventory(uuid) to service_role;
    grant execute on function public.flexexa_charging_inventory(uuid) to authenticated;
  `);
  for (const migration of migrations) await admin.query(migration);
  if (gotrue) await verifyWithGoTrue(gotrue, admin, { staggeredExpiry });
  else await verifyInventory();
} finally {
  try {
    if (gotrue) await gotrue.stop();
  } finally {
    try {
      await admin.end();
      // pg-pool can resolve end() before its clients have closed their sockets.
      await Promise.all(openConnections);
    } finally {
      if (started) await cluster.stop();
      await rm(scratch, { recursive:true, force:true });
    }
  }
}

async function verifyInventory() {
  const secret = randomBytes(32).toString('hex');
  const [actor, other, member, role, session, lowSession, foreignSession, tenantA, tenantB, hiddenTenant] = Array.from({ length:10 }, randomUUID);
  await admin.query("insert into flexexa_acquisition.settings values(true, encode(sha256(convert_to($1,'UTF8')),'hex'))", [secret]);
  await admin.query('insert into auth.users(id) values($1),($2)', [actor, other]);
  await admin.query("insert into auth.sessions values($1,$4,'aal2',now()+interval '1 hour'),($2,$4,'aal1',null),($3,$5,'aal2',null)", [session, lowSession, foreignSession, actor, other]);
  await admin.query("insert into public.platform_memberships values($1,$2,'active')", [member, actor]);
  await admin.query("insert into public.roles values($1,'platform_admin','platform','active')", [role]);
  await admin.query("insert into public.platform_membership_roles values($1,$2)", [member, role]);
  await admin.query("insert into public.tenants values($1,'Fixture A','active'),($2,'Fixture B','active'),($3,'Excluded','inactive')", [tenantA, tenantB, hiddenTenant]);
  await admin.query(`insert into public.assets select gen_random_uuid(), tenant_id, kind
    from (values ($1::uuid,'ev'),($1::uuid,'evse'),($1::uuid,'meter'),($2::uuid,'ev'),($3::uuid,'evse')) a(tenant_id,kind)`, [tenantA, tenantB, hiddenTenant]);

  const operation = (connectionRole, { actorId = actor, sessionId = session, pin = secret, correlation = randomUUID(), cursor } = {}) =>
    execute(connectionRole, pin, actorId, sessionId, correlation, ...(cursor === undefined ? [] : [cursor, true]));
  async function execute(connectionRole, ...args) {
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query(`set local role ${connectionRole}`);
      const parameters = args.length === 4 ? '$1,$2,$3,$4' : '$1,$2,$3,$4,$5,$6';
      const { rows: [row] } = await c.query(`select public.flexexa_platform_charging_inventory_for_actor(${parameters}) as result`, args);
      await c.query('commit');
      return row.result;
    } finally {
      try { await c.query('rollback'); } finally { c.release(); }
    }
  }
  const counts = async () => (await admin.query(`select
    (select count(*)::int from public.idempotency_records) as receipts,
    (select count(*)::int from public.audit_events) as events`)).rows[0];
  await assert.rejects(operation('anon'), { code:'42501' });
  await assert.rejects(operation('authenticated'), { code:'42501' });
  await assert.rejects(operation('anon', {cursor:tenantA}), { code:'42501' });
  await assert.rejects(operation('authenticated', {cursor:tenantA}), { code:'42501' });
  for (const input of [{pin:'incorrect'}, {sessionId:lowSession}, {sessionId:foreignSession}, {actorId:other,sessionId:foreignSession}]) {
    await assert.rejects(operation('service_role', input), { code:'42501' });
    await assert.rejects(operation('service_role', {...input,cursor:tenantA}), { code:'42501' });
  }
  assert.deepEqual(await counts(), { receipts:0, events:0 });
  const correlation = randomUUID();
  const response = await operation('service_role', { correlation });
  assert.match(response.generated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual(response, { generated_at:response.generated_at, mode:'live', has_more:false, companies:[
    { tenant_id:tenantA, label:'Fixture A', asset_count:2 }, { tenant_id:tenantB, label:'Fixture B', asset_count:1 },
  ].sort((a,b)=>a.tenant_id.localeCompare(b.tenant_id)) });
  const { rows: [audit] } = await admin.query(`select a.actor_id,a.correlation_id,a.metadata_json,r.response_json,
   a.resource_id=r.response_reference as linked from public.audit_events a
   join public.idempotency_records r on r.id=a.idempotency_record_id where a.correlation_id=$1`, [correlation]);
  assert.deepEqual(audit, { actor_id:actor, correlation_id:correlation, metadata_json:{ company_count:2 }, response_json:response, linked:true });

  const revoking = await admin.connect();
  try {
    await revoking.query('begin');
    await revoking.query("update public.platform_memberships set status='suspended' where id=$1", [member]);
    const denied = assert.rejects(operation('service_role'), { code:'42501' });
    let blocked = false;
    for (let attempt=0; !blocked && attempt<50; attempt++) {
      const { rows: [wait] } = await admin.query(`select exists(select from pg_stat_activity
        where wait_event_type='Lock' and query like 'select public.flexexa_platform_charging_inventory_for_actor%') as blocked`);
      blocked = wait.blocked;
      if (!blocked) await delay(20);
    }
    await revoking.query('commit');
    await denied;
    assert.equal(blocked, true);
  } finally {
    try { await revoking.query('rollback'); } finally { revoking.release(); }
  }
  await assert.rejects(operation('service_role'), { code:'42501' });
  await admin.query("update public.platform_memberships set status='active' where id=$1", [member]);
  await admin.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1", [session]);
  await assert.rejects(operation('service_role'), { code:'42501' });
  await admin.query('update auth.sessions set not_after=null where id=$1', [session]);
  await admin.query('insert into private.flexexa_machine_principals values($1)', [actor]);
  await assert.rejects(operation('service_role'), { code:'42501' });
  await admin.query('delete from private.flexexa_machine_principals where auth_user_id=$1', [actor]);
  await admin.query("alter table public.audit_events add constraint fail_inventory_audit check ((metadata_json->>'company_count')::int = 999) not valid");
  await assert.rejects(operation('service_role'), { code:'23514' });
  assert.deepEqual(await counts(), { receipts:1, events:1 });

  const { rows: [acl] } = await admin.query(`select
    has_function_privilege('authenticated','public.flexexa_platform_charging_inventory(uuid)','EXECUTE') as direct_platform,
    has_function_privilege('service_role','public.flexexa_platform_charging_inventory(uuid)','EXECUTE') as old_platform,
    has_function_privilege('authenticated','public.flexexa_charging_inventory(uuid)','EXECUTE') as company`);
  assert.deepEqual(acl, { direct_platform:false, old_platform:true, company:true });
  console.log('Verified local platform inventory: two tenants, live MFA/role, exact actor/receipt, audit rollback and unchanged legacy grants.');
  if (process.argv.includes('--http') || verifyBrowser) {
    const signingKey = randomBytes(32);
    const serviceKey = randomUUID();
    const factor = randomUUID();
    const code = '648275';
    const loginEmail = 'admin@inventory-fixture.test';
    const loginPassword = randomUUID();
    let challengeId = randomUUID();
    let wrongSession = false;
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = (aal, key=signingKey, sessionId=session, extra={}) => {
      const now = Math.floor(Date.now()/1000);
      const message = encode({ alg:'HS256' }) + '.' + encode({ sub:actor, aud:'authenticated', iss:origin+'/auth/v1',
        role:'authenticated', aal, session_id:sessionId, exp:now+60, iat:now, ...extra });
      return 'Bearer ' + message + '.' + createHmac('sha256',key).update(message).digest('base64url');
    };
    const fixture = createHttpServer(async (incoming, outgoing) => {
      const json = (status, body) => outgoing.writeHead(status, { 'Content-Type':'application/json' }).end(JSON.stringify(body));
      const parts = incoming.headers.authorization?.slice(7).split('.') ?? [];
      const expected = createHmac('sha256', signingKey).update(parts.slice(0,2).join('.')).digest();
      const supplied = Buffer.from(parts[2] ?? '', 'base64url');
      const signed = expected.length === supplied.length && timingSafeEqual(expected, supplied);
      if (incoming.url === '/auth/v1/user') {
        if (!signed) return json(401, {});
        return json(200, { id:actor, is_anonymous:false,factors:[{ id:factor,factor_type:'totp',status:'verified' }] });
      }
      if (incoming.url === '/auth/v1/logout?scope=local' && incoming.method === 'POST') {
        return signed ? outgoing.writeHead(204).end() : json(403, {error_code:'bad_jwt'});
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (incoming.url === '/auth/v1/token?grant_type=password' && incoming.method === 'POST') {
        const { email, password } = JSON.parse(body.toString('utf8'));
        if (email !== loginEmail || password !== loginPassword) return json(401, {});
        return json(200,{access_token:token('aal1').slice(7),expires_in:60});
      }
      if (incoming.url === `/auth/v1/factors/${factor}/challenge` && signed) {
        challengeId = randomUUID();
        return json(200,{id:challengeId,expires_at:Math.floor(Date.now()/1000)+90});
      }
      if (incoming.url === `/auth/v1/factors/${factor}/verify` && signed) {
        const verified = JSON.parse(body.toString('utf8'));
        if (verified.code !== code || verified.challenge_id !== challengeId) return json(403, {});
        if (!wrongSession) await admin.query("update auth.sessions set aal='aal2' where id=$1",[session]);
        return json(200,{access_token:token('aal2',signingKey,wrongSession ? foreignSession : session).slice(7),refresh_token:'must-not-leave-server'});
      }
      if (incoming.url === '/rest/v1/rpc/flexexa_applications_admin' && incoming.headers.authorization === 'Bearer ' + serviceKey) {
        const {p_actor,p_action,p_secret} = JSON.parse(body.toString('utf8'));
        const {rows:[allowed]} = await admin.query("select exists(select from public.platform_memberships where user_id=$1 and status='active') as valid",[actor]);
        if (p_actor !== actor || p_secret !== secret || !allowed.valid) return json(403,{});
        if (p_action === 'owner_login') return json(200,{ok:true});
        if (p_action === 'admin_list') return json(200,{count:93,base:93,new:0,applications:[],next:null});
        return json(400,{});
      }
      if (incoming.url === '/functions/v1/flexexa-applications') {
        const response = await handleApplications(new Request(origin + incoming.url, {
          method:incoming.method, headers:incoming.headers, body,
        }));
        return json(response.status, await response.json());
      }
      if (incoming.url === '/rest/v1/rpc/flexexa_platform_charging_inventory_for_actor' &&
        incoming.headers.authorization === 'Bearer ' + serviceKey) {
        const { p_secret:pin, p_actor:actorId, p_session:sessionId, p_correlation:correlation, p_after:cursor, p_page } = JSON.parse(body.toString('utf8'));
        assert.equal(p_page,true);
        try { return json(200, await operation('service_role', { pin,actorId,sessionId,correlation,cursor })); }
        catch (error) { return json(error.code === '42501' ? 403 : 500, { error:'fixture-denial' }); }
      }
      return json(404, {});
    }).listen(0,'127.0.0.1');
    await once(fixture,'listening');
    const origin = 'http://127.0.0.1:' + fixture.address().port;
    globalThis.Deno = { env:{ get:name=>({ SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:serviceKey })[name] }, serve:()=>{} };
    const { handleApplications } = await import('../../supabase/functions/flexexa-applications/index.ts');
    const finder = createServer().listen(0,'127.0.0.1');
    await once(finder,'listening');
    const nextPort = finder.address().port;
    await new Promise(done=>finder.close(done));
    const app = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(nextPort)],
     {env:{...process.env,FLEXEXA_SUPABASE_URL:origin,FLEXEXA_SUPABASE_KEY:'fixture-publishable',FLEXEXA_WAITLIST_SECRET:secret},
      stdio:'ignore'});
    try {
      const base = 'http://127.0.0.1:' + nextPort + '/api/admin/charging-inventory';
      let ready;
      for (let attempt=0; !ready && attempt<80; attempt++) {
        assert.equal(app.exitCode,null);
        ready = await fetch(base).catch(()=>null);
        if (!ready) await delay(100);
      }
      assert.equal(ready?.status,401);
      const read = (authorization, path='') => fetch(base+path, { headers:{ Authorization:authorization }, signal:AbortSignal.timeout(5000) });
      assert.equal((await read(token('aal2',randomBytes(32)))).status,401);
      assert.equal((await read(token('aal1'))).status,403);
      assert.equal((await read(token('aal2'),'?tenant_id='+tenantB)).status,400);
      const auditFailed = await read(token('aal2'));
      assert.equal(auditFailed.status,503);
      assert.deepEqual(await counts(),{ receipts:1,events:1 });
      await admin.query('alter table public.audit_events drop constraint fail_inventory_audit');
      const allowed = await read(token('aal2'));
      assert.equal(allowed.status,200);
      assert.equal(allowed.headers.get('cache-control'),'private, no-store');
      assert.ok(allowed.headers.get('vary')?.split(',').some(value=>value.trim().toLowerCase()==='authorization'));
      const result = await allowed.json();
      assert.deepEqual(result, { ...response, generated_at:result.generated_at, next_cursor:null });
      assert.deepEqual(await counts(),{ receipts:2,events:2 });
      await admin.query("update auth.sessions set aal='aal1' where id=$1",[session]);
      const primary = 'flexexa_admin=' + token('aal1').slice(7);
      const site = 'http://127.0.0.1:' + nextPort;
      const browserOrigin = 'http://localhost:' + nextPort;
      const mfa = (input,cookie=primary,requestOrigin=browserOrigin) => fetch(site+'/api/admin/session/mfa',{
        method:'POST',headers:{Origin:requestOrigin,Cookie:cookie,'Content-Type':'application/json'},
        body:JSON.stringify(input),signal:AbortSignal.timeout(10000),
      });
      const byCookie = cookie => fetch(base,{headers:{Cookie:cookie},signal:AbortSignal.timeout(10000)});
      assert.equal((await byCookie(primary)).status,401);
      assert.equal((await mfa({action:'challenge'},primary,'https://untrusted.test')).status,403);
      assert.equal((await mfa({action:'challenge'},'')).status,401);
      assert.equal((await mfa({action:'enroll'})).status,400);
      const challenge = async () => {
        const response = await mfa({action:'challenge'});
        assert.equal(response.status,200);
        assert.equal(response.headers.get('Cache-Control'),'private, no-store');
        const content = await response.json();
        assert.deepEqual(Object.keys(content),['challenge']);
        return content.challenge;
      };
      const proof = await challenge();
      const replaced = 'flexexa_admin=' + token('aal1',signingKey,session,{generation:'different'}).slice(7);
      assert.equal((await mfa({action:'verify',challenge:proof,code},replaced)).status,400);
      assert.equal((await mfa({action:'verify',challenge:proof,code:'000000'})).status,403);
      wrongSession = true;
      const deniedUpgrade = await mfa({action:'verify',challenge:proof,code});
      assert.equal(deniedUpgrade.status,403);
      assert.equal(deniedUpgrade.headers.has('Set-Cookie'),false);
      wrongSession = false;
      const upgrade = await mfa({action:'verify',challenge:await challenge(),code});
      assert.equal(upgrade.status,200);
      assert.deepEqual(await upgrade.json(),{verified:true});
      const cookie = upgrade.headers.get('Set-Cookie');
      for (const attr of ['HttpOnly','Secure','SameSite=strict','Path=/api/admin']) assert.ok(cookie.includes(attr));
      const proofCookie = cookie.split(';')[0];
      assert.equal((await byCookie(proofCookie)).status,401);
      assert.equal((await byCookie(replaced+'; '+proofCookie)).status,401);
      const inventory = await byCookie(primary+'; '+proofCookie);
      assert.equal(inventory.status,200);
      assert.deepEqual((await inventory.json()).companies,response.companies);
      await admin.query("update public.platform_memberships set status='suspended' where id=$1",[member]);
      assert.equal((await byCookie(primary+'; '+proofCookie)).status,403);
      assert.equal((await mfa({action:'challenge'})).status,403);
      const logout = await fetch(site+'/api/admin/session',{method:'DELETE',headers:{Origin:browserOrigin,Cookie:primary+'; '+proofCookie}});
      assert.equal(logout.status,200);
      assert.ok(logout.headers.getSetCookie().some(value=>value.startsWith('flexexa_admin_inventory=')&&value.includes('Max-Age=0')));
      assert.equal((await byCookie(proofCookie)).status,401);
      assert.deepEqual(await counts(),{receipts:3,events:3});
      console.log('Verified production Next TOTP step-up, cookie isolation, session binding and revoked inventory access.');
      if (verifyBrowser) {
        const { chromium } = requireBackend('playwright');
        const browser = await chromium.launch({
          executablePath:process.env.CHROMIUM_EXECUTABLE || '/usr/bin/chromium',
          handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false,
          args:['--no-sandbox','--disable-dev-shm-usage'],
        });
        try {
          const viewports = [{width:1440,height:1000},{width:390,height:844}];
          for (const viewport of viewports) {
            await admin.query("update public.platform_memberships set status='active' where id=$1",[member]);
            await admin.query("update auth.sessions set aal='aal1' where id=$1",[session]);
            const context = await browser.newContext({ viewport });
            try {
              const page = await context.newPage();
              const pageErrors = [];
              page.on('pageerror', error => pageErrors.push(error.message));
              await page.goto(browserOrigin+'/admin');
              await page.getByLabel('Mejladress').fill(loginEmail);
              await page.getByLabel('Lösenord',{exact:true}).fill(loginPassword);
              await page.getByRole('button',{name:'Logga in / skicka länk'}).click();
              const show = page.getByRole('button',{name:'Visa laddinventering'});
              const entry = page.getByRole('textbox',{name:'Kod från kodappen'});
              const verify = page.getByRole('button',{name:'Verifiera kod'});
              await show.waitFor();
              const primaryCookie = (await context.cookies()).find(item=>item.name==='flexexa_admin');
              assert.ok(primaryCookie?.httpOnly && primaryCookie.secure && primaryCookie.sameSite==='Strict');
              assert.equal(primaryCookie.path,'/api/admin');
              await show.click();
              await entry.fill('000000');
              await verify.click();
              await page.getByText('Koden kunde inte verifieras. Försök igen.').waitFor();
              await entry.fill(code);
              await verify.click();
              for (const company of response.companies) {
                await page.getByRole('cell',{name:company.label,exact:true}).waitFor();
              }
              assert.equal(await page.locator('table tbody tr').count(),2);
              const signedCookie = (await context.cookies()).find(item=>item.name==='flexexa_admin_inventory');
              assert.ok(signedCookie?.httpOnly && signedCookie.secure && signedCookie.sameSite==='Strict');
              assert.equal(signedCookie.path,'/api/admin');
              await admin.query(`insert into public.tenants(id,name,status)
                select ('00000000-0000-4000-8000-' || lpad(slot::text,12,'0'))::uuid,
                  'Browser pagination fixture ' || slot, 'active' from generate_series(1,999) as slots(slot)`);
              await show.click();
              const nextPage = page.getByRole('button',{name:'Nästa sida'});
              await nextPage.waitFor();
              assert.equal(await page.locator('table tbody tr').count(),1000);
              let failedPageUrl;
              await page.route(/\/api\/admin\/charging-inventory\?cursor=/, async route => {
                failedPageUrl = route.request().url();
                await route.fulfill({status:503, json:{error:'INVENTORY_UNAVAILABLE'}});
              }, {times:1});
              await nextPage.click();
              await page.getByText('Laddinventeringen kunde inte hämtas. Försök igen.').waitFor();
              assert.equal(await page.locator('table tbody tr').count(),1000);
              assert.ok(failedPageUrl);
              const retryResponse = page.waitForResponse(result=>result.url()===failedPageUrl);
              await nextPage.click();
              assert.equal((await retryResponse).status(),200);
              await page.getByRole('cell',{name:response.companies.at(-1).label,exact:true}).waitFor();
              assert.equal(await page.locator('table tbody tr').count(),1);
              assert.equal(await nextPage.count(),0);
              await show.click();
              await nextPage.waitFor();
              await admin.query("update public.platform_memberships set status='suspended' where id=$1",[member]);
              await nextPage.click();
              await page.getByText('Du saknar åtkomst till laddinventeringen.').waitFor();
              assert.equal(await page.locator('table tbody tr').count(),0);
              assert.equal(await nextPage.count(),0);
              await admin.query("delete from public.tenants where name like 'Browser pagination fixture %'");
              const logoutResponse = page.waitForResponse(result =>
                result.url()===browserOrigin+'/api/admin/session' && result.request().method()==='DELETE');
              await page.getByRole('button',{name:'Logga ut'}).click();
              assert.equal((await logoutResponse).status(),200);
              await page.getByRole('heading',{name:'Logga in.'}).waitFor();
              assert.equal((await context.cookies()).some(item=>item.name.startsWith('flexexa_admin')),false);
              assert.equal((await context.request.get(browserOrigin+'/api/admin/charging-inventory')).status(),401);
              assert.deepEqual(pageErrors,[]);
            } finally {
              await context.close();
            }
          }
          assert.deepEqual(await counts(),{receipts:11,events:11});
          console.log('Verified desktop and mobile Chromium admin login, inventory pagination retry, wrong code, revoked role and logout.');
        } finally {
          await browser.close();
        }
      }
    } finally {
      try {
        if (app.exitCode===null && app.signalCode===null) {
          const exited = once(app,'exit');
          app.kill();
          await exited;
        }
      } finally {
        await new Promise(done=>{
          fixture.close(done);
          fixture.closeAllConnections();
        });
      }
    }
  }
}
