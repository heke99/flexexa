-- Read-only counts for deciding whether the hosted audit rehearsal can run.
-- The result contains no user, tenant, session, event or factor identifiers.
WITH candidate_tenants AS (
  SELECT id FROM public.tenants WHERE slug LIKE 'f06-audit-probe-%' AND status = 'active'
), human AS (
  SELECT u.id FROM auth.users u
  WHERE u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL AND NOT u.is_anonymous
    AND (u.banned_until IS NULL OR u.banned_until <= clock_timestamp())
    AND NOT EXISTS (SELECT FROM private.flexexa_machine_principals x WHERE x.auth_user_id = u.id)
), eligible_admins AS (
  SELECT DISTINCT h.id
  FROM human h JOIN public.platform_memberships pm ON pm.user_id = h.id AND pm.status = 'active'
  JOIN public.platform_membership_roles mr ON mr.platform_membership_id = pm.id
  JOIN public.roles r ON r.id = mr.role_id
  WHERE r.status = 'active' AND r.scope_type = 'platform' AND r.role_key IN ('platform_admin', 'superadmin')
)
SELECT jsonb_build_object(
  'role', current_user,
  'server_version', current_setting('server_version'),
  'policies', (
    SELECT jsonb_agg(jsonb_build_object('name', policyname, 'roles', roles, 'operation', cmd, 'permissive', permissive)
      ORDER BY policyname)
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_events'
  ),
  'table', (
    SELECT jsonb_build_object('rls_enabled', relrowsecurity, 'forced_rls', relforcerowsecurity)
    FROM pg_class WHERE oid = 'public.audit_events'::regclass
  ),
  'marked_active_tenants', (SELECT count(*) FROM candidate_tenants),
  'marked_tenant_active_human_memberships', (
    SELECT count(*) FROM public.memberships m JOIN candidate_tenants t ON t.id = m.tenant_id
    JOIN human h ON h.id = m.user_id
    WHERE m.status = 'active' AND m.valid_from <= now() AND (m.valid_until IS NULL OR m.valid_until > now())
  ),
  'marked_tenant_audit_events', (
    SELECT count(*) FROM public.audit_events a JOIN candidate_tenants t ON t.id = a.tenant_id WHERE a.scope_type = 'tenant'
  ),
  'marked_platform_audit_events', (
    SELECT count(*) FROM public.audit_events WHERE scope_type = 'platform' AND action = 'f06_audit_role_probe'
  ),
  'active_human_platform_admins', (SELECT count(*) FROM eligible_admins),
  'human_platform_admins_with_verified_totp', (
    SELECT count(*) FROM eligible_admins a WHERE EXISTS (
      SELECT FROM auth.mfa_factors f WHERE f.user_id = a.id AND f.factor_type::text = 'totp' AND f.status::text = 'verified'
    )
  ),
  'human_platform_admins_with_active_aal2_session', (
    SELECT count(*) FROM eligible_admins a WHERE EXISTS (
      SELECT FROM auth.sessions s WHERE s.user_id = a.id AND s.aal::text = 'aal2'
        AND (s.not_after IS NULL OR s.not_after > clock_timestamp())
    )
  ),
  'authenticated_can_read_audit', has_table_privilege('authenticated', 'public.audit_events', 'SELECT'),
  'anon_can_read_audit', has_any_column_privilege('anon', 'public.audit_events', 'SELECT')
) AS audit_preflight;
