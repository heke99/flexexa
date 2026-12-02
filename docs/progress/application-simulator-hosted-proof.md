# F-35 · Värdprov för avgränsat simulatormejl

Webb `339ef58`, Edge v4 och Supabase-migration `20261201160424` finns i drift. Skrivskyddad värdavläsning bekräftade att den avgränsade köfunktionen finns, att tjänsterollen har `EXECUTE`, att klientrollerna saknar `EXECUTE` och att noll märkta ansökningar finns. Den skyddade förhandsversionen är `dpl_9Cfe8KXo2WU6EUfk3T4CQTBPj4w2`. Den 1 december 2026 saknade både mejlgrenen `codex/flexexa-scoped-simulator-production-base` och admingrenen `codex/flexexa-admin-inventory-logout-release` de avsedda previewvariablerna. Projektets motsvarande variabler låg på produktion. [Driftjournal](limited-rollout.md) · [Skyddad förhandsversion](https://flexexa-5zje5a8bw-div3rsa.vercel.app)

## Verifierat med lokal databas och Resends simulator

Den 1 december 2026 kördes två identiska testinskick genom Next-servermodulen, Edge-hanteraren och förvärvsfunktionerna i en isolerad PostgreSQL 17.6. Testet använde mejlkoden från `ab0be7c0a28d9b36a7f263862b122464e3acf90d`. En lokal transportbrygga skickade det genererade anropet från den verifierade `trafexa.com`-domänen till Resend via anslutningen. Kövägen reserverade exakt ett märkt jobb. Ett separat ordinarie provjobb låg kvar som `pending` och provet använde aldrig `claim_email`.

| Kontroll | Avläst värde |
| --- | --- |
| Resend-mottagare | `delivered+flexexa-f35-20261201-895eab9f@resend.dev` |
| Applikationens idempotensnyckel | `flexexa-application-edbd9b63-9d68-4919-915a-d1f7dfd58c54` |
| Resends kvitto och senast avlästa status | `01a23267-6bcc-7896-839a-718bf0ece257`, `delivered` |
| Avläsning före städning | 1 testansökan, 1 skickat jobb med samma kvitto och 1 skapandehändelse |
| Avläsning efter städning | 0 ansökningar, jobb och skapandehändelser för provets etikett och UUID |

Anslutningen hanterade Resends utgående HTTP-anrop. Statusen `delivered` gäller Resends dokumenterade leveranssimulator. Förhandsprov med Vercels miljövariabler och värddatabasen återstår. [Resends testmottagare](https://resend.com/docs/dashboard/emails/send-test-emails)

## Separata förutsättningar

F-35 använder en unikt märkt Resend-adress av formen `delivered+flexexa-f35-<etikett>@resend.dev`. Resend simulerar en leveranshändelse för adressen. Ett disponibelt mottagarkonto behövs först för ett separat prov av mottagning i en verklig inkorg. Avläsning av ansluten Resend-miljö visade verifierad sändning för `trafexa.com` och noll Resend-inkorgar. [Resends testmottagare](https://resend.com/docs/dashboard/emails/send-test-emails)

Endast den skyddade mejlgrenen behöver `FLEXEXA_APPLICATION_TEST_EMAIL`, `FLEXEXA_SUPABASE_URL`, `FLEXEXA_SUPABASE_KEY`, `FLEXEXA_WAITLIST_SECRET` och `RESEND_API_KEY`. Använd värden från den godkända miljön och en Resend-nyckel avgränsad till sändardomänen. Applikationens Supabase-kapabilitet måste matcha databasens och håller fortsatt tjänsten avgränsad genom Edge. Administratörsvariabler och cronhemlighet ingår i andra flöden. Behåll simulatorvariabeln begränsad till den avsedda previewgrenen och läs tillbaka att ordinarie produktion saknar den. En ny skyddad distribution behöver få grenens konfiguration. [Vercels miljövariabler](https://vercel.com/docs/environment-variables)

F-12:s webbinloggning använder den kanoniska ägarmottagaren i databasen. Ett separat ägarlänksprov behöver godkänd mottagning i just den inkorgen och `FLEXEXA_ADMIN_ORIGIN` för den exakta HTTPS-origin som förhandsversionens begäran använder. Inventeringen kräver också aktiv `superadmin` och verifierad TOTP. Värdprovet behöver en befintlig behörig operatör med en sådan faktor eller avsedd separat Auth-miljö. [Auditförkontroll](audit-events-rls.md)

## Readback för ett godkänt prov

1. Tillför den privata psql-variabeln `simulator_email` med den godkända testetiketten. Kör `application-simulator-email-preflight.sql` i en skrivskyddad anslutning utan att anropa kön. Kontrollera `valid_probe_label`, `scoped_rpc_ready` och noll ansökningar, jobb och händelser för etiketten.

   ```sql
   BEGIN READ ONLY;
   SELECT set_config('flexexa.application_email_probe', :'simulator_email', true) IS NOT NULL AS fixture_selected;
   \i supabase/rehearsals/application-simulator-email-preflight.sql
   ROLLBACK;
   ```

2. Efter godkänd konfiguration körs ansökningsprovet i Vercels skyddade preview med samma märkta mottagare. Upprepa inskick med samma data. Använd aldrig en ordinarie mottagare eller cron under det avgränsade provet. Det märkta inskicket använder `claim_test_email` för den exakta adressen. Inskicket använder fortsatt den gemensamma ansökningskvoten.
3. Läs sedan exakt en testansökan utan plats och exakt ett skickat mejljobb med matchande mottagare. Använd `provider_receipt` för ett skrivskyddat uppslag i Resend och stäm av simulerad leverans. Det ordinarie arbetet kan också göra anspråk på ett jobb i en delad databas. Verifiera den avgränsade vägen i previewloggar eller använd en separat provkö om attributionen till just preview behöver visas.
4. Använd den förhandsgodkända städkanalen med testansökans exakta UUID. Ta bort endast dess markerade skapandehändelse, köjobb och testansökan. Kör förkontrollen igen med `flexexa.application_email_probe_id` satt till provets sparade UUID för att verifiera noll kvarvarande jobb och skapandehändelser.

Förkontrollen är en SELECT. Den returnerar enbart metadata och de verifierade provradens referenser. Att konfigurera preview, köra inskick, använda sändarnyckel och städa fixturen är separata åtgärder. Ingen av dem utfördes under denna avläsning. [SQL-förkontroll](../../supabase/rehearsals/application-simulator-email-preflight.sql)
