-- Read-only F-35 verification. Supply one approved Resend simulator label in
-- flexexa.application_email_probe. After cleanup supply the recorded test application
-- UUID in flexexa.application_email_probe_id to check its scoped event/job counts.
WITH settings AS (
  SELECT lower(btrim(current_setting('flexexa.application_email_probe', true))) AS email,
    nullif(current_setting('flexexa.application_email_probe_id', true), '') AS confirmed_id
), input AS (
  SELECT email, coalesce(email ~ '^delivered[+]flexexa-f35-[a-z0-9][a-z0-9._-]{0,40}@resend[.]dev$', false) AS valid,
    CASE WHEN confirmed_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN confirmed_id::uuid END AS prior_id
  FROM settings
), application AS (
  SELECT a.id, a.is_test, a.position, a.offer_group
  FROM flexexa_acquisition.applications a JOIN input i ON i.valid AND i.email = a.email
), authorized_test AS (
  SELECT id FROM application WHERE is_test AND position IS NULL AND offer_group = 'test'
), scoped_refs AS (
  SELECT id FROM authorized_test
  UNION
  SELECT prior_id FROM input
  WHERE valid AND prior_id IS NOT NULL
    AND NOT EXISTS (SELECT FROM application)
    AND NOT EXISTS (SELECT FROM flexexa_acquisition.applications a WHERE a.id = prior_id)
), jobs AS (
  SELECT j.application_id, j.state, j.provider_id, j.payload->'to' = jsonb_build_array(i.email) AS exact_recipient
  FROM flexexa_acquisition.email_jobs j CROSS JOIN input i
  WHERE j.application_id IN (SELECT id FROM authorized_test)
), test_rpc AS (
  SELECT to_regprocedure('public.flexexa_claim_application_test_email(text,text)') AS oid
)
SELECT jsonb_build_object(
  'valid_probe_label', (SELECT valid FROM input),
  'scoped_rpc_ready', (SELECT coalesce(
    p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'), false)
    FROM test_rpc r LEFT JOIN pg_proc p ON p.oid = r.oid),
  'application_count', (SELECT count(*) FROM application),
  'test_application_count', (SELECT count(*) FROM authorized_test),
  'test_application_id', (SELECT id FROM authorized_test),
  'job_count', (SELECT count(*) FROM flexexa_acquisition.email_jobs WHERE application_id IN (SELECT id FROM scoped_refs)),
  'exact_recipient_job_count', (SELECT count(*) FROM jobs WHERE exact_recipient),
  'sent_exact_recipient_count', (SELECT count(*) FROM jobs WHERE exact_recipient AND state = 'sent'
     AND provider_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  'provider_receipt', (SELECT provider_id FROM jobs WHERE exact_recipient AND state = 'sent'
     AND provider_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  'remaining_creation_events', (SELECT count(*) FROM flexexa_acquisition.events
     WHERE action = 'application.created' AND object_id IN (SELECT id FROM scoped_refs))
) AS application_email_preflight;
