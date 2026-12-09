import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startGoTrue, totp } from '../web/platform-inventory-gotrue.mjs';
import { localPostgres } from './test-support/audit-events-local-postgres.mjs';

const read = file => readFile(new URL(file, import.meta.url), 'utf8');

async function startDataApi(binary, db, postgresPort, signingKey) {
  const executable = resolve(binary);
  assert.match(execFileSync(executable, ['--version'], { encoding: 'utf8' }), /^PostgREST 16\.6\b/);
  const bind = createServer().listen(0, '127.0.0.1');
  await once(bind, 'listening');
  const { port } = bind.address();
  await new Promise(done => bind.close(done));
  const password = randomUUID();
  await db.query(`CREATE ROLE audit_postgrest LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}';
    GRANT authenticated, anon TO audit_postgrest`);
  const child = spawn(executable, [], { stdio: 'ignore', env: {
    PGRST_DB_URI: `postgres://audit_postgrest:${password}@127.0.0.1:${postgresPort}/postgres`,
    PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_DB_POOL: '2',
    PGRST_JWT_SECRET: signingKey, PGRST_JWT_AUD: 'authenticated',
    PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(port), PGRST_LOG_LEVEL: 'error',
  } });
  const origin = 'http://127.0.0.1:' + port;
  const stop = async () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  try {
    await once(child, 'spawn');
    for (let attempt = 0; attempt < 50 && child.exitCode === null; attempt++) {
      const response = await fetch(origin, { signal: AbortSignal.timeout(300) }).catch(() => undefined);
      if (response?.ok) return { origin, stop };
      await delay(50);
    }
    throw Error('Local PostgREST did not become ready');
  } catch (error) {
    await stop();
    throw error;
  }
}

async function setupAudit(db, ownerA, ownerB, operator) {
  const permission = randomUUID(), role = randomUUID(), operatorMembership = randomUUID();
  await db.query("INSERT INTO public.permissions(id,permission_key) VALUES($1,'audit.read')", [permission]);
  await db.query("INSERT INTO public.roles(id,role_key,scope_type) VALUES($1,'platform_admin','platform')", [role]);
  await db.query('INSERT INTO public.platform_memberships(id,user_id) VALUES($1,$2)', [operatorMembership, operator]);
  await db.query('INSERT INTO public.platform_membership_roles VALUES($1,$2)', [operatorMembership, role]);
  const actors = [];
  for (const [label, user] of [['a', ownerA], ['b', ownerB]]) {
    const [organization, tenant, auditor, membership] = Array.from({ length: 4 }, randomUUID);
    await db.query('INSERT INTO public.organizations(id) VALUES($1)', [organization]);
    await db.query('INSERT INTO public.tenants(id,organization_id,slug) VALUES($1,$2,$3)',
      [tenant, organization, 'f06-audit-probe-' + tenant]);
    await db.query("INSERT INTO public.roles(id,tenant_id,role_key,scope_type) VALUES($1,$2,'test-auditor','tenant')", [auditor, tenant]);
    await db.query("INSERT INTO public.role_permissions(tenant_id,role_id,permission_id,effect) VALUES($1,$2,$3,'allow')", [tenant, auditor, permission]);
    await db.query('INSERT INTO public.memberships(id,tenant_id,user_id) VALUES($1,$2,$3)', [membership, tenant, user]);
    await db.query('INSERT INTO public.membership_roles(tenant_id,membership_id,role_id) VALUES($1,$2,$3)', [tenant, membership, auditor]);
    actors.push({ tenant, user, membership, scope: 'tenant', action: 'f06-tenant-' + label });
  }
  actors.push({ tenant: null, user: operator, membership: operatorMembership, scope: 'platform', action: 'f06-platform' });
  for (const actor of actors) {
    actor.event = randomUUID();
    const receipt = randomUUID();
    await db.query('INSERT INTO public.idempotency_records(id,tenant_id,scope_type) VALUES($1,$2,$3)',
      [receipt, actor.tenant, actor.scope]);
    await db.query(`INSERT INTO public.audit_events
      (id,tenant_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,idempotency_record_id,scope_type)
      VALUES($1,$2,'user',$3,$4,'fixture',gen_random_uuid(),gen_random_uuid(),$5,$6)`,
    [actor.event, actor.tenant, actor.user, actor.action, receipt, actor.scope]);
  }
  return actors;
}

