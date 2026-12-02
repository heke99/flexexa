-- Rollback-only database role proof. The caller supplies an existing disposable
-- cohort through flexexa.audit_probe_fixture. This script reads Auth rows only.
DO $verify$
DECLARE
  fixture jsonb := nullif(current_setting('flexexa.audit_probe_fixture',true),'')::jsonb;
  policy_state text := current_setting('flexexa.audit_probe_policy_state',true);
  caller name := current_user;
  tenant_a uuid := (fixture->>'tenant_a')::uuid;
  tenant_b uuid := (fixture->>'tenant_b')::uuid;
  user_a uuid := (fixture->>'user_a')::uuid;
  user_b uuid := (fixture->>'user_b')::uuid;
  platform_user uuid := (fixture->>'platform_user')::uuid;
  platform_session uuid := (fixture->>'platform_session')::uuid;
  email_a_digest text := fixture->>'user_a_email_sha256';
  email_b_digest text := fixture->>'user_b_email_sha256';
  platform_email_digest text := fixture->>'platform_email_sha256';
  tenant_membership uuid;
  original_expiry timestamptz;
  platform_membership uuid;
  event_a uuid := gen_random_uuid();
  event_b uuid := gen_random_uuid();
  event_platform uuid := gen_random_uuid();
  fixture_events uuid[] := ARRAY[event_a,event_b,event_platform];
  correlation uuid := gen_random_uuid();
  marker text := 'discard audit RLS fixture ' || gen_random_uuid();
  observed uuid[];
  check_case record;
  item record;
  receipt uuid;
  affected integer;
  platform_role_count integer;
  expected_policies integer;
