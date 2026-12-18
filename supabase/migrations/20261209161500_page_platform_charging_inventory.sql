create function public.flexexa_platform_charging_inventory_for_actor(
 p_secret text, p_actor uuid, p_session uuid, p_correlation uuid, p_after uuid, p_page boolean
) returns jsonb
language plpgsql security definer set search_path = ''
as $inventory$
declare
 expected_secret text;
 companies jsonb;
 response jsonb;
 more boolean;
 next_id uuid;
 receipt uuid;
 resource uuid := gen_random_uuid();
begin
 select secret_hash into expected_secret from flexexa_acquisition.settings where singleton;
 if p_actor is null or p_session is null or p_correlation is null or expected_secret is null
   or encode(sha256(convert_to(coalesce(p_secret,''), 'UTF8')), 'hex') <> expected_secret
 then raise exception 'ACCESS_DENIED' using errcode = '42501'; end if;
 if p_page is null or (not p_page and p_after is not null)
 then raise exception 'INVALID_INPUT' using errcode = '22023'; end if;

 -- Hold the same user, session and role rows that revocation would change.
 perform 1 from auth.users u
  join auth.sessions s on s.user_id = u.id and s.id = p_session
  join public.platform_memberships pm on pm.user_id = u.id
  join public.platform_membership_roles pmr on pmr.platform_membership_id = pm.id
  join public.roles r on r.id = pmr.role_id
  where u.id = p_actor and u.deleted_at is null and not u.is_anonymous
   and (u.banned_until is null or u.banned_until <= clock_timestamp())
   and s.aal = 'aal2' and (s.not_after is null or s.not_after > clock_timestamp())
   and pm.status = 'active' and r.status = 'active' and r.scope_type = 'platform'
   and r.role_key in ('platform_admin','superadmin')
   and not exists (select 1 from private.flexexa_machine_principals where auth_user_id = p_actor)
  for share of u, s, pm, pmr, r;
 if not found then raise exception 'ACCESS_DENIED' using errcode = '42501'; end if;

 with selected as materialized (
  select id, name from public.tenants
  where status = 'active' and (p_after is null or id > p_after)
  order by id limit 1001
 ), output as (
  select t.id, t.name, (select count(*) from public.assets a
   where a.tenant_id = t.id and a.asset_type in ('ev','evse')) as asset_count
  from (select id, name from selected order by id limit 1000) t
 )
 select coalesce(jsonb_agg(jsonb_build_object('tenant_id', id, 'label', name, 'asset_count', asset_count)
   order by id), '[]'::jsonb), (select count(*) = 1001 from selected),
  (select id from output order by id desc limit 1)
 into companies, more, next_id
 from output;
 response := jsonb_build_object('generated_at', to_char(clock_timestamp() at time zone 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'mode', 'live', 'companies', companies, 'has_more', more);
 if p_page then
  response := response || jsonb_build_object('next_cursor', case when more then next_id end);
 end if;

 insert into public.idempotency_records(scope_type,tenant_id,actor_type,actor_id,operation_key,idempotency_key,
  request_hash,response_reference,response_json,status,correlation_id)
 values('platform',null,'user',p_actor,'platform_charging_inventory',resource::text,
  encode(sha256(convert_to(case when p_page then jsonb_build_object('after',p_after)::text else '{}' end, 'UTF8')), 'hex'),
  resource,response,'completed',p_correlation)
 returning id into receipt;
 insert into public.audit_events(scope_type,tenant_id,actor_type,actor_id,action,resource_type,resource_id,
  correlation_id,idempotency_record_id,metadata_json)
 values('platform',null,'user',p_actor,'platform_charging_inventory','charging_inventory',resource,
  p_correlation,receipt,jsonb_build_object('company_count',jsonb_array_length(companies)));
 return response;
end;
$inventory$;

revoke all on function public.flexexa_platform_charging_inventory_for_actor(text,uuid,uuid,uuid,uuid,boolean)
 from public,anon,authenticated;
grant execute on function public.flexexa_platform_charging_inventory_for_actor(text,uuid,uuid,uuid,uuid,boolean) to service_role;

-- Keep the existing RPC signature, response and caller grants during rollout.
create or replace function public.flexexa_platform_charging_inventory_for_actor(
 p_secret text, p_actor uuid, p_session uuid, p_correlation uuid
) returns jsonb
language sql security definer set search_path = ''
as $inventory$
 select public.flexexa_platform_charging_inventory_for_actor(p_secret,p_actor,p_session,p_correlation,null::uuid,false);
$inventory$;
