import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { localPostgres } from './test-support/audit-events-local-postgres.mjs';

async function setup(db) {
  const tenant = kind => ({ id: randomUUID(), org: randomUUID(), role: randomUUID(), action: 'tenant-' + kind });
  const a = tenant('a'), b = tenant('b');
  const platform = { role: randomUUID(), action: 'platform' };
  const superadminRole = randomUUID();
  const permission = randomUUID(), alias = randomUUID();
  await db.query("INSERT INTO public.permissions(id,permission_key) VALUES($1,'audit.read'),($2,'audit.view')", [permission, alias]);
  await db.query("INSERT INTO public.permission_aliases VALUES('audit.view',$1)", [permission]);
  for (const group of [a, b]) {
    await db.query('INSERT INTO public.organizations(id) VALUES($1)', [group.org]);
    await db.query('INSERT INTO public.tenants(id,organization_id,slug) VALUES($1,$2,$3)',
      [group.id, group.org, 'f06-audit-probe-' + group.id]);
    await db.query("INSERT INTO public.roles(id,role_key,scope_type,tenant_id) VALUES($1,'auditor','tenant',$2)", [group.role, group.id]);
    await db.query("INSERT INTO public.role_permissions(tenant_id,role_id,permission_id,effect) VALUES($1,$2,$3,'allow')",
      [group.id, group.role, group === a ? permission : alias]);
  }
  await db.query("INSERT INTO public.roles(id,role_key,scope_type) VALUES($1,'platform_admin','platform'),($2,'superadmin','platform')",
    [platform.role, superadminRole]);
  const user = async ({ access, platformRole, machine } = {}) => {
    const identity = { id: randomUUID(), session: randomUUID(), membership: randomUUID() };
    await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)',
      [identity.id, identity.id + '@f06-audit-probe.invalid']);
    await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [identity.session, identity.id]);
    if (access) {
      identity.tenantMembership = randomUUID();
      await db.query('INSERT INTO public.memberships(id,tenant_id,user_id) VALUES($1,$2,$3)',
        [identity.tenantMembership, access.id, identity.id]);
      await db.query('INSERT INTO public.membership_roles(tenant_id,membership_id,role_id) VALUES($1,$2,$3)',
        [access.id, identity.tenantMembership, access.role]);
    }
    if (platformRole) {
      await db.query('INSERT INTO public.platform_memberships(id,user_id) VALUES($1,$2)', [identity.membership, identity.id]);
      await db.query('INSERT INTO public.platform_membership_roles VALUES($1,$2)', [identity.membership, platformRole]);
    }
    if (machine) await db.query('INSERT INTO private.flexexa_machine_principals VALUES($1)', [identity.id]);
    return identity;
  };
  const tenantA = await user({ access: a });
  const tenantB = await user({ access: b });
  const admin = await user({ platformRole: platform.role });
  const dual = await user({ access: a, platformRole: superadminRole });
  const service = await user({ access: a, platformRole: platform.role, machine: true });
  const outsider = await user();
  for (const [scope, group, actor] of [['tenant', a, tenantA], ['tenant', b, tenantB], ['platform', platform, admin]]) {
    const receipt = randomUUID();
    await db.query('INSERT INTO public.idempotency_records(id,tenant_id,scope_type) VALUES($1,$2,$3)', [receipt, group.id, scope]);
    await db.query(`INSERT INTO public.audit_events(tenant_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,idempotency_record_id,scope_type)
      VALUES($1,'user',$2,$3,'fixture',gen_random_uuid(),gen_random_uuid(),$4,$5)`, [group.id, actor.id, group.action, receipt, scope]);
  }
  return { a, b, platform, permission, tenantA, tenantB, admin, dual, service, outsider };
}