const checkout = process.env.FLEXEXA_CHARGING_CHECKOUT;
const gotrueBinary = process.env.FLEXEXA_GOTRUE_BINARY;
const postgrestBinary = process.env.FLEXEXA_POSTGREST_BINARY;
test('GoTrue and PostgREST verify F-06 audit isolation with actual signed sessions', {
  skip: !(checkout && gotrueBinary && postgrestBinary) &&
    'Requires local charging dependencies, official GoTrue 2.199.0 and PostgREST 16.6 binaries',
  timeout: 30_000,
}, async t => localPostgres(checkout, async (db, { password, port }) => {
  await db.query(await read('./test-support/audit-events-auth-bootstrap.sql'));
  const gotrue = await startGoTrue(gotrueBinary, { admin: db, password, port });
  try {
    await db.query(await read('./test-support/audit-events-rls-fixture.sql'));
    const api = await startDataApi(postgrestBinary, db, port, gotrue.signingKey);
    try {
      const auth = async (path, status, token, body) => {
        const response = await fetch(gotrue.origin + '/auth/v1/' + path, {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
          body: JSON.stringify(body), signal: AbortSignal.timeout(5_000),
        });
        assert.equal(response.status, status);
        if (status !== 204) return response.json();
      };
      const signup = () => auth('signup', 200, null, {
        email: randomUUID() + '@audit.example.invalid', password: randomBytes(24).toString('base64url'),
      });
      const [tenantA, tenantB, operator] = [await signup(), await signup(), await signup()];
      const [a, b, platform] = await setupAudit(db, tenantA.user.id, tenantB.user.id, operator.user.id);
      const enroll = await auth('factors', 200, operator.access_token, { factor_type: 'totp', friendly_name: 'Local audit proof' });
      const challenge = await auth(`factors/${enroll.id}/challenge`, 200, operator.access_token, {});
      const upgraded = await auth(`factors/${enroll.id}/verify`, 200, operator.access_token, {
        challenge_id: challenge.id, code: totp(enroll.totp.secret, Math.floor(Date.now() / 30_000)),
      });
      const tokenClaims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
      assert.equal(tokenClaims(operator.access_token).aal, 'aal1');
      assert.equal(tokenClaims(upgraded.access_token).aal, 'aal2');
      assert.equal(tokenClaims(upgraded.access_token).session_id, tokenClaims(operator.access_token).session_id);
      const events = '/audit_events?select=id,action&id=in.(' + [a.event, b.event, platform.event].join(',') + ')';
      const response = (token, method = 'GET') => fetch(api.origin + events, {
        method, headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(method === 'PATCH' && { 'Content-Type': 'application/json' }) },
        ...(method === 'PATCH' && { body: JSON.stringify({ action: 'unexpected' }) }), signal: AbortSignal.timeout(5_000),
      });
      const visible = async (token, expected) => {
        const result = await response(token);
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), expected.map(({ event: id, action }) => ({ id, action })));
      };
      const matrix = async () => {
        await visible(tenantA.access_token, [a]);
        await visible(tenantB.access_token, [b]);
        await visible(operator.access_token, []);
        await visible(upgraded.access_token, [platform]);
        assert.equal((await response(null)).status, 401);
        assert.equal((await response(tenantA.access_token, 'PATCH')).status, 403);
        const parts = upgraded.access_token.split('.');
        parts[2] = (parts[2][0] === 'a' ? 'b' : 'a') + parts[2].slice(1);
        assert.equal((await response(parts.join('.'))).status, 401);
      };
      const candidate = await read('../../supabase/rehearsals/consolidate-audit-read.sql');
      const policy = async action => {
        await db.query('BEGIN');
        try {
          await db.query("SELECT set_config('flexexa.audit_policy_action',$1,true)", [action]);
          await db.query(candidate);
          await db.query('COMMIT');
        } catch (error) {
          await db.query('ROLLBACK');
          throw error;
        }
      };
      await t.test('original policies over actual HTTP', matrix);
      await policy('apply');
      await t.test('combined policy observes tenant and platform role revocation', async () => {
        await matrix();
        await db.query("UPDATE public.memberships SET status='revoked' WHERE id=$1", [a.membership]);
        await db.query("UPDATE public.platform_memberships SET status='revoked' WHERE id=$1", [platform.membership]);
        await visible(tenantA.access_token, []);
        await visible(upgraded.access_token, []);
        await visible(tenantB.access_token, [b]);
        await db.query("UPDATE public.memberships SET status='active' WHERE id=$1", [a.membership]);
        await db.query("UPDATE public.platform_memberships SET status='active' WHERE id=$1", [platform.membership]);
        await visible(upgraded.access_token, [platform]);
      });
      await policy('optimize-tenant');
      await t.test('tenant lookup preserves grants, membership limits and platform revocation', async () => {
        await matrix();
        const { rows: [grants] } = await db.query(`SELECT
          has_function_privilege('anon','private.flexexa_audit_readable_tenants()','EXECUTE') AS anonymous,
          has_function_privilege('authenticated','private.flexexa_audit_readable_tenants()','EXECUTE') AS authorized`);
        assert.deepEqual(grants, { anonymous: false, authorized: true });
        const rpc = await fetch(api.origin + '/rpc/flexexa_audit_readable_tenants', {
          headers: { Authorization: 'Bearer ' + tenantA.access_token }, signal: AbortSignal.timeout(5_000),
        });
        assert.equal(rpc.status, 404);

        const secondMembership = randomUUID();
        await db.query('INSERT INTO public.memberships(id,tenant_id,user_id) VALUES($1,$2,$3)',
          [secondMembership, b.tenant, a.user]);
        await db.query(`INSERT INTO public.membership_roles(tenant_id,membership_id,role_id)
          SELECT tenant_id,$1,role_id FROM public.membership_roles WHERE membership_id=$2`, [secondMembership,b.membership]);
        const both = await response(tenantA.access_token);
        assert.equal(both.status, 200);
        assert.deepEqual((await both.json()).map(row=>row.id).sort(), [a.event,b.event].sort());
        await db.query('DELETE FROM public.membership_roles WHERE membership_id=$1', [secondMembership]);
        await db.query('DELETE FROM public.memberships WHERE id=$1', [secondMembership]);

        await db.query(`INSERT INTO public.membership_permission_overrides(tenant_id,membership_id,permission_id,effect)
          SELECT $1,$2,id,'deny' FROM public.permissions WHERE permission_key='audit.read'`, [a.tenant,a.membership]);
        await visible(tenantA.access_token, []);
        await visible(tenantB.access_token, [b]);
        await db.query('DELETE FROM public.membership_permission_overrides WHERE membership_id=$1', [a.membership]);
        await db.query("UPDATE public.memberships SET valid_until=now()-interval '1 second' WHERE id=$1", [a.membership]);
        await visible(tenantA.access_token, []);
        await db.query('UPDATE public.memberships SET valid_until=NULL WHERE id=$1', [a.membership]);
        await db.query("UPDATE public.permissions SET requires_mfa=true WHERE permission_key='audit.read'");
        await visible(tenantA.access_token, []);
        await visible(tenantB.access_token, []);
        await visible(upgraded.access_token, [platform]);
        await db.query("UPDATE public.permissions SET requires_mfa=false WHERE permission_key='audit.read'");
        await db.query("UPDATE public.platform_memberships SET status='revoked' WHERE id=$1", [platform.membership]);
        await visible(upgraded.access_token, []);
        await db.query("UPDATE public.platform_memberships SET status='active' WHERE id=$1", [platform.membership]);
        await matrix();
      });
      await db.query('GRANT EXECUTE ON FUNCTION private.flexexa_audit_readable_tenants() TO service_role');
      await assert.rejects(() => policy('revert-tenant-optimization'), /Unexpected Flexexa audit tenant lookup/);
      await matrix();
      await db.query('REVOKE EXECUTE ON FUNCTION private.flexexa_audit_readable_tenants() FROM service_role');
      await policy('revert-tenant-optimization');
      assert.equal((await db.query("SELECT to_regprocedure('private.flexexa_audit_readable_tenants()') AS lookup")).rows[0].lookup, null);
      await matrix();
      await policy('revert');
      await t.test('restored policies and logout deny a previously accepted AAL2 token', async () => {
        await matrix();
        await auth('logout?scope=local', 204, upgraded.access_token, {});
        await visible(upgraded.access_token, []);
        await visible(tenantB.access_token, [b]);
      });
      t.diagnostic('Official GoTrue 2.199.0 and PostgREST 16.6, PostgreSQL ' + (await db.query('SHOW server_version')).rows[0].server_version);
    } finally { await api.stop(); }
  } finally { await gotrue.stop(); }
}));
