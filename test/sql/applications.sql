-- Run through the database test harness with flexexa.test_secret set by the caller.
-- Everything, including auth bootstrap, is rolled back. No email worker runs here.
begin;
do $test$
declare b jsonb; r jsonb; c integer; q uuid:=gen_random_uuid(); job jsonb;
begin
 b=jsonb_build_object('first_name','Tekniskt','last_name','Test','annual_miles',1500,'car','Testbil','privacy_version','applications-2026-11-02-v1','network_hash','transaction-test');
 begin perform public.flexexa_applications('stats','wrong');raise exception 'wrong secret allowed';exception when insufficient_privilege then null;end;
 update flexexa_acquisition.settings set new_count=906 where singleton;
 perform public.flexexa_applications('submit',current_setting('flexexa.test_secret'),b||'{"email":"boundary1000@example.invalid"}');
 if not exists(select 1 from flexexa_acquisition.applications where email='boundary1000@example.invalid' and position=1000 and offer_group='first_1000') then raise exception 'boundary1000 failed';end if;
 perform public.flexexa_applications('submit',current_setting('flexexa.test_secret'),b||'{"email":"boundary1001@example.invalid"}');
 if not exists(select 1 from flexexa_acquisition.applications where email='boundary1001@example.invalid' and position=1001 and offer_group='following') then raise exception 'boundary1001 failed';end if;
 r=public.flexexa_applications('submit',current_setting('flexexa.test_secret'),b||'{"email":"BOUNDARY1001@example.invalid"}');
 if r->>'created'<>'false' then raise exception 'duplicate failed';end if;
 select new_count into c from flexexa_acquisition.settings where singleton;
 if c<>908 then raise exception 'duplicate increment';end if;
 job=public.flexexa_applications('claim_email',current_setting('flexexa.test_secret'));
 if job->>'claim_token' is null then raise exception 'no claim';end if;
 r=public.flexexa_applications('finish_email',current_setting('flexexa.test_secret'),job||'{"claim_token":"00000000-0000-0000-0000-000000000000","outcome":"sent","provider_id":"stale-test"}');
 if r->>'updated'<>'0' then raise exception 'stale worker accepted';end if;
 perform public.flexexa_applications('finish_email',current_setting('flexexa.test_secret'),job||'{"outcome":"retry","error":"TEST_TIMEOUT"}');
 if not exists(select 1 from flexexa_acquisition.email_jobs where id=(job->>'id')::uuid and state='pending' and next_attempt_at>now()) then raise exception 'retry failed';end if;
 update flexexa_acquisition.email_jobs set next_attempt_at=now(),first_attempt_at=now()-interval '25 hours' where id=(job->>'id')::uuid;
 perform public.flexexa_applications('claim_email',current_setting('flexexa.test_secret'));
 if not exists(select 1 from flexexa_acquisition.email_jobs where id=(job->>'id')::uuid and state='review') then raise exception 'expired idempotency retry';end if;
 insert into auth.users(id,email,email_confirmed_at) values(q,'hekmat.h@div3rsa.com',now());
 perform set_config('flexexa.test_owner',q::text,true);
 perform public.flexexa_applications_admin('owner_login',current_setting('flexexa.test_secret'),q);
 r=public.flexexa_applications_admin('admin_list',current_setting('flexexa.test_secret'),q,'{"page":0}');
 if jsonb_array_length(r->'applications')<2 then raise exception 'admin listing failed';end if;
 update public.platform_memberships set status='suspended' where user_id=q;
 begin perform public.flexexa_applications_admin('admin_list',current_setting('flexexa.test_secret'),q,'{"page":0}');raise exception 'suspended allowed';exception when insufficient_privilege then null;end;
end;$test$;
set local role anon;
do $test$ begin
 begin perform count(*) from flexexa_acquisition.applications;raise exception 'anon table access';exception when insufficient_privilege then null;end;
 begin perform public.flexexa_applications('stats',current_setting('flexexa.test_secret'));raise exception 'anon stats RPC allowed';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub','',true);
 begin perform public.flexexa_applications('admin_list',current_setting('flexexa.test_secret'),'{"page":0}');raise exception 'anon admin allowed';exception when insufficient_privilege then null;end;
end;$test$;
reset role;
set local role authenticated;
do $test$ begin
 begin perform public.flexexa_applications_admin('admin_list',current_setting('flexexa.test_secret'),current_setting('flexexa.test_owner')::uuid);raise exception 'authenticated admin RPC allowed';exception when insufficient_privilege then null;end;
end;$test$;
reset role;
set local role service_role;
do $test$ begin
 if (public.flexexa_applications('stats',current_setting('flexexa.test_secret'))->>'count')::integer<>1001 then raise exception 'service stats failed';end if;
 begin perform public.flexexa_applications_admin('admin_list',current_setting('flexexa.test_secret'),gen_random_uuid());raise exception 'non-admin actor allowed';exception when insufficient_privilege then null;end;
