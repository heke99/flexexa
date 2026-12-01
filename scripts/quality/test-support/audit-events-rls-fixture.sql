-- PostgreSQL projections of the relations read by the deployed audit policies.
-- The hosted Flexexa and Supabase Auth functions below come from their catalog definitions. Trailing whitespace in the two auth helpers is trimmed.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE TABLE auth.users (id uuid PRIMARY KEY, email text NOT NULL, email_confirmed_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false, banned_until timestamptz);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users,
  not_after timestamptz, aal text NOT NULL DEFAULT 'aal1');
CREATE TABLE auth.mfa_factors (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users,
  factor_type text NOT NULL, status text NOT NULL);
CREATE TABLE private.flexexa_machine_principals (auth_user_id uuid PRIMARY KEY REFERENCES auth.users);
CREATE TABLE public.organizations (id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'active');
CREATE TABLE public.tenants (id uuid PRIMARY KEY, organization_id uuid NOT NULL REFERENCES public.organizations, slug text NOT NULL, status text NOT NULL DEFAULT 'active');
CREATE TABLE public.memberships (id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES public.tenants, user_id uuid NOT NULL REFERENCES auth.users,
  status text NOT NULL DEFAULT 'active', valid_from timestamptz NOT NULL DEFAULT '-infinity', valid_until timestamptz, UNIQUE (tenant_id, id));
CREATE TABLE public.platform_memberships (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, status text NOT NULL DEFAULT 'active');
CREATE TABLE public.roles (id uuid PRIMARY KEY, role_key text NOT NULL, scope_type text NOT NULL, status text NOT NULL DEFAULT 'active',
  tenant_id uuid REFERENCES public.tenants, UNIQUE (tenant_id, id));
CREATE TABLE public.platform_membership_roles (platform_membership_id uuid NOT NULL REFERENCES public.platform_memberships, role_id uuid NOT NULL REFERENCES public.roles);
CREATE TABLE public.permissions (id uuid PRIMARY KEY, permission_key text NOT NULL UNIQUE, scope_type text NOT NULL DEFAULT 'tenant',
  status text NOT NULL DEFAULT 'active', requires_mfa boolean NOT NULL DEFAULT false, requires_step_up boolean NOT NULL DEFAULT false);
CREATE TABLE public.permission_aliases (alias_key text PRIMARY KEY, canonical_permission_id uuid NOT NULL REFERENCES public.permissions);
CREATE TABLE public.membership_roles (tenant_id uuid NOT NULL, membership_id uuid NOT NULL, role_id uuid NOT NULL,
  valid_from timestamptz NOT NULL DEFAULT '-infinity', valid_until timestamptz,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES public.memberships (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES public.roles (tenant_id, id));
CREATE TABLE public.role_permissions (tenant_id uuid NOT NULL, role_id uuid NOT NULL, permission_id uuid NOT NULL REFERENCES public.permissions,
  effect text NOT NULL, condition_json jsonb NOT NULL DEFAULT '{}', valid_from timestamptz NOT NULL DEFAULT '-infinity', valid_until timestamptz,
  FOREIGN KEY (tenant_id, role_id) REFERENCES public.roles (tenant_id, id));
CREATE TABLE public.membership_permission_overrides (tenant_id uuid NOT NULL, membership_id uuid NOT NULL, permission_id uuid NOT NULL REFERENCES public.permissions,
  effect text NOT NULL, condition_json jsonb NOT NULL DEFAULT '{}', valid_from timestamptz NOT NULL DEFAULT '-infinity', valid_until timestamptz,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES public.memberships (tenant_id, id));
CREATE TABLE public.idempotency_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants, scope_type text NOT NULL, actor_type text, actor_id uuid, operation_key text,
  idempotency_key text, request_hash text, response_reference uuid, response_json jsonb, status text, correlation_id uuid,
  UNIQUE (tenant_id, id), UNIQUE (scope_type, id));
CREATE TABLE public.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants ON DELETE RESTRICT,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'service')),
  actor_id uuid NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  ip inet,
  user_agent text,
  correlation_id uuid NOT NULL,
  idempotency_record_id uuid NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata_json) = 'object'),
  scope_type text NOT NULL DEFAULT 'tenant',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_record_id),
  UNIQUE (scope_type, idempotency_record_id),
  FOREIGN KEY (tenant_id, idempotency_record_id) REFERENCES public.idempotency_records (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT audit_receipt_scope FOREIGN KEY (scope_type, idempotency_record_id) REFERENCES public.idempotency_records (scope_type, id) ON DELETE RESTRICT,
  CONSTRAINT audit_scope CHECK ((scope_type = 'tenant' AND tenant_id IS NOT NULL) OR (scope_type = 'platform' AND tenant_id IS NULL AND actor_type = 'user'))
);

CREATE OR REPLACE FUNCTION auth.jwt()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  select
    coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
$function$;

CREATE OR REPLACE FUNCTION auth.uid()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$function$;