const checkout = process.env.FLEXEXA_CHARGING_CHECKOUT;
test('F-06 audit policy consolidation preserves two tenant and platform authorities with live revocation', {
  skip: !checkout && 'Set FLEXEXA_CHARGING_CHECKOUT to a local charging-subscription checkout with test dependencies',
  timeout: 30_000,
}, async t => localPostgres(checkout, async db => {
  const fixture = await readFile(new URL('./test-support/audit-events-rls-fixture.sql', import.meta.url), 'utf8');
  const candidate = await readFile(new URL('../../supabase/rehearsals/consolidate-audit-read.sql', import.meta.url), 'utf8');
  const roleProbe = await readFile(new URL('../../supabase/rehearsals/verify-audit-read-roles.sql', import.meta.url), 'utf8');
  const preflightSQL = await readFile(new URL('../../supabase/rehearsals/audit-read-preflight.sql', import.meta.url), 'utf8');
  for (const name of ['audit-events-auth-bootstrap.sql', 'audit-events-auth-projection.sql']) {
    await db.query(await readFile(new URL('./test-support/' + name, import.meta.url), 'utf8'));
  }
  await db.query(fixture);
  t.diagnostic(`PostgreSQL ${(await db.query('SHOW server_version')).rows[0].server_version}`);
  const { a, b, platform, permission, tenantA, tenantB, admin, dual, service, outsider } = await setup(db);
  const allActions = [a.action, b.action, platform.action].sort();
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  const select = async () => (await rows('SELECT action FROM public.audit_events ORDER BY action')).map(row => row.action);
  const tx = async (commit, run) => {
    await db.query('BEGIN');
    try {
      const result = await run();
      await db.query(commit ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
  };
  const actor = (role, claims, run) => tx(false, async () => {
    await db.query(`SET LOCAL ROLE ${role}`);
    await db.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims)]);
    return run();
  });
  const jwt = (user, opts = {}) => ({ sub: user.id, session_id: user.session, role: 'authenticated', aal: 'aal2', ...opts });
  const expect = async (claims, actions) => assert.deepEqual(await actor('authenticated', claims, select), actions.sort());
  const scope = (action, commit, beforeChange) => tx(commit, async () => {
    await db.query("SELECT set_config('flexexa.audit_policy_action',$1,true)", [action]);
    await beforeChange?.();
    await db.query(candidate);
    assert.equal((await catalog()).length, action === 'apply' ? 1 : 2);
  });
  const catalog = () => rows(`SELECT policyname,permissive,roles,cmd,qual,with_check
    FROM pg_policies WHERE schemaname='public' AND tablename='audit_events' ORDER BY policyname`);
  const databaseState = () => rows(`SELECT relacl::text,relrowsecurity,relforcerowsecurity,
    (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid='public.audit_events'::regclass AND tgname='audit_events_append_only')
    FROM pg_class WHERE oid='public.audit_events'::regclass`);
  const denied = { code: '42501' };
  const immutable = { code: '23514', message: 'AUDIT_IMMUTABLE' };

  const matrix = async () => {
    assert.deepEqual(await actor('authenticated', jwt(tenantA), () => rows(
      "SELECT current_user, row_security_active('public.audit_events') AS rls")), [{ current_user: 'authenticated', rls: true }]);
    await expect(jwt(tenantA, { aal: 'aal1' }), [a.action]);
    await expect(jwt(tenantB), [b.action]);
    await expect(jwt(admin), [platform.action]);
    await expect(jwt(dual), [a.action, platform.action]);
    await expect(jwt(dual, { aal: 'aal1' }), [a.action]);
    await expect(jwt(admin, { aal: 'aal1' }), []);
    await expect(jwt(admin, { role: 'service_role' }), []);
    await expect(jwt(admin, { session_id: outsider.session }), []);
    await expect(jwt(admin, { session_id: randomUUID() }), []);
    await expect(jwt(dual, { is_anonymous: true }), []);
    await expect(jwt(service), []);
    await expect(jwt(outsider), []);
    await expect({}, []);
    await assert.rejects(actor('anon', jwt(dual), select), denied);
    assert.deepEqual(await actor('service_role', {}, select), allActions);
    await assert.rejects(actor('authenticated', jwt(dual), () => db.query("UPDATE public.audit_events SET action='changed'")), denied);
    await assert.rejects(actor('authenticated', jwt(dual), () => db.query('DELETE FROM public.audit_events')), denied);
    await assert.rejects(actor('authenticated', jwt(dual), () => db.query('INSERT INTO public.audit_events DEFAULT VALUES')), denied);
    await assert.rejects(actor('service_role', {}, () => db.query("UPDATE public.audit_events SET action='changed'")), immutable);
    await assert.rejects(actor('service_role', {}, () => db.query('DELETE FROM public.audit_events')), immutable);
  };

  const revocation = async () => {
    const token = jwt(dual);
    await db.query("UPDATE public.membership_roles SET valid_until=now() WHERE membership_id=$1", [dual.tenantMembership]);
    await expect(token, [platform.action]);
    await db.query('UPDATE public.membership_roles SET valid_until=NULL WHERE membership_id=$1', [dual.tenantMembership]);
    await db.query("INSERT INTO public.membership_permission_overrides(tenant_id,membership_id,permission_id,effect) VALUES($1,$2,$3,'deny')",
      [a.id, dual.tenantMembership, permission]);
    await expect(token, [platform.action]);
    await expect(jwt(tenantA), [a.action]);
    await db.query('DELETE FROM public.membership_permission_overrides WHERE membership_id=$1', [dual.tenantMembership]);
    await db.query("UPDATE public.memberships SET status='revoked' WHERE id=$1", [dual.tenantMembership]);
    await expect(token, [platform.action]);
    await db.query("UPDATE public.memberships SET status='active' WHERE id=$1", [dual.tenantMembership]);
    await db.query("UPDATE public.platform_memberships SET status='revoked' WHERE id=$1", [dual.membership]);
    await expect(token, [a.action]);
    await db.query("UPDATE public.platform_memberships SET status='active' WHERE id=$1", [dual.membership]);
    await db.query("UPDATE auth.sessions SET not_after=now()-interval '1 minute' WHERE id=$1", [dual.session]);
    await expect(token, [a.action]);
    await db.query('UPDATE auth.sessions SET not_after=NULL WHERE id=$1', [dual.session]);
    await db.query("UPDATE auth.users SET banned_until=now()+interval '1 day' WHERE id=$1", [admin.id]);
    await expect(jwt(admin), []);
    await db.query('UPDATE auth.users SET banned_until=NULL WHERE id=$1', [admin.id]);
    await db.query("UPDATE public.roles SET status='retired' WHERE id=$1", [platform.role]);
    await expect(jwt(admin), []);
    await db.query("UPDATE public.roles SET status='active' WHERE id=$1", [platform.role]);
    await db.query('DELETE FROM auth.sessions WHERE id=$1', [admin.session]);
    await expect(jwt(admin), []);
    await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [admin.session, admin.id]);
    await expect(token, [a.action, platform.action]);
    await expect(jwt(admin), [platform.action]);
  };

  const emailDigest = id => createHash('sha256').update(id + '@f06-audit-probe.invalid').digest('hex');
  const hostedCohort = { tenant_a: a.id, tenant_b: b.id, user_a: tenantA.id, user_b: tenantB.id,
    platform_user: admin.id, platform_session: admin.session, user_a_email_sha256: emailDigest(tenantA.id),
    user_b_email_sha256: emailDigest(tenantB.id), platform_email_sha256: emailDigest(admin.id) };
  const authState = () => rows(`SELECT 'user' AS kind,to_jsonb(u) AS entry,xmin::text AS row_version FROM auth.users u
    UNION ALL SELECT 'session',to_jsonb(s),xmin::text FROM auth.sessions s ORDER BY 1,2`);
  const proof = (state, cohort = hostedCohort) => tx(false, async () => {
    const notices = [];
    const onNotice = event => notices.push(event.message);
    db.on('notice', onNotice);
    try {
      await db.query("SET LOCAL search_path=pg_catalog; SET LOCAL statement_timeout='15s'");
      await db.query("SELECT set_config('flexexa.audit_probe_fixture',$1,true),set_config('flexexa.audit_probe_policy_state',$2,true)",
        [JSON.stringify(cohort), state]);
      await db.query(roleProbe);
      assert.deepEqual(notices, [
        `F-06 audit ${state} passed two tenants, platform session and role, revocation and fixture rollback without Auth writes`,
      ]);
    } finally { db.off('notice', onNotice); }
  });
  await t.test('read-only preflight distinguishes a real AAL2 test session from local role claims', async () => {
    const preflight = async () => {
      await db.query('BEGIN READ ONLY');
      try { return (await db.query(preflightSQL)).rows[0].audit_preflight; }
      finally { await db.query('ROLLBACK'); }
    };
    const before = await preflight();
    assert.deepEqual(before.policies.map(policy => policy.name), ['audit_events_authorized_read', 'platform_audit_read']);
    assert.equal(before.marked_active_tenants, 2);
    assert.equal(before.marked_tenant_active_human_memberships, 3);
    assert.equal(before.marked_tenant_audit_events, 2);
    assert.equal(before.marked_platform_audit_events, 0);
    assert.equal(before.active_human_platform_admins, 2);
    assert.equal(before.human_platform_admins_with_verified_totp, 0);
    assert.equal(before.human_platform_admins_with_active_aal2_session, 0);
    assert.equal(before.authenticated_can_read_audit, true);
    assert.equal(before.anon_can_read_audit, false);
    await db.query("INSERT INTO auth.mfa_factors VALUES(gen_random_uuid(),$1,'totp','verified')", [admin.id]);
    await db.query("UPDATE auth.sessions SET aal='aal2' WHERE id=$1", [admin.session]);
    try {
      const after = await preflight();
      assert.equal(after.human_platform_admins_with_verified_totp, 1);
      assert.equal(after.human_platform_admins_with_active_aal2_session, 1);
      await db.query("UPDATE auth.sessions SET not_after=clock_timestamp()-interval '1 minute' WHERE id=$1", [admin.session]);
      assert.equal((await preflight()).human_platform_admins_with_active_aal2_session, 0);
    } finally {
      await db.query("UPDATE auth.sessions SET aal='aal1',not_after=NULL WHERE id=$1", [admin.session]);
      await db.query('DELETE FROM auth.mfa_factors WHERE user_id=$1', [admin.id]);
    }
    assert.deepEqual(await preflight(), before);
  });
  const original = await catalog(), intact = await databaseState();
  assert.equal(original.length, 2);
  await t.test('separate hosted policy definitions', async () => { await matrix(); await revocation(); });
  await t.test('rollback-only split proof with existing disposable Auth session', async () => {
    const unchanged = await authState();
    await proof('split');
    await assert.rejects(proof('split', { ...hostedCohort, platform_session: outsider.session }),
      /disposable audit cohort or existing session is unavailable/);
    await assert.rejects(proof('split', { ...hostedCohort, tenant_b: a.id }), /requires distinct disposable tenants/);
    await assert.rejects(proof('split', { ...hostedCohort, platform_email_sha256: emailDigest(outsider.id) }),
      /disposable audit cohort or existing session is unavailable/);
    assert.deepEqual(await authState(), unchanged);
  });
  await assert.rejects(scope('apply', false, () => db.query('GRANT UPDATE(action) ON public.audit_events TO authenticated')),
    /Unexpected Flexexa audit-read RLS or ACL/);
  await assert.rejects(scope('apply', false, () => db.query('ALTER TABLE public.audit_events DISABLE TRIGGER audit_events_append_only')),
    /Unexpected Flexexa audit-read helper or append-only trigger/);
  await assert.rejects(scope('apply', false, () => db.query('GRANT EXECUTE ON FUNCTION private.flexexa_current_policy_admin() TO anon')),
    /Unexpected Flexexa audit-read helper or append-only trigger/);
  await t.test('managed ACL pair allows apply and revert, mixed ACLs fail closed', async () => {
    const table = 'REVOKE SELECT, INSERT, UPDATE, DELETE ON public.audit_events FROM service_role';
    const helper = 'REVOKE EXECUTE ON FUNCTION private.flexexa_has_permission(uuid,text) FROM service_role';
    for (const drift of [table, helper]) {
      await assert.rejects(scope('apply', false, () => db.query(drift)),
        /Unexpected Flexexa audit-read helper or append-only trigger/);
    }
    await tx(false, async () => {
      await db.query(table);
      await db.query(helper);
      const managed = await databaseState();
      await db.query("SELECT set_config('flexexa.audit_policy_action','apply',true)");
      await db.query(candidate);
      assert.equal((await catalog()).length, 1);
      assert.deepEqual(await databaseState(), managed);
      await db.query("SELECT set_config('flexexa.audit_policy_action','revert',true)");
      await db.query(candidate);
      assert.deepEqual(await catalog(), original);
      assert.deepEqual(await databaseState(), managed);
    });
    assert.deepEqual(await databaseState(), intact);
  });
  await scope('apply', false);
  assert.deepEqual(await catalog(), original);
  await scope('apply', true);
  const combined = await catalog();
  assert.deepEqual(await databaseState(), intact);
  await assert.rejects(scope('apply', false), /Unexpected Flexexa audit-read policy definitions/);
  await t.test('combined policy', async () => { await matrix(); await revocation(); });
  await t.test('rollback-only combined proof leaves Auth and policy catalogue unchanged', async () => {
    const unchanged = await authState();
    await proof('combined');
    assert.deepEqual(await authState(), unchanged);
    assert.deepEqual(await catalog(), combined);
  });
  await scope('revert', false);
  assert.deepEqual(await catalog(), combined);
  await scope('revert', true);
  assert.deepEqual(await catalog(), original);
  assert.deepEqual(await databaseState(), intact);
  await t.test('restored policies', async () => { await matrix(); await revocation(); });
}));
