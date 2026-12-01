# Phase 0: reviewed development readback reconciliation

Date: 2026-09-17. Scope: the AWS first-foundation blocker, not whole Phase 0.

## Observed evidence

Main run `35195030570` at `d5201452a15ebc203a004e845a25075edae47276`
created all 52 reviewed resources with zero updates/deletions. The subsequent
normal plan returned detailed exit code 0, but the strict JSON gate rejected drift.
Read-only diagnostic run `35203776306` observed exactly four projected changes:
`aws_route_table.public.route` and `versioning` on the three storage buckets.

Independent AWS API readback confirmed the active default route to the reviewed
internet gateway and VPC. All three buckets returned versioning Enabled, all four
public-access blocks true, AES256 encryption and BucketOwnerEnforced ownership.
The saved state (serial 1) still had an empty parent route projection and disabled
parent versioning projections. The separately managed route/versioning resources
already contained the applied desired values. No AWS resource or state was
changed by this investigation. No raw state, credentials or full plan JSON is
committed or included in diagnostic output.

## Correction and preserved boundaries

The existing 52-resource manifest and all original rejection tests remain.
A nonempty drift list is accepted only for these four first-read projections,
with exact prior shapes and desired values, no other changed fields, complete
plan/change parity, and independently managed no-op owners. Gateway, VPC,
route-table and bucket identity/region/account relationships are checked.
Unrelated creations, updates, deletes, imports, moves, unknown values, additional
routes, suspended versioning and arbitrary drift are rejected.

The manual protected-main workflow persists a separately saved normal plan only
after detailed exit code 0 and `--require-noop`, then rechecks current protected
main before applying that exact saved plan. This is bounded to one reconciliation,
not an unreviewed refresh or automatic retry loop. The final post-apply gate uses
`--require-converged`, which rejects even these four projections if not persisted.
The read-only PR role cannot perform reconciliation or write state. No IAM,
trust-policy, SQL, schema, RLS, runtime service or production change is included.

Local Node 22.16.0 verification: 57 new projection/CLI/shell regression tests passed.
Pinned full CI, real AWS planning and actual authorized main apply remain required
for their respective acceptance claims. Exact CI/merge evidence is recorded in
PR #48 and its separate main projection; this file does not pre-certify them.

## Ny avläsning av utvecklingsmiljön 26 november 2026

Den tidigare avläsningen från 10 september beskrev tiden före den dokumenterade körningen som skapade 52 resurser. Vid laddreleasen 5 november var alla 52 resurser oförändrade i den sparade planen. AWS avläsning 26 november bekräftade följande i kontot `938095765653` i `eu-north-1`. [Historisk laddrelease](charging-staging-release-20261105.md#infrastructure-controls)

| Kontroll | AWS-svar |
| --- | --- |
| EC2-nät | `flexexa-dev-vpc` är tillgänglig med CIDR `10.40.0.0/16`. Två publika och två privata subnät ligger över två zoner. Automatisk publik IPv4 är av för alla fyra. De två privata routningstabellerna har en aktiv NAT-väg och den tillgängliga S3-gatewayen. |
| ECS | `flexexa-dev` är `ACTIVE` med Container Insights på. `flexexa-dev-charging-api`, `flexexa-energy-sandbox-api` och `flexexa-energy-sandbox-worker` har vardera en körande uppgift av en önskad. |
| ECR och CloudWatch Logs | Alla sju förväntade repo är immutabla med pushskanning och AES256. Motsvarande sju logggrupper har 30 dagars lagring. |
| S3 | `raw`, `audit` och `settlement` har versionering, AES256, ägarstyrd åtkomst och alla fyra spärrar för publik åtkomst. `HeadObject` på `flexexa/dev/foundation.tfstate` i den konfigurerade bucketen gav AES256 och ändringstid `2026-11-05T19:54:47Z`. |
| IAM | Registrerad OIDC-utfärdare är `token.actions.githubusercontent.com`. En lokal läsidentitet för en ny OpenTofu-plan behöver fortfarande ordnas. |

Kontrollen använde `DescribeVpcs`, `DescribeSubnets`, `DescribeRouteTables`, `DescribeVpcEndpoints`, `DescribeClusters`, `DescribeServices`, `DescribeRepositories`, `DescribeLogGroups`, S3:s konfigurations- och metadataanrop samt `ListOpenIDConnectProviders`. En färsk lokal OpenTofu-plan mot värdtillståndet och acceptans av övriga värdtjänster återstår.

## Skill routing / impact

Activated: flexexa-aws-opentofu, flexexa-impact-analysis,
flexexa-security-review, flexexa-affected-verification. HIGH risk: workflows and
IaC gates; preserve full application and seven-job DB/runtime CI. Plan inventory,
codebase index and affected verification run in the existing quality workflow.
Database/provider/UI implementation is intentionally unchanged.

References: OpenTofu JSON Output Format (resource_drift vs resource_changes),
OpenTofu saved-plan apply, HashiCorp AWS provider aws_route_table and
aws_s3_bucket_versioning documentation. Provider and OpenTofu locks are unchanged.
