# F-06 · Läsning av plattformens auditlogg

Skrivskyddad läsning av PostgreSQL-katalogen i `flexexa-dev` den 26 november 2026 bekräftade PostgreSQL 17.6 och två tillåtande SELECT-policyer för `authenticated` på `public.audit_events`. Källan för `audit_events_authorized_read` är den driftsatta journalposten `20260909135947 phase0_core_mutations`. Källan för `platform_audit_read` är `20260910142645 phase0_policy_registry`. Katalogen gav de aktuella uttrycken och migrationsjournalen gav deras ursprungliga källposter. [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)

| Räckvidd | Villkor i driftsatt katalog |
| --- | --- |
| Tenant | `scope_type = 'tenant'` och `private.flexexa_has_permission(tenant_id, 'audit.read')`. Hjälpfunktionen kontrollerar aktiv organisation och tenant, aktivt medlemskap, giltiga roller och direkta undantag. Den bevarar explicita nekanden och exkluderar anonyma användare och maskinidentiteter. |
| Plattform | `scope_type = 'platform'` och `private.flexexa_current_policy_admin()`. Hjälpfunktionen kräver mänsklig AAL2-aktör, aktivt medlemskap med rollen `platform_admin` eller `superadmin`, en aktuell Auth-session som tillhör aktören och ett giltigt användarkonto. |

Kandidaten kombinerar de två oförändrade villkoren med OR i `audit_events_authorized_read`. Den behåller den volatila plattformskontrollen i sitt ursprungliga uttryck och ändrar bara SELECT-policyerna. Den kontrollerar katalogens RLS-status, policyer, tabell- och kolumnprivilegier, `audit_scope`, de privata hjälpfunktionernas källversioner och körgrants samt den befintliga append-only-triggern före tillämpning. `anon` saknar läsbehörighet. `authenticated` kan läsa via RLS. `service_role` behåller sina tabellgrants och befintlig RLS-bypass. Append-only-triggern hindrar UPDATE och DELETE även för service-rollen. [SQL-kandidat](../../supabase/rehearsals/consolidate-audit-read.sql) · [PostgreSQL CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)

## Lokal verifiering

Kör `FLEXEXA_CHARGING_CHECKOUT=/sökväg/till/charging-subscription node --test scripts/quality/audit-events-rls-native.test.mjs` med laddrepoets testberoenden installerade. Provet startar en isolerad PostgreSQL-process på loopback och kör separata, kombinerade och återställda policyer. Det använder syntetiska identiteter för två företag, plattformsadministration, dubbla mandat, maskinidentitet, anonym och obehörig aktör. Samma JWT används medan tenantmedlemskap, roll, explicit nekande, plattformsroll, medlemskap och Auth-session förändras. Provet kontrollerar även nekade skrivningar, append-only-triggern, drift i grants och exakt katalogåterställning.

Fixturen återspelar de lästa policy- och hjälpfunktionsdefinitionerna, inklusive `auth.uid()` och `auth.jwt()`. Övriga Auth-, roll- och tenanttabeller är lokala projektioner med de kolumner som funktionerna använder. Provet sätter autentiseringsclaims som lokalt SQL-transaktionsvärde och använder databasrollerna. Värdprojektets Auth-tjänst, Data API och hela fas 0-migrationskedjan återstår som miljöverifiering. Proven passerade i PostgreSQL 17.6 och 18.6. Den lokala katalogen visar två tillåtande läspolicyer före, en efter och två efter återställning. Ingen latensmätning genomfördes. [Nativeprov](../../scripts/quality/audit-events-rls-native.test.mjs) · [SQL-fixtur](../../scripts/quality/test-support/audit-events-rls-fixture.sql)

## Tillämpning och återställning

Kandidaten ligger utanför migrationsjournalen. Vid senare godkänd värdrepetition används en explicit transaktion med `SET LOCAL flexexa.audit_policy_action = 'apply'`. Kontrollera behörighetsmatrisen med syntetiska aktörer och verifiera en autentiserad SELECT-policy i katalogen före `ROLLBACK`. Efter en eventuell commit återskapar `flexexa.audit_policy_action = 'revert'` de ursprungliga policydefinitionerna. Värdåtgärd och en ny Advisor-kontroll återstår.

Färdigheter i arbetet var Supabase, Supabase PostgreSQL och verifiering. Webbläsar- och distributionskontroller hör till en eventuell tjänste- eller miljöändring.
