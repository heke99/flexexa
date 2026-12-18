-- F-06 review candidate. Use a transaction with SET LOCAL flexexa.audit_policy_action.
DO $consolidation$
DECLARE
  operation text := current_setting('flexexa.audit_policy_action', true);
  original_search_path text := current_setting('search_path');
  original_lock_timeout text := current_setting('lock_timeout');
  tenant_filter constant text := $filter$((scope_type = 'tenant'::text) AND private.flexexa_has_permission(tenant_id, 'audit.read'::text))$filter$;
  platform_filter constant text := $filter$((scope_type = 'platform'::text) AND private.flexexa_current_policy_admin())$filter$;
  merged_filter constant text := format('(%s OR %s)', tenant_filter, platform_filter);
  optimized_tenant_filter constant text := $filter$((scope_type = 'tenant'::text) AND (tenant_id IN ( SELECT private.flexexa_audit_readable_tenants() AS flexexa_audit_readable_tenants)))$filter$;
  optimized_filter constant text := format('(%s OR %s)', optimized_tenant_filter, platform_filter);
  lookup_body constant text := $readable$
    SELECT membership.tenant_id
    FROM (
      SELECT DISTINCT m.tenant_id
      FROM public.memberships AS m
      WHERE m.user_id = auth.uid()
    ) AS membership
    WHERE private.flexexa_has_permission(membership.tenant_id, 'audit.read')
  $readable$;
  actual jsonb;
  expected jsonb;
  permission_helper_acl text;