end;$test$;
reset role;
rollback;
select 'PASS: boundaries, duplicate, secret, owner, suspended, anon, retry, stale worker, idempotency expiry; rolled back' as result;

-- Verify fixed database hour windows, independent client budgets and retention.
begin;
insert into flexexa_acquisition.rate_limits(bucket, window_start, requests) values
 ('global', date_trunc('hour', now()) - interval '1 hour', 300),
 ('rate-limit-fixture-a', date_trunc('hour', now()) - interval '1 hour', 15),
 ('rate-limit-fixture-expired', date_trunc('hour', now()) - interval '3 days', 1);
set local role service_role;
do $limits$
declare
 capability text := current_setting('flexexa.test_secret');
 request jsonb := jsonb_build_object(
  'email','rate-limit-fixture@example.invalid','first_name','Tekniskt','last_name','Test',
  'annual_miles',1500,'car','Testbil','privacy_version','applications-2026-11-02-v1'
 );
 result jsonb;
begin
 for i in 1..15 loop
  result := public.flexexa_applications('submit', capability, request || '{"network_hash":"rate-limit-fixture-a"}');
  if result->>'ok' is distinct from 'true' then
   raise exception 'An exhausted earlier hour blocked attempt % in the current window', i;
  end if;
 end loop;
 result := public.flexexa_applications('submit', capability, request || '{"network_hash":"rate-limit-fixture-a"}');
 if result->>'limited' is distinct from 'true' then raise exception 'The client limit allowed attempt 16'; end if;
 result := public.flexexa_applications('submit', capability, request || '{"network_hash":"rate-limit-fixture-b"}');
 if result->>'ok' is distinct from 'true' then raise exception 'One client exhausted another client budget'; end if;
end;
$limits$;
reset role;

update flexexa_acquisition.rate_limits set requests=299
where bucket='global' and window_start=date_trunc('hour', now());
set local role service_role;
do $global$
declare
 capability text := current_setting('flexexa.test_secret');
 request jsonb := '{"email":"rate-limit-fixture@example.invalid","privacy_version":"applications-2026-11-02-v1"}';
 result jsonb;
begin
 result := public.flexexa_applications('submit', capability, request || '{"network_hash":"rate-limit-fixture-b"}');
 if result->>'ok' is distinct from 'true' then raise exception 'The global limit rejected attempt 300'; end if;
 result := public.flexexa_applications('submit', capability, request || '{"network_hash":"rate-limit-fixture-fresh"}');
 if result->>'limited' is distinct from 'true' then raise exception 'A fresh client exceeded the global limit'; end if;
 perform public.flexexa_applications('cleanup', capability);
end;
$global$;
reset role;
do $retention$
begin
 if exists(select 1 from flexexa_acquisition.rate_limits where bucket='rate-limit-fixture-expired') then
  raise exception 'Rate limit metadata remained after its retention period';
 end if;
 if (select count(*) from flexexa_acquisition.rate_limits
  where bucket='rate-limit-fixture-a' and window_start>=date_trunc('hour',now())-interval '1 hour') <> 2 then
  raise exception 'Cleanup removed active hourly budgets';
 end if;
end;
$retention$;
rollback;
select 'PASS: hourly client and global limits, previous window isolation and metadata retention; rolled back' as result;

begin;
set local role service_role;
do $simulator$
declare
 capability text := current_setting('flexexa.test_secret');
 fixture text := 'delivered+flexexa-acquisition-replay@resend.dev';
 request jsonb := '{"first_name":"Tekniskt","last_name":"Test","annual_miles":1500,"car":"Testbil","privacy_version":"applications-2026-11-02-v1","network_hash":"simulator-fixture"}';
 before_stats jsonb := public.flexexa_applications('stats',capability);
 result jsonb;
begin
 begin
  perform public.flexexa_applications('submit',capability,request||jsonb_build_object('email',fixture,'is_test',false));
  raise exception 'The simulator was accepted as a counted application';
 exception when invalid_parameter_value then null;
 end;
 begin
  perform public.flexexa_applications('submit',capability,request||'{"email":"ordinary@example.invalid","is_test":true}');
  raise exception 'An ordinary recipient was accepted as a delivery fixture';
 exception when invalid_parameter_value then null;
 end;
 begin
  perform public.flexexa_applications('submit',capability,request||'{"email":"bounced+flexexa-acquisition-replay@resend.dev","is_test":true}');
  raise exception 'A different simulator mode was accepted as a delivery fixture';
 exception when invalid_parameter_value then null;
 end;
 result := public.flexexa_applications('submit',capability,request||jsonb_build_object('email',fixture,'is_test',true));
 if result->>'created' is distinct from 'true' then raise exception 'A new labelled simulator was not created'; end if;
 result := public.flexexa_applications('submit',capability,request||jsonb_build_object('email',upper(fixture),'is_test',true));
 if result->>'created' is distinct from 'false' then raise exception 'A retry created another simulation'; end if;
 if public.flexexa_applications('stats',capability) is distinct from before_stats then
  raise exception 'A test submission changed the public count';
 end if;