BEGIN
  CASE policy_state
    WHEN 'split' THEN expected_policies := 2;
    WHEN 'combined' THEN expected_policies := 1;
    ELSE RAISE EXCEPTION 'F-06 audit probe requires split or combined policy state';
  END CASE;
  IF fixture IS NULL OR jsonb_typeof(fixture)<>'object'
    OR num_nonnulls(tenant_a,tenant_b,user_a,user_b,platform_user,platform_session)<>6
    OR tenant_a=tenant_b OR user_a IN (user_b,platform_user) OR user_b=platform_user
    OR coalesce(email_a_digest,'') !~ '^[0-9a-f]{64}$' OR coalesce(email_b_digest,'') !~ '^[0-9a-f]{64}$'
    OR coalesce(platform_email_digest,'') !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION 'F-06 audit probe requires distinct disposable tenants and actors';
  END IF;
  IF row_security_active('public.audit_events'::regclass)
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='audit_events'
      AND cmd='SELECT' AND permissive='PERMISSIVE' AND roles=ARRAY['authenticated']::name[])<>expected_policies
  THEN
    RAISE EXCEPTION 'F-06 audit probe requires a fixture-admin connection and the expected policies';
  END IF;

  -- Host identities must already exist. No Auth users, sessions or factors are created.
  IF (SELECT count(*) FROM public.tenants WHERE id IN (tenant_a,tenant_b)
      AND slug LIKE 'f06-audit-probe-%' AND status='active')<>2
    OR (SELECT count(*) FROM auth.users u
      JOIN (VALUES(user_a,email_a_digest),(user_b,email_b_digest),(platform_user,platform_email_digest)) AS permitted(id,digest)
        ON u.id=permitted.id AND encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex')=permitted.digest
      WHERE u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL AND NOT u.is_anonymous
        AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()))<>3
    OR NOT EXISTS (SELECT FROM auth.sessions WHERE id=platform_session AND user_id=platform_user
      AND (not_after IS NULL OR not_after>clock_timestamp()))
    OR EXISTS (SELECT FROM private.flexexa_machine_principals WHERE auth_user_id IN (user_a,user_b,platform_user))
  THEN
    RAISE EXCEPTION 'F-06 disposable audit cohort or existing session is unavailable';
  END IF;
  SELECT id,valid_until INTO STRICT tenant_membership,original_expiry
    FROM public.memberships WHERE tenant_id=tenant_a AND user_id=user_a AND status='active'
    AND valid_from<now() AND (valid_until IS NULL OR valid_until>now());
  SELECT id INTO STRICT platform_membership FROM public.platform_memberships
    WHERE user_id=platform_user AND status='active';
  SELECT count(*) INTO platform_role_count
    FROM public.platform_membership_roles pmr JOIN public.roles r ON r.id=pmr.role_id
    WHERE pmr.platform_membership_id=platform_membership AND r.scope_type='platform'
      AND r.status='active' AND r.role_key IN ('platform_admin','superadmin');
  IF platform_role_count=0 THEN RAISE EXCEPTION 'F-06 disposable actor lacks an active platform test role'; END IF;

  BEGIN
    PERFORM set_config('lock_timeout','3s',true);
    FOR item IN SELECT * FROM (VALUES
      (event_a,tenant_a,user_a,'tenant'),
      (event_b,tenant_b,user_b,'tenant'),
      (event_platform,NULL,platform_user,'platform')
    ) AS fixtures(event_id,tenant_id,actor_id,scope)
    LOOP
      INSERT INTO public.idempotency_records(scope_type,tenant_id,actor_type,actor_id,operation_key,idempotency_key,
        request_hash,response_reference,response_json,status,correlation_id)
      VALUES(item.scope,item.tenant_id,'user',item.actor_id,'f06_audit_role_probe',item.event_id::text,
        encode(sha256(uuid_send(item.event_id)),'hex'),item.event_id,'{}','completed',correlation)
      RETURNING id INTO receipt;
      INSERT INTO public.audit_events(id,scope_type,tenant_id,actor_type,actor_id,action,resource_type,resource_id,
        correlation_id,idempotency_record_id,metadata_json)
      VALUES(item.event_id,item.scope,item.tenant_id,'user',item.actor_id,'f06_audit_role_probe','f06_audit_probe',item.event_id,
        correlation,receipt,'{}');
    END LOOP;

    SET LOCAL ROLE authenticated;
    IF current_user<>'authenticated' OR NOT row_security_active('public.audit_events'::regclass) THEN
      RAISE EXCEPTION 'F-06 authenticated audit role did not enforce RLS';
    END IF;
    PERFORM set_config('request.jwt.claim','',true),set_config('request.jwt.claim.sub','',true);
    FOR check_case IN SELECT * FROM (VALUES
      ('tenant A',user_a,NULL::uuid,'aal1',false,ARRAY[event_a]),
      ('tenant B',user_b,NULL,'aal2',false,ARRAY[event_b]),
      ('platform role with current session',platform_user,platform_session,'aal2',false,ARRAY[event_platform]),
      ('platform role at AAL1',platform_user,platform_session,'aal1',false,ARRAY[]::uuid[]),
      ('platform role missing session',platform_user,NULL,'aal2',false,ARRAY[]::uuid[]),
      ('anonymous platform claim',platform_user,platform_session,'aal2',true,ARRAY[]::uuid[]),
      ('wrong Auth session owner',user_a,platform_session,'aal2',false,ARRAY[event_a]),
      ('unknown actor',gen_random_uuid(),NULL,'aal2',false,ARRAY[]::uuid[])
    ) AS cases(label,actor,auth_session,aal,anonymous,visible)
    LOOP
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',check_case.actor,'session_id',check_case.auth_session,
        'role','authenticated','aal',check_case.aal,'is_anonymous',check_case.anonymous)::text,true);
      SELECT ARRAY(SELECT id FROM public.audit_events WHERE id=ANY(fixture_events) ORDER BY id) INTO observed;
      IF observed IS DISTINCT FROM check_case.visible THEN RAISE EXCEPTION 'F-06 wrong audit visibility for %',check_case.label; END IF;
    END LOOP;
    BEGIN
      UPDATE public.audit_events SET action='f06_unexpected' WHERE id=event_a;
      RAISE EXCEPTION 'F-06 authenticated role could write audit records';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE anon;
    BEGIN
      PERFORM id FROM public.audit_events WHERE id=event_a;
      RAISE EXCEPTION 'F-06 anon role could directly read audit records';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    EXECUTE format('SET LOCAL ROLE %I',caller);
    UPDATE public.memberships SET valid_until=now() WHERE id=tenant_membership AND tenant_id=tenant_a AND user_id=user_a;
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>1 THEN RAISE EXCEPTION 'F-06 could not expire the disposable tenant membership'; END IF;
    DELETE FROM public.platform_membership_roles pmr USING public.roles r
      WHERE pmr.platform_membership_id=platform_membership AND pmr.role_id=r.id
        AND r.scope_type='platform' AND r.status='active' AND r.role_key IN ('platform_admin','superadmin');
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>platform_role_count THEN RAISE EXCEPTION 'F-06 could not remove the disposable platform role'; END IF;

    SET LOCAL ROLE authenticated;
    FOR check_case IN SELECT * FROM (VALUES
      ('expired tenant membership',user_a,NULL::uuid,'aal1',ARRAY[]::uuid[]),
      ('unrelated tenant unchanged',user_b,NULL,'aal2',ARRAY[event_b]),
      ('revoked platform role',platform_user,platform_session,'aal2',ARRAY[]::uuid[])
    ) AS cases(label,actor,auth_session,aal,visible)
    LOOP
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',check_case.actor,'session_id',check_case.auth_session,
        'role','authenticated','aal',check_case.aal,'is_anonymous',false)::text,true);
      SELECT ARRAY(SELECT id FROM public.audit_events WHERE id=ANY(fixture_events) ORDER BY id) INTO observed;
      IF observed IS DISTINCT FROM check_case.visible THEN RAISE EXCEPTION 'F-06 wrong audit visibility after %',check_case.label; END IF;
    END LOOP;

    RAISE SQLSTATE 'FX006' USING MESSAGE=marker;
  EXCEPTION WHEN SQLSTATE 'FX006' THEN
    IF SQLERRM IS DISTINCT FROM marker THEN RAISE; END IF;
  END;

  IF current_user<>caller
    OR EXISTS (SELECT FROM public.audit_events WHERE id=ANY(fixture_events) OR correlation_id=correlation)
    OR EXISTS (SELECT FROM public.idempotency_records WHERE response_reference=ANY(fixture_events) OR correlation_id=correlation)
    OR NOT EXISTS (SELECT FROM public.memberships WHERE id=tenant_membership AND valid_until IS NOT DISTINCT FROM original_expiry)
    OR (SELECT count(*) FROM public.platform_membership_roles pmr JOIN public.roles r ON r.id=pmr.role_id
        WHERE pmr.platform_membership_id=platform_membership AND r.scope_type='platform'
          AND r.status='active' AND r.role_key IN ('platform_admin','superadmin'))<>platform_role_count
  THEN RAISE EXCEPTION 'F-06 audit fixture rollback did not fully restore state'; END IF;
  RAISE NOTICE 'F-06 audit % passed two tenants, platform session and role, revocation and fixture rollback without Auth writes',policy_state;
END
$verify$;
