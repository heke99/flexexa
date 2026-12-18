// Optional verifier for the official v2.199.0 Linux amd64 GoTrue release.
// Extract the verified archive together with its migrations/ directory.
// https://github.com/supabase/auth/releases/download/v2.199.0/auth-v2.199.0-amd64.tar.xz
// Archive SHA-256: 056ed85d91c2077746fbf639e19ffdd557460c561139dada217f9560606d6852
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  await new Promise(done => {
    server.close(done);
    server.closeAllConnections();
  });
}

async function ready(child, url, status) {
  for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(500) }).catch(() => undefined);
    if (response?.status === status) return;
    await delay(100);
  }
  throw Error('Local server did not become ready');
}

async function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

// The gateway mounts the standalone GoTrue service at the hosted Auth prefix.
// Edge runs from the application's source in Node. Only the REST routing is emulated.
export async function startGoTrue(binary, { admin, password, port, jwtLifetime = 3600 }) {
  const signingKey = randomBytes(32).toString('hex');
  const challenges = new Map();
  const serviceKey = randomUUID();
  const settingsSecret = randomBytes(32).toString('hex');
  const authPortProbe = createServer();
  const authPort = await listen(authPortProbe);
  await close(authPortProbe);
  const authServer = 'http://127.0.0.1:' + authPort;
  let handleApplications;
  const gateway = createServer(async (request, response) => {
    const send = (status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    try {
      const path = new URL(request.url, origin);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (path.pathname.startsWith('/auth/v1/')) {
        const upstream = await fetch(authServer + path.pathname.slice('/auth/v1'.length) + path.search, {
          method: request.method, body: body.length ? body : undefined, signal: AbortSignal.timeout(5000),
          headers: {
            ...(request.headers.authorization && { Authorization: request.headers.authorization }),
            ...(request.headers['content-type'] && { 'Content-Type': request.headers['content-type'] }),
          },
        });
        const type = upstream.headers.get('content-type');
        const payload = Buffer.from(await upstream.arrayBuffer());
        if (upstream.ok && path.pathname.endsWith('/challenge')) {
          const data = JSON.parse(payload);
          challenges.set(data.id, data.expires_at);
        }
        return response.writeHead(upstream.status, {
          ...(type && { 'Content-Type': type }),
        }).end(payload);
      }
      if (path.pathname === '/functions/v1/flexexa-applications' && request.method === 'POST') {
        const result = await handleApplications(new Request(path, { method: 'POST', headers: request.headers, body }));
        return send(result.status, await result.json());
      }
      if (request.method !== 'POST' || request.headers.authorization !== 'Bearer ' + serviceKey) return send(404, {});
      const input = JSON.parse(body);
      if (path.pathname === '/rest/v1/rpc/flexexa_applications_admin') {
        const { rows: [row] } = await admin.query(
          "select exists(select from public.platform_memberships where user_id=$1 and status='active') as active",
          [input.p_actor]);
        if (!row.active || input.p_secret !== settingsSecret) return send(403, {});
        if (input.p_action === 'owner_login') return send(200, { ok: true });
        if (input.p_action === 'admin_list') return send(200, { applications: [], count: 0 });
        return send(400, {});
      }
      if (path.pathname === '/rest/v1/rpc/flexexa_platform_charging_inventory_for_actor') {
        const connection = await admin.connect();
        try {
          await connection.query('begin');
          await connection.query('set local role service_role');
          const { rows: [row] } = await connection.query(
            'select public.flexexa_platform_charging_inventory_for_actor($1,$2,$3,$4,$5,$6) as result',
            [input.p_secret, input.p_actor, input.p_session, input.p_correlation, input.p_after, input.p_page]);
          await connection.query('commit');
          return send(200, row.result);
        } catch (error) {
          return send(error.code === '42501' ? 403 : 500, {});
        } finally {
          try { await connection.query('rollback'); } finally { connection.release(); }
        }
      }
      return send(404, {});
    } catch {
      return send(500, {});
    }
  });
  const origin = 'http://127.0.0.1:' + await listen(gateway);
  const env = {
    GOTRUE_API_HOST: '127.0.0.1', GOTRUE_API_PORT: String(authPort),
    API_EXTERNAL_URL: origin + '/auth/v1',
    GOTRUE_SITE_URL: origin, GOTRUE_DB_DRIVER: 'postgres',
    DATABASE_URL: 'postgres://postgres:' + password + '@127.0.0.1:' + port + '/postgres?sslmode=disable&search_path=auth%2Cpublic',
    GOTRUE_JWT_SECRET: signingKey, GOTRUE_JWT_ISSUER: origin + '/auth/v1',
    GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_EXP: String(jwtLifetime),
    GOTRUE_DB_MAX_POOL_SIZE: '4', GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'true',
    GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true', GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true',
  };
  let authProcess;
  try {
    const cwd = dirname(resolve(binary));
    const migrate = spawn(resolve(binary), ['migrate'], { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let migrationError = '';
    migrate.stderr.on('data', chunk => { migrationError = (migrationError + chunk).slice(-2000); });
    const [migrationStatus] = await once(migrate, 'close');
    if (migrationStatus !== 0) throw Error('Local GoTrue migrations failed: ' + migrationError.replaceAll(password, '[redacted]'));
    authProcess = spawn(resolve(binary), ['serve'], { cwd, env, stdio: 'ignore' });
    await ready(authProcess, authServer + '/health', 200);
    const health = await fetch(authServer + '/health').then(response => response.json());
    assert.equal(health.version, 'v2.199.0');
    globalThis.Deno = { env: { get: name => ({ SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: serviceKey })[name] }, serve: () => {} };
    ({ handleApplications } = await import('../../supabase/functions/flexexa-applications/index.ts'));
    return { origin, signingKey, settingsSecret, challenges, stop: async () => {
      try { await close(gateway); } finally { await stop(authProcess); }
    } };
  } catch (error) {
    await close(gateway);
    if (authProcess) await stop(authProcess);
    throw error;
  }
}

export function totp(secret, counter) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let accumulator = 0;
  let bits = 0;
  const key = [];
  for (const char of secret) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw Error('Invalid local factor seed format');
    accumulator = (accumulator << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key.push((accumulator >>> bits) & 255);
    }
  }
  const challenge = Buffer.alloc(8);
  challenge.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', Buffer.from(key)).update(challenge).digest();
  const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export async function verifyWithGoTrue({ origin, signingKey, settingsSecret, challenges }, admin, { staggeredExpiry = false } = {}) {
  const credentials = { email: 'admin@inventory-fixture.test', password: randomBytes(24).toString('base64url') };
  const auth = (path, { token, body, method = body === undefined ? 'GET' : 'POST' } = {}) => fetch(origin + '/auth/v1/' + path, {
    method, headers: { ...(token && { Authorization: 'Bearer ' + token }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000),
  });
  const claims = (token, assurance) => {
    const [header, payload, signature] = token.split('.');
    assert.equal(JSON.parse(Buffer.from(header, 'base64url')).alg, 'HS256');
    const actual = Buffer.from(signature, 'base64url');
    const expected = createHmac('sha256', signingKey).update(header + '.' + payload).digest();
    assert.ok(actual.length === expected.length && timingSafeEqual(actual, expected));
    const result = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.equal(result.iss, origin + '/auth/v1');
    assert.equal(result.aal, assurance);
    assert.equal(result.aud, 'authenticated');
    assert.equal(result.role, 'authenticated');
    assert.ok(result.exp > Date.now() / 1000);
    assert.match(result.session_id, /^[\w-]{36}$/);
    return result;
  };
  const sessionRow = async (id) => (await admin.query('select user_id, aal from auth.sessions where id=$1', [id])).rows[0];
  const assertChallenge = (id, expiry) => {
    assert.equal(challenges.get(id), expiry);
    assert.ok(Number.isSafeInteger(expiry) && expiry > Date.now() / 1000);
  };
  const signup = await auth('signup', { body: credentials });
  assert.equal(signup.status, 200);
  const { user: { id: actor }, access_token: signupToken } = await signup.json();
  assert.equal((await auth('logout?scope=local', { token: signupToken, method: 'POST' })).status, 204);
  const firstLogin = await auth('token?grant_type=password', { body: credentials });
  assert.equal(firstLogin.status, 200);
  const { access_token: firstToken } = await firstLogin.json();
  const firstClaims = claims(firstToken, 'aal1');
  const initialUser = await auth('user', { token: firstToken }).then(response => response.json());
  assert.deepEqual(initialUser.factors ?? [], []);
  const enrolled = await auth('factors', { token: firstToken, body: { factor_type: 'totp', friendly_name: 'Local verification' } });
  assert.equal(enrolled.status, 200);
  const { id: factor, totp: { secret } } = await enrolled.json();
  const challengeResponse = await auth('factors/' + factor + '/challenge', { token: firstToken, body: {} });
  assert.equal(challengeResponse.status, 200);
  const { id: firstChallenge, expires_at: firstExpiry } = await challengeResponse.json();
  assertChallenge(firstChallenge, firstExpiry);
  const firstCounter = Math.floor(Date.now() / 30000);
  const firstVerify = await auth('factors/' + factor + '/verify', { token: firstToken, body: {
    challenge_id: firstChallenge, code: totp(secret, firstCounter),
  } });
  assert.equal(firstVerify.status, 200);
  const { access_token: enrolledToken } = await firstVerify.json();
  assert.equal(claims(enrolledToken, 'aal2').session_id, firstClaims.session_id);
  const verifiedUser = await auth('user', { token: enrolledToken }).then(response => response.json());
  assert.deepEqual(verifiedUser.factors.map(({ id, status, factor_type }) => ({ id, status, factor_type })),
    [{ id: factor, status: 'verified', factor_type: 'totp' }]);
  assert.deepEqual(await sessionRow(firstClaims.session_id), { user_id: actor, aal: 'aal2' });
  assert.equal((await auth('logout?scope=local', { token: enrolledToken, method: 'POST' })).status, 204);
  assert.equal(await sessionRow(firstClaims.session_id), undefined);
  console.log('Official GoTrue v2.199.0 verified password AAL1, first TOTP enrollment and AAL2, then revoked that session.');

  const [membership, role, tenantA, tenantB] = Array.from({ length: 4 }, randomUUID);
  await admin.query("insert into flexexa_acquisition.settings values(true, encode(sha256(convert_to($1,'UTF8')),'hex'))", [settingsSecret]);
  await admin.query("insert into public.platform_memberships values($1,$2,'active')", [membership, actor]);
  await admin.query("insert into public.roles values($1,'platform_admin','platform','active')", [role]);
  await admin.query('insert into public.platform_membership_roles values($1,$2)', [membership, role]);
  await admin.query("insert into public.tenants values($1,'Test A','active'),($2,'Test B','active')", [tenantA, tenantB]);
  await admin.query("insert into public.assets values(gen_random_uuid(),$1,'ev'),(gen_random_uuid(),$2,'evse')", [tenantA, tenantB]);

  const finder = createServer();
  const nextPort = await listen(finder);
  await close(finder);
  const site = 'http://localhost:' + nextPort;
  const next = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(nextPort)], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', FLEXEXA_SUPABASE_URL: origin,
      FLEXEXA_SUPABASE_KEY: 'local-publishable', FLEXEXA_WAITLIST_SECRET: settingsSecret }, stdio: 'ignore',
  });
  try {
    const inventory = site + '/api/admin/charging-inventory';
    await ready(next, inventory, 401);
    const request = (path, { body, method = body === undefined ? 'GET' : 'POST', cookie } = {}) => fetch(site + path, {
      method, headers: { Origin: site,
        ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
      ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000),
    });
    const sessionPath = '/api/admin/session';
    // Wait for a fresh authenticator step so the valid code cannot replay enrollment.
    await delay(Math.max(0, (firstCounter + 1) * 30000 - Date.now() + 150));
    const login = await request(sessionPath, { body: credentials });
    assert.equal(login.status, 200);
    const primary = login.headers.getSetCookie()[0].split(';')[0];
    assert.ok(primary.startsWith('flexexa_admin='));
    const primaryToken = primary.slice('flexexa_admin='.length);
    const fresh = claims(primaryToken, 'aal1');
    assert.notEqual(fresh.session_id, firstClaims.session_id);
    assert.deepEqual(await sessionRow(fresh.session_id), { user_id: actor, aal: 'aal1' });
    assert.equal((await fetch(inventory, { headers: { Cookie: primary } })).status, 401);
    assert.equal((await fetch(inventory, { headers: { Authorization: 'Bearer ' + primaryToken } })).status, 403);

    const mfa = body => request(sessionPath + '/mfa', { body, cookie: primary });
    const begin = async () => {
      const response = await mfa({ action: 'challenge' });
      assert.equal(response.status, 200);
      const { challenge } = await response.json();
      const [, challengeFactor, id, deadline] = challenge.split('.');
      const expiry = challenges.get(id);
      assertChallenge(id, expiry);
      assert.equal(challengeFactor, factor);
      assert.ok(Number(deadline) <= expiry && Number(deadline) > Date.now() / 1000);
      return challenge;
    };
    if (staggeredExpiry) await delay(5000);
    const nowCounter = Math.floor(Date.now() / 30000);
    const currentCodes = [-1, 0, 1].map(offset => totp(secret, nowCounter + offset));
    const wrong = ['000000', '000001', '000002', '000003'].find(value => !currentCodes.includes(value));
    const denied = await mfa({ action: 'verify', challenge: await begin(), code: wrong });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.has('Set-Cookie'), false);
    assert.deepEqual(await sessionRow(fresh.session_id), { user_id: actor, aal: 'aal1' });

    const challenge = await begin();
    const code = totp(secret, Math.floor(Date.now() / 30000));
    const upgrade = await mfa({ action: 'verify', challenge, code });
    assert.equal(upgrade.status, 200);
    assert.deepEqual(await upgrade.json(), { verified: true });
    const [proofHeader] = upgrade.headers.getSetCookie();
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=strict', 'Path=/api/admin']) assert.ok(proofHeader.includes(attribute));
    const proof = proofHeader.split(';')[0];
    assert.ok(proof.startsWith('flexexa_admin_inventory='));
    const aal2Token = proof.slice(proof.indexOf('.') + 1);
    const upgraded = claims(aal2Token, 'aal2');
    assert.equal(upgraded.sub, actor);
    assert.equal(upgraded.session_id, fresh.session_id);
    assert.deepEqual(await sessionRow(fresh.session_id), { user_id: actor, aal: 'aal2' });
    assert.equal((await fetch(inventory, { headers: { Cookie: proof } })).status, 401);
    const cookie = primary + '; ' + proof;
    const allowed = await fetch(inventory, { headers: { Cookie: cookie } });
    assert.equal(allowed.status, 200);
    assert.deepEqual((await allowed.json()).companies, [
      { tenant_id: tenantA, label: 'Test A', asset_count: 1 },
      { tenant_id: tenantB, label: 'Test B', asset_count: 1 },
    ].sort((a, b) => a.tenant_id.localeCompare(b.tenant_id)));
    const { rows: [counts] } = await admin.query(`select
      (select count(*)::int from public.idempotency_records where actor_id=$1) receipts,
      (select count(*)::int from public.audit_events where actor_id=$1) events`, [actor]);
    assert.deepEqual(counts, { receipts: 1, events: 1 });
    console.log('Verified Next admin step-up against real Auth: verified factor, live expiry, signed same-session AAL2 and two companies through real Edge and PostgreSQL gates.');

    await admin.query(`insert into public.tenants(id,name,status)
      select ('00000000-0000-4000-8000-' || lpad(slot::text,12,'0'))::uuid,
        'Pagination fixture ' || slot, case when slot=1000 then 'inactive' else 'active' end
      from generate_series(1,1000) as slots(slot)`);
    const readPage = query => fetch(inventory + query, { headers: { Cookie: cookie } });
    const first = await readPage('');
    assert.equal(first.status,200);
    const firstPage = await first.json();
    assert.equal(firstPage.companies.length,1000);
    assert.equal(firstPage.has_more,true);
    assert.equal(firstPage.next_cursor,firstPage.companies.at(-1).tenant_id);
    const second = await readPage('?cursor=' + firstPage.next_cursor);
    assert.equal(second.status,200);
    const secondPage = await second.json();
    assert.equal(secondPage.companies.length,1);
    assert.equal(secondPage.has_more,false);
    assert.equal(secondPage.next_cursor,null);
    const companies = [...firstPage.companies,...secondPage.companies];
    const {rows:expectedCompanies} = await admin.query("select id as tenant_id from public.tenants where status='active' order by id");
    assert.deepEqual(companies.map(row=>({tenant_id:row.tenant_id})),expectedCompanies);
    assert.equal((await readPage('?cursor=invalid')).status,400);
    assert.equal((await readPage('?cursor='+firstPage.next_cursor+'&cursor='+firstPage.next_cursor)).status,400);
    assert.equal((await readPage('?status=inactive')).status,400);
    const {rows:[paginationCounts]}=await admin.query(`select
      (select count(*)::int from public.idempotency_records where actor_id=$1) as receipts,
      (select count(*)::int from public.audit_events where actor_id=$1) as events`,[actor]);
    assert.deepEqual(paginationCounts,{receipts:3,events:3});
    console.log(JSON.stringify({firstPage:firstPage.companies.length,secondPage:secondPage.companies.length,
      activeCompanies:companies.length,audits:paginationCounts.events}));

    await admin.query("update public.platform_memberships set status='suspended' where id=$1", [membership]);
    assert.equal((await readPage('?cursor='+firstPage.next_cursor)).status,403);
    await admin.query("update public.platform_memberships set status='active' where id=$1", [membership]);
    if (staggeredExpiry) {
      assert.ok(upgraded.exp >= fresh.exp + 4);
      await delay(Math.max(0, fresh.exp * 1000 - Date.now() + 150));
      assert.equal((await auth('user', { token: primaryToken })).status, 403);
      assert.equal((await auth('user', { token: aal2Token })).status, 200);
    }
    const independent = await auth('token?grant_type=password', { body: credentials });
    assert.equal(independent.status, 200);
    const { access_token: independentToken } = await independent.json();
    const independentSession = claims(independentToken, 'aal1').session_id;
    assert.notEqual(independentSession, fresh.session_id);
    const inventoryStatusAfterTimePasses = (await fetch(inventory, { headers: { Cookie: cookie } })).status;
    const mismatchedCookie = `flexexa_admin=${independentToken}; ${proof}`;
    assert.equal((await fetch(inventory, { headers: { Cookie: mismatchedCookie } })).status, 401);
    assert.equal((await request(sessionPath, { method: 'DELETE', cookie: proof })).status, 200);
    assert.equal((await auth('user', { token: aal2Token })).status, 200);
    const logout = await request(sessionPath, { method: 'DELETE', cookie });
    assert.equal(logout.status, 200);
    const cleared = logout.headers.getSetCookie();
    assert.equal(cleared.length, 2);
    assert.ok(cleared.every(value => value.includes('Max-Age=0')));
    const ended = await sessionRow(fresh.session_id) === undefined;
    if (staggeredExpiry) console.log(`Expired primary plus live bound proof: inventory HTTP ${inventoryStatusAfterTimePasses}; GoTrue session revoked ${ended}.`);
    assert.equal(inventoryStatusAfterTimePasses, staggeredExpiry ? 401 : 200);
    assert.ok(ended);
    for (const token of [primaryToken, aal2Token]) {
      const stale = await auth('user', { token });
      assert.equal(stale.status, 403);
      assert.equal((await stale.json()).error_code, staggeredExpiry && token === primaryToken ? 'bad_jwt' : 'session_not_found');
    }
    assert.equal((await fetch(inventory, { headers: { Cookie: cookie } })).status, 401);
    assert.equal((await request(sessionPath, { method: 'DELETE', cookie })).status, 200);
    assert.deepEqual(await sessionRow(independentSession), { user_id: actor, aal: 'aal1' });
    assert.equal((await auth('user', { token: independentToken })).status, 200);
    await admin.query('delete from public.platform_membership_roles where platform_membership_id=$1', [membership]);
    await admin.query('delete from public.platform_memberships where id=$1', [membership]);
    await admin.query('delete from auth.users where id=$1', [actor]);
    const { rows: [remaining] } = await admin.query(`select
      (select count(*)::int from auth.users where id=$1) users,
      (select count(*)::int from auth.sessions where user_id=$1) sessions,
      (select count(*)::int from auth.mfa_factors where user_id=$1) factors,
      (select count(*)::int from auth.refresh_tokens where user_id=$1::uuid::text) tokens`, [actor]);
    assert.deepEqual(remaining, { users: 0, sessions: 0, factors: 0, tokens: 0 });
    console.log('Verified role revocation, Next logout denies both current Auth tokens, repeated logout preserves a separate session, and no local Auth fixtures remain.');
  } finally {
    await stop(next);
  }
}
