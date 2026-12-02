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

## Rollbackprov med befintliga testidentiteter

`verify-audit-read-roles.sql` använder PostgreSQLs `authenticated`- och `anon`-roller. Det läser befintliga Auth-identiteter och plattformsaktörens giltiga session. Det använder lokala transaktionsclaims för att prova RLS. Inga användare, faktorer, sessioner eller token skapas, återkallas eller ändras hos Auth. Provet skapar egna audit- och idempotensrader, löper ut ett disponibelt tenantmedlemskap och tar bort den disponibla plattformsaktörens relevanta RBAC-rader i en undertransaktion. Det verifierar att de tidigare claimsvärdena förlorar åtkomst och att undertransaktionens rollback återställer just de berörda raderna. [SQL-prov](../../supabase/rehearsals/verify-audit-read-roles.sql)

Välj två avsedda testföretag med slug som börjar på `f06-audit-probe-` och två befintliga disponibla användare som redan har `audit.read` endast i respektive företag. Välj en tredje disponibel användare med befintlig plattformsadministratörsroll och giltig Auth-session. Kontrollera att underhållsanslutningen får läsa Auth-raderna, använda `SET LOCAL ROLE` och skapa provrader med de aktuella tabellbegränsningarna. Använd ett konfliktfritt provtillfälle för de disponibla RBAC-raderna. Om dessa identiteter och sessionen saknas stannar provet före skrivning.

Tillför det godkända provunderlagets JSON som den lokala psql-variabeln `fixture_json`, med fälten `tenant_a`, `tenant_b`, `user_a`, `user_b`, `platform_user`, `platform_session`, `user_a_email_sha256`, `user_b_email_sha256` och `platform_email_sha256`. UUID:n identifierar redan godkända provobjekt. E-postkontrollen jämför SHA-256 i hex för e-post i gemener, utan inledande eller avslutande blanksteg. Bevara provunderlaget i den privata körsessionen.

```sql
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '15s';
SET LOCAL idle_in_transaction_session_timeout = '20s';
SELECT set_config('flexexa.audit_probe_fixture', :'fixture_json', true) IS NOT NULL AS fixture_selected;
SET LOCAL flexexa.audit_probe_policy_state = 'split';
\i supabase/rehearsals/verify-audit-read-roles.sql
SET LOCAL flexexa.audit_policy_action = 'apply';
\i supabase/rehearsals/consolidate-audit-read.sql
SET LOCAL flexexa.audit_probe_policy_state = 'combined';
\i supabase/rehearsals/verify-audit-read-roles.sql
ROLLBACK;
```

Kör hela filen i samma anslutning med `psql -X --set ON_ERROR_STOP=1 --file=...`. Förväntat resultat är två `NOTICE` med tillhörande policyform och avslutande `ROLLBACK`. Ett fel avbryter anslutningen med transaktionen öppen för automatisk återställning. Läs därefter tillbaka oförändrat policyantal. För kontroll i ett redan kombinerat läge körs bara verifieringsfilen med motsvarande `flexexa.audit_probe_policy_state` och samma rollback.

Lokala nativeprov kör verifieringsfilen före och efter tillämpning, avvisar fel session, överlappande testföretag och fel identitetskontroll, och jämför Auth-radernas innehåll och radversion efter provet. PostgreSQL 17.6 och 18.6 passerade. Fixturerna återspelar policyhjälparna och projicerar de kanoniska tabellerna. Värdens exakta RBAC-begränsningar, aktörsurval och anrop genom Auth och Data API återstår. [Nativeprov](../../scripts/quality/audit-events-rls-native.test.mjs)

### Skrivskyddad värdförkontroll 1 december 2026

Förkontrollen på `flexexa-dev` läste PostgreSQL 17.6 och båda ursprungliga SELECT-policyerna. Tabellen hade RLS aktiverad. Rollen `authenticated` hade SELECT-grant och `anon` saknade läsgrant. Den avsedda provmarkeringen saknade aktiva testföretag, medlemskap och auditposter. Katalogen visade en aktiv mänsklig plattformsadministratör, noll sådana administratörer med verifierad TOTP och noll med aktiv AAL2-session. Enbart rollerna i katalogen räcker därför för förkontrollen. Ett positivt autentiserat värdprov kräver redan hanterade disponibla användare, tenantunderlag och en giltig AAL2-session. [Skrivskyddad förkontroll](../../supabase/rehearsals/audit-read-preflight.sql)