end;
$simulator$;
reset role;
do $simulator$
begin
 if (select count(*) from flexexa_acquisition.applications a
  join flexexa_acquisition.email_jobs j on j.application_id=a.id
  where a.email='delivered+flexexa-acquisition-replay@resend.dev'
  and a.is_test and a.position is null and a.offer_group='test'
  and j.payload->'to'=jsonb_build_array(a.email) and j.payload->>'subject' like '[Tekniskt test]%') <> 1 then
  raise exception 'The scoped fixture did not receive exactly one labelled email job';
 end if;
end;
$simulator$;
rollback;
select 'PASS: labelled preview simulator, boxed recipient, deduplication and unchanged totals; rolled back' as result;

begin;
do $scope$
declare
 capability text := current_setting('flexexa.test_secret');
 fixture text := 'delivered+scope-selected@resend.dev';
 other text := 'delivered+scope-other@resend.dev';
 ordinary text := 'scope-ordinary@example.invalid';
 legacy text := 'delivered@resend.dev';
 request jsonb := '{"first_name":"Tekniskt","last_name":"Test","annual_miles":1500,"car":"Testbil","privacy_version":"applications-2026-11-02-v1","network_hash":"scope-fixture"}';
 claim jsonb;
begin
 if has_function_privilege('anon', 'public.flexexa_claim_application_test_email(text,text)', 'EXECUTE')
 or has_function_privilege('authenticated', 'public.flexexa_claim_application_test_email(text,text)', 'EXECUTE')
 or not has_function_privilege('service_role', 'public.flexexa_claim_application_test_email(text,text)', 'EXECUTE') then
  raise exception 'Unexpected scoped claim grants';
 end if;
 perform public.flexexa_applications('submit', capability, request||jsonb_build_object('email',ordinary));
 perform public.flexexa_applications('submit', capability, request||jsonb_build_object('email',fixture,'is_test',true));
 perform public.flexexa_applications('submit', capability, request||jsonb_build_object('email',other,'is_test',true));
 -- Old records may predate the simulator-domain restriction.
 with prior as (
  insert into flexexa_acquisition.applications(email,first_name,last_name,annual_miles,car,position,offer_group,privacy_version)
  values(legacy,'Gammal','Ansökan',1500,'Testbil',900,'first_1000','applications-2026-11-02-v1') returning id
 ) insert into flexexa_acquisition.email_jobs(application_id,payload)
 select id,jsonb_build_object('to',jsonb_build_array(legacy)) from prior;
 update flexexa_acquisition.email_jobs j set next_attempt_at=now()-interval '1 hour'
 from flexexa_acquisition.applications a where a.id=j.application_id and a.email=ordinary;
 update flexexa_acquisition.email_jobs j set first_attempt_at=now()-interval '1 day'
 from flexexa_acquisition.applications a where a.id=j.application_id and a.email=other;

 set local role service_role;
 begin
  perform public.flexexa_claim_application_test_email('wrong',fixture);
  raise exception 'Definer approved the wrong capability';
 exception when insufficient_privilege then null; end;
 begin
  perform public.flexexa_claim_application_test_email(capability,ordinary);
  raise exception 'Definer approved an ordinary recipient';
 exception when invalid_parameter_value then null; end;
 claim := public.flexexa_claim_application_test_email(capability,'delivered+scope-missing@resend.dev');
 if claim is distinct from 'null'::jsonb then raise exception 'Missing fixture reached another queue entry'; end if;
 claim := public.flexexa_claim_application_test_email(capability,legacy);
 if claim is distinct from 'null'::jsonb then raise exception 'Scoped claim selected a historical ordinary job'; end if;
 claim := public.flexexa_claim_application_test_email(capability,fixture);
 if claim->'payload'->'to' is distinct from jsonb_build_array(fixture) or claim->>'claim_token' is null then
  raise exception 'Scoped claim did not select the fixture';
 end if;
 if public.flexexa_claim_application_test_email(capability,fixture) is distinct from 'null'::jsonb then
  raise exception 'Second scoped claim acquired an active lease';
 end if;
 if public.flexexa_applications('finish_email',capability,claim||'{"outcome":"sent","provider_id":"fixture-scope"}') is distinct from '{"updated":1}'::jsonb then
  raise exception 'Scoped claim could not be finished by the existing queue';
 end if;
 reset role;

 if (select count(*) from flexexa_acquisition.email_jobs j join flexexa_acquisition.applications a on a.id=j.application_id
  where a.email in (other,ordinary,legacy) and j.state='pending' and j.attempts=0 and j.claim_token is null) <> 3 then
  raise exception 'A scoped claim changed another queue entry';
 end if;
 set local role service_role;
 claim := public.flexexa_applications('claim_email',capability);
 if claim->'payload'->'to' is distinct from jsonb_build_array(ordinary) then
  raise exception 'Global cron did not retain ordinary delivery semantics';
 end if;
 reset role;
end;
$scope$;
rollback;
select 'PASS: isolated simulator claim, retained global cron, and service-only grants; rolled back' as result;