CREATE OR REPLACE FUNCTION private.flexexa_canonical_permission(p_key text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select coalesce((select p.permission_key from public.permission_aliases a join public.permissions p on p.id=a.canonical_permission_id where a.alias_key=lower(p_key)),lower(p_key))
$function$;

CREATE OR REPLACE FUNCTION private.flexexa_current_membership_id_at(p_tenant_id uuid, p_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.id from public.memberships m
  join public.tenants t on t.id=m.tenant_id and t.status='active'
  join public.organizations o on o.id=t.organization_id and o.status='active'
  where m.tenant_id=p_tenant_id and m.user_id=auth.uid() and m.status='active'
   and m.valid_from<=p_at and (m.valid_until is null or m.valid_until>p_at)
   and coalesce(auth.jwt()->>'is_anonymous','false')='false'
   and not exists(select 1 from private.flexexa_machine_principals x where x.auth_user_id=auth.uid())
$function$;

CREATE OR REPLACE FUNCTION private.flexexa_current_policy_admin()
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce(auth.jwt()->>'role','')='authenticated' and coalesce(auth.jwt()->>'aal','')='aal2'
 and coalesce(auth.jwt()->>'is_anonymous','false')='false'
 and not exists(select 1 from private.flexexa_machine_principals where auth_user_id=auth.uid())
 and exists(select 1 from auth.users u join auth.sessions s on s.user_id=u.id
  join public.platform_memberships pm on pm.user_id=u.id
  join public.platform_membership_roles pmr on pmr.platform_membership_id=pm.id
  join public.roles r on r.id=pmr.role_id
  where u.id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
   and u.deleted_at is null and u.is_anonymous=false and (u.banned_until is null or u.banned_until<=clock_timestamp())
   and (s.not_after is null or s.not_after>clock_timestamp()) and pm.status='active'
   and r.scope_type='platform' and r.status='active' and r.role_key in ('platform_admin','superadmin'))
$function$;

CREATE OR REPLACE FUNCTION private.flexexa_deny_audit_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$ begin
 raise exception using errcode='23514',message='AUDIT_IMMUTABLE';
end $function$;

CREATE OR REPLACE FUNCTION private.flexexa_has_permission_at(p_tenant_id uuid, p_permission_key text, p_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with member as(select private.flexexa_current_membership_id_at(p_tenant_id,p_at) id),
 target as(select p.* from public.permissions p where p.permission_key=private.flexexa_canonical_permission(p_permission_key) and p.status='active' and p.scope_type='tenant'),
 grants as(
  select rp.effect,rp.condition_json from member m
  join public.membership_roles mr on mr.tenant_id=p_tenant_id and mr.membership_id=m.id
  join public.roles r on r.id=mr.role_id and r.tenant_id=p_tenant_id and r.status='active' and r.scope_type='tenant'
  join public.role_permissions rp on rp.role_id=r.id and rp.tenant_id=p_tenant_id
  join public.permissions p on p.id=rp.permission_id and p.status<>'retired'
  join target t on t.permission_key=private.flexexa_canonical_permission(p.permission_key)
  where mr.valid_from<=p_at and (mr.valid_until is null or mr.valid_until>p_at) and rp.valid_from<=p_at and (rp.valid_until is null or rp.valid_until>p_at)
  union all
  select x.effect,x.condition_json from member m
  join public.membership_permission_overrides x on x.tenant_id=p_tenant_id and x.membership_id=m.id
  join public.permissions p on p.id=x.permission_id and p.status<>'retired'
  join target t on t.permission_key=private.flexexa_canonical_permission(p.permission_key)
  where x.valid_from<=p_at and (x.valid_until is null or x.valid_until>p_at)
 )
 select exists(select 1 from member m cross join target t where m.id is not null
  and (not t.requires_mfa or coalesce(auth.jwt()->>'aal','')='aal2')
  and not t.requires_step_up
  and not exists(select 1 from grants where effect='deny')
  and exists(select 1 from grants where effect='allow' and condition_json='{}'::jsonb))
$function$;

CREATE OR REPLACE FUNCTION private.flexexa_has_permission(p_tenant_id uuid, p_permission_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select private.flexexa_has_permission_at(p_tenant_id,p_permission_key,now())
$function$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.flexexa_has_permission(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.flexexa_canonical_permission(text), private.flexexa_current_policy_admin() TO authenticated;
CREATE TRIGGER audit_events_append_only BEFORE DELETE OR UPDATE ON public.audit_events
  FOR EACH ROW EXECUTE FUNCTION private.flexexa_deny_audit_mutation();
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.audit_events TO authenticated;
GRANT ALL ON public.audit_events TO postgres, service_role;
CREATE POLICY audit_events_authorized_read ON public.audit_events FOR SELECT TO authenticated
  USING (scope_type = 'tenant' AND private.flexexa_has_permission(tenant_id, 'audit.read'));
CREATE POLICY platform_audit_read ON public.audit_events FOR SELECT TO authenticated
  USING (scope_type = 'platform' AND private.flexexa_current_policy_admin());