SQL-filen returnerar policy- och grantmetadata samt antal. Kör den i en skrivskyddad transaktion med den godkända underhållsanslutningen. Lokal PostgreSQL 17.6 och 18.6 verifierade sju prov vardera, inklusive att en utgången AAL2-session försvinner ur förkontrollens antal och att lokala RLS-claims kan provas separat. RLS-repetitionen används först när de godkända testförutsättningarna är uppfyllda. Inga värddata eller Auth-inställningar ändrades. [Nativeprov](../../scripts/quality/audit-events-rls-native.test.mjs)

### Lokalt transportprov med GoTrue och PostgREST

Det lokala provet kör PostgreSQL 17.6 med officiell GoTrue 2.199.0 och PostgREST 16.6 på loopback. PostgREST ansluter med en begränsad databasroll som kan växla till `anon` och `authenticated`. Faktiska GoTrue-token passerar HTTP och PostgRESTs signaturkontroll. De två företagen ser varsin auditpost. Plattformsaktören ser inget på AAL1 och får se plattformsposten efter verifierad TOTP i samma session. Proven nekar anonym läsning, ogiltig signatur och direkt ändring av auditposter. Återkallat medlemskap, borttagen plattformsbehörighet och GoTrue-utloggning ändrar resultatet även med tidigare utfärdade token. Matrisen körs med ursprungliga, sammanslagna och återställda policyer. [HTTP-prov](../../scripts/quality/audit-events-data-api-native.test.mjs)

Kör följande med laddrepoets testberoenden och de officiella Linux-binärerna installerade. GoTrue-binären behöver sitt medföljande `migrations/`. PostgREST-arkivets SHA-256 är `335ea29f00145705fb569b1268b9c8e53d062f8f6f9188192e92ea3781d2dca1`. [GoTrue 2.199.0](https://github.com/supabase/auth/releases/tag/v2.199.0) · [PostgREST 16.6](https://github.com/PostgREST/postgrest/releases/tag/v16.6)

```sh
FLEXEXA_CHARGING_CHECKOUT=/lokal/checkout/med/testberoenden \
FLEXEXA_GOTRUE_BINARY=/lokal/sökväg/auth \
FLEXEXA_POSTGREST_BINARY=/lokal/sökväg/postgrest \
nice -n 15 node --test --test-concurrency=1 \
  scripts/quality/audit-events-data-api-native.test.mjs \
  scripts/quality/audit-events-rls-native.test.mjs
```

Omkörningen den 2 december gav 11 godkända prov utan hopp. GoTrue tillämpar sina egna Auth-migreringar. Tenant-, RBAC- och audit-fixturerna använder fortfarande lokala projektioner och de lästa policyhjälparna. Hosted Supabase-gateway, det driftsatta PostgREST-paketet och slutprovet med behöriga värdidentiteter återstår.

### Supabase-värdprov på disponibel gren den 2 december

En tillfällig gren av `flexexa-dev` skapades utan data. Migreringarna gav de två ursprungliga läspolicyerna. Tre disponibla användare skapades via GoTrue Admin och loggade in som två tenantägare och en plattformsoperatör. PostgREST gav 401 för anonym och ogiltig signatur. Varje tenantägare fick exakt sin egen post. Operatören såg noll poster på AAL1 och en plattformspost på AAL2 efter TOTP. Efter utloggning gav det tidigare AAL2-tokenet noll poster medan båda tenantägarnas åtkomst bestod. [Körkvitto](evidence/2026-12-02-managed-disposable-acceptance.txt)

Värdprovet kördes med den ursprungliga policyuppdelningen. Prov av den sammanslagna policyn via den hanterade gatewayen återstår. Grenens direkta tjänsterollsgrants avvek delvis från huvudprojektet. Grenen togs bort och huvudprojektet hade noll användare eller ansökningar med provets markörer.