BEGIN
  IF operation IS NULL OR operation NOT IN ('apply', 'revert', 'optimize-tenant', 'revert-tenant-optimization') THEN
    RAISE EXCEPTION 'Unknown Flexexa audit-read policy action';
  END IF;
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('search_path', 'pg_catalog', true);
  LOCK TABLE public.audit_events IN ACCESS EXCLUSIVE MODE;

  -- The hosted schema and the local rehearsal have different service-role grants.
  -- Require one complete, known table/helper ACL pair before changing policies.
  SELECT CASE
    WHEN relacl @> '{postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres,authenticated=r/postgres}'::aclitem[]
      THEN '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
    WHEN relacl @> '{postgres=arwdDxtm/postgres,service_role=Dxtm/postgres,authenticated=r/postgres}'::aclitem[]
      THEN '{postgres=X/postgres,authenticated=X/postgres}'
  END INTO permission_helper_acl
  FROM pg_class
  WHERE oid = 'public.audit_events'::regclass AND relkind = 'r' AND relrowsecurity AND NOT relforcerowsecurity
    AND pg_get_userbyid(relowner) = 'postgres'
    AND cardinality(relacl) = 3;
  IF permission_helper_acl IS NULL OR EXISTS (
    SELECT FROM pg_attribute
    WHERE attrelid = 'public.audit_events'::regclass AND attnum > 0 AND NOT attisdropped AND attacl IS NOT NULL
  ) OR NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conrelid = 'public.audit_events'::regclass AND conname = 'audit_scope' AND convalidated
      AND pg_get_constraintdef(oid) = $scope$CHECK ((((scope_type = 'tenant'::text) AND (tenant_id IS NOT NULL)) OR ((scope_type = 'platform'::text) AND (tenant_id IS NULL) AND (actor_type = 'user'::text))))$scope$
  ) OR (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated') AND NOT (rolsuper OR rolbypassrls)) <> 2
     OR has_any_column_privilege('anon', 'public.audit_events', 'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_table_privilege('anon', 'public.audit_events', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
     OR has_any_column_privilege('authenticated', 'public.audit_events', 'INSERT,UPDATE,REFERENCES')
     OR has_table_privilege('authenticated', 'public.audit_events', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls)
  THEN
    RAISE EXCEPTION 'Unexpected Flexexa audit-read RLS or ACL';
  END IF;

  IF EXISTS (
    SELECT FROM (VALUES
      ('private.flexexa_has_permission(uuid,text)', '079cf67bfbdaf55aee8d9dd9252f2849', 's', true, permission_helper_acl),
      ('private.flexexa_has_permission_at(uuid,text,timestamp with time zone)', '23f2501a94e6add42d541ea03084e11f', 's', true, '{postgres=X/postgres}'),
      ('private.flexexa_current_membership_id_at(uuid,timestamp with time zone)', '384a16d42ac52f40926e28483477961f', 's', true, '{postgres=X/postgres}'),
      ('private.flexexa_canonical_permission(text)', 'da562423c6600170ebf4a2fa27d7ea0b', 's', false, '{postgres=X/postgres,authenticated=X/postgres}'),
      ('private.flexexa_current_policy_admin()', '334b6339b04fe1fd1f7ed6ce7ceb36bd', 'v', true, '{postgres=X/postgres,authenticated=X/postgres}'),
      ('private.flexexa_deny_audit_mutation()', 'df6821f82f61c60526a7e448e603a4d3', 'v', false, '{postgres=X/postgres}')
    ) AS known(signature, body_hash, volatility, is_definer, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(known.signature)
    WHERE p.oid IS NULL OR md5(p.prosrc) <> known.body_hash OR p.provolatile::text <> known.volatility
      OR p.prosecdef <> known.is_definer OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.proacl::text IS DISTINCT FROM known.acl
  ) OR NOT EXISTS (
    SELECT FROM pg_trigger
    WHERE tgrelid = 'public.audit_events'::regclass AND tgname = 'audit_events_append_only'
      AND tgfoid = to_regprocedure('private.flexexa_deny_audit_mutation()') AND tgenabled = 'O'
      AND tgtype = 27 AND tgnargs = 0 AND tgattr = ''::int2vector AND tgqual IS NULL
  ) THEN
    RAISE EXCEPTION 'Unexpected Flexexa audit-read helper or append-only trigger';
  END IF;

  expected := jsonb_build_object('audit_events_authorized_read', jsonb_build_array(
    'PERMISSIVE', ARRAY['authenticated'], 'SELECT',
    CASE operation
      WHEN 'apply' THEN tenant_filter
      WHEN 'revert-tenant-optimization' THEN optimized_filter
      ELSE merged_filter
    END, NULL::text
  ));
  IF operation = 'apply' THEN
    expected := expected || jsonb_build_object('platform_audit_read',
      jsonb_build_array('PERMISSIVE', ARRAY['authenticated'], 'SELECT', platform_filter, NULL::text));
  END IF;
  SELECT jsonb_object_agg(policyname, jsonb_build_array(permissive, roles, cmd, qual, with_check))
  INTO actual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_events';
  IF actual IS DISTINCT FROM expected OR EXISTS (
    SELECT FROM pg_policy WHERE polrelid = 'public.audit_events'::regclass AND obj_description(oid, 'pg_policy') IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Unexpected Flexexa audit-read policy definitions';
  END IF;

  IF operation = 'optimize-tenant' THEN
    IF to_regprocedure('private.flexexa_audit_readable_tenants()') IS NOT NULL THEN
      RAISE EXCEPTION 'Flexexa audit tenant lookup already exists';
    END IF;
    EXECUTE format(
      'CREATE FUNCTION private.flexexa_audit_readable_tenants() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '''' AS %L',
      lookup_body);
    ALTER FUNCTION private.flexexa_audit_readable_tenants() OWNER TO postgres;
    REVOKE ALL ON FUNCTION private.flexexa_audit_readable_tenants() FROM PUBLIC, anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION private.flexexa_audit_readable_tenants() TO authenticated;
  END IF;

  IF operation IN ('optimize-tenant', 'revert-tenant-optimization') AND NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid = to_regprocedure('private.flexexa_audit_readable_tenants()')
      AND p.prosrc = lookup_body AND p.provolatile = 's' AND p.prosecdef
      AND p.proretset AND p.prorettype = 'uuid'::regtype
      AND p.proconfig = ARRAY['search_path=""'] AND pg_get_userbyid(p.proowner) = 'postgres'
      AND p.proacl @> '{postgres=X/postgres,authenticated=X/postgres}'::aclitem[] AND cardinality(p.proacl) = 2
  ) THEN
    RAISE EXCEPTION 'Unexpected Flexexa audit tenant lookup';
  END IF;

  CASE operation
    WHEN 'apply' THEN
      EXECUTE format('ALTER POLICY audit_events_authorized_read ON public.audit_events USING (%s)', merged_filter);
      DROP POLICY platform_audit_read ON public.audit_events;
    WHEN 'revert' THEN
      EXECUTE format('ALTER POLICY audit_events_authorized_read ON public.audit_events USING (%s)', tenant_filter);
      EXECUTE format('CREATE POLICY platform_audit_read ON public.audit_events FOR SELECT TO authenticated USING (%s)', platform_filter);
    WHEN 'optimize-tenant' THEN
      EXECUTE format('ALTER POLICY audit_events_authorized_read ON public.audit_events USING (%s)', optimized_filter);
    WHEN 'revert-tenant-optimization' THEN
      EXECUTE format('ALTER POLICY audit_events_authorized_read ON public.audit_events USING (%s)', merged_filter);
      DROP FUNCTION private.flexexa_audit_readable_tenants();
  END CASE;
  PERFORM set_config('search_path', original_search_path, true);
  PERFORM set_config('lock_timeout', original_lock_timeout, true);
END
$consolidation$;
