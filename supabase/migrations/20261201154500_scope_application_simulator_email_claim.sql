-- Preview may lease only the exact simulator job through a separate RPC.
create function public.flexexa_claim_application_test_email(p_secret text, p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  expected_secret_hash text;
  job flexexa_acquisition.email_jobs%rowtype;
begin
  select secret_hash into expected_secret_hash from flexexa_acquisition.settings where singleton;
  if expected_secret_hash is null or encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') <> expected_secret_hash then
    raise exception 'ACCESS_DENIED' using errcode = '42501';
  end if;
  if p_email is null or p_email !~ '^delivered([+][a-z0-9][a-z0-9._-]{0,53})?@resend[.]dev$' then
    raise exception 'INVALID_TEST' using errcode = '22023';
  end if;

  update flexexa_acquisition.email_jobs j set state = 'review', last_error = 'RECONCILIATION_REQUIRED'
  from flexexa_acquisition.applications a
  where j.application_id = a.id and a.is_test and a.email = p_email
    and j.state in ('pending', 'processing')
    and (j.first_attempt_at < now() - interval '23 hours' or (j.attempts >= 6 and j.lease_until < now()));

  select j.* into job
  from flexexa_acquisition.email_jobs j
  join flexexa_acquisition.applications a on a.id = j.application_id
  where a.is_test and a.email = p_email and j.payload->'to' = jsonb_build_array(p_email)
    and j.attempts < 6
    and ((j.state = 'pending' and j.next_attempt_at <= now()) or (j.state = 'processing' and j.lease_until < now()))
  for update of j skip locked;
  if not found then return 'null'::jsonb; end if;

  update flexexa_acquisition.email_jobs set state = 'processing', attempts = attempts + 1,
    first_attempt_at = coalesce(first_attempt_at, now()), lease_until = now() + interval '2 minutes',
    claim_token = gen_random_uuid(), updated_at = now()
  where id = job.id returning * into job;
  return jsonb_build_object('id', job.id, 'claim_token', job.claim_token, 'payload', job.payload);
end;
$$;

revoke all on function public.flexexa_claim_application_test_email(text, text) from public, anon, authenticated;
grant execute on function public.flexexa_claim_application_test_email(text, text) to service_role;
