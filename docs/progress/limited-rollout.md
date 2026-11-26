# Begränsad utrullning

Första omgången omfattar högst ett godkänt företag per produktkombination och en verklig partnerapp. Börja i avsedd testmiljö. Registrera godkänt företag, verifierad ägare, miljö, kodrevision, produktkombination, tidsfönster och kontakt för eventuellt stopp. Första provet omfattar laddabonnemang, energioptimering och kombinationen av båda. Håll effektstyrning, marknadsleverans och kunddebitering utanför detta åtkomstprov.

1. Läs behörighetsstatus via `GET /v1/platform/product-access/status`. Om företagskontot saknas kan plattformsadministratören skapa det för den verifierade ägaren via `POST /v1/platform/product-access/companies`. Spara konto-ID och läs dess befintliga rättigheter innan tilldelning.
2. Tilldela endast pilotens produktnycklar och deras förutsättningar genom `POST /v1/platform/product-access/accounts/{accountId}`. Energioptimering kräver även en aktiv `external_api`-behörighet. Partneråtkomst kräver dessutom registrerad klient och uttryckligt mandat. Kontrollera den faktiska ägarens svar på `GET /v1/accounts/{accountId}/product-access` och motsvarande portalvy. Verifiera att övriga produktvägar stängs och att en användare i ett annat företag nekas åtkomst.
3. Anslut en registrerad partners verkliga OAuth-klient till pilotkontot. Verifiera att ett uttryckligt mandat via `/v1/accounts/{accountId}/partner-consents` begränsar partnern till valda fordon och scopes. Kontrollera ett tillåtet anrop, ett anrop mot fel företag och ett försök utanför beviljat scope. Referensklienten finns i laddbackendens `examples/partner-client.mjs`.
4. Återkalla pilotmandatet och verifiera att nya partneranrop nekas och att tidigare köat arbete inte får ny effekt. Vid fel, återkalla de produkttilldelningar pilotprovet skapade och kontrollera att övriga rättigheter fortfarande fungerar. Spara tid, utfall och korrelations-ID utan token eller personuppgifter.

R57:s hanterade återställningsövning är senarelagd för den begränsade utrullningen. Det pågående dygnsprovet med 12 000 fordon hör till underlaget för breddlansering. Enode och den fysiska laddpiloten är senarelagda. [Beslut](../DECISIONS.md) · [Byggordning](../FLEXEXA_REVISED_BUILD_ORDER_2026-11-22.md)

## Lokal verifiering 2026-11-23

Laddbackend `a9d267a` klarade samtliga tio testfall i `product-access.test.mjs`, `energy-partner.test.mjs` och `energy-partner-contract.test.mjs` med lokal testdatabas och OR-Tools 9.15.6755. Testerna täcker bland annat företagsprovisionering, oberoende produktbehörigheter, delegering mellan företag, OAuth-anspråk, köbearbetning och återkallelse. Verkliga pilotkonton och partnerns OAuth-klient återstår att verifiera i testmiljön.

Det syntetiska provet `test/limited-rollout.test.mjs` i laddbackenden ingår i dess ordinarie testsuite. Det kör tre fiktiva företag genom HTTP med en separat databas i minnet. Provet kontrollerar beroendet till `external_api`, isoleringen mellan företagen, selektiv återkallelse och att testdata städas bort. I laddrevision `44848ce` går även pilotens partnerprov genom referensklienten och det lokala API:t. Klienten kan läsa endast det delade fordonet och nekas vid fel företag, otillåtet scope och återkallat mandat. Samkörningen med produkt- och partnertesterna gav 11 godkända testfall.

## Avläsning av testmiljön 2026-11-23

AWS-stacken `flexexa-energy-sandbox` rapporterade `UPDATE_COMPLETE`. API-task 8 och worker-task 7 pekar på digest `sha256:71f7eacc691a1cda54827afcf19240e2bd74278fd321437796fe75d6a2b1125c`. ECR:s arkivtagg matchar laddbackendens byggjournal för källrevision `fe35c55`. Den lokalt verifierade revisionen `44848ce` behöver provas i staging efter uppdatering. Stagings live- och readiness-anrop gav HTTP 200. Produktadministration utan inloggning gav HTTP 401.

`flexexa-dev` kör PostgreSQL 17.6. Betalningssandboxens migrationsjournal visar 038–055 i `20261122213520` och 056 i `20261123092145`. Den lokala kedjan innehåller även 057–059. I `charging_subscription_sandbox` fanns en aktiv tilldelning för `charging_subscription_sandbox`, inga registrerade partnerklienter och därmed ingen aktiv koppling till Auths OAuth-register. Inför partnerprovet behövs den godkända partnerappens OAuth-klient och ett uttryckligt mandat. Kontrollera därefter att klienten ser det delade fordonet, nekas vid fel företag och scope samt nekas efter återkallelse.

## Kandidat med verifierad laddplats och laddhistorik

Laddbackend `97773e7` kopplar ett pilotföretags konto till kanonisk tenant, kund och plats. Fordonet har en tidsbegränsad koppling till laddpunkt och mätpunkt. Planen begränsas av verifierad tillgänglig laddningseffekt, platsens importgräns och laddpunktens märkeffekt. Köläggning och utskick kontrollerar att kopplingen fortfarande gäller. Provet i PostgreSQL 18 och i lokalt omskrivet sandboxschema begränsade 350 kW till 4,5 kW, spärrade ett redan köat kommando när gränsen ändrades och tillät en ny plan på 2,5 kW. Det separata omstartsprovet verifierade avstämning efter processdöd med ett enda utfört positivt kommando. Den verifierade platsvägen är ett uttryckligt simulatorval. Fysisk effektstyrning behöver en validerad adapter, platsens fasgränser och mätning på utrustningen.

Flexexa-PWA:n `abc5ed3` visar de tio senaste laddsessionerna per konto med status och tidpunkter från ladd-API:t. Ett lokalt prov från PWA via HTTPS och API till PostgreSQL verifierade listning, detalj, avgränsning per abonnemang och nekad åtkomst över kontogränsen. Därutöver passerade 11 Chromiumfall, 122 automatiska kontroller, produktionsbygge och typkontroll. Laddhistoriken använder Commerce-API:ts befintliga sessionsvägar.

Migrering 057–059 finns i sandboxens migrationsjournal under `20261123172331`, och 060 under `20261123172956`. Katalogavläsningen verifierade att de nya tabellerna och platsfunktionen finns i sandboxschemat. De två nya pilottabellerna är tomma och API- och arbetarrollerna saknar direkt skrivbehörighet till platsregistret.

AWS CodeBuild byggde `97773e7` i `flexexa-energy-sandbox-image:fcb994b5-be2b-4b8f-bbe7-69f87ad8ae19`. CloudFormation nådde `UPDATE_COMPLETE`. Båda ECS-utrullningarna nådde `COMPLETED` med en körande och noll väntande tasks. API-task 9 och worker-task 8 rapporterade `HEALTHY` med digest `sha256:06e608b691335b0f275502f9da95cac2d249e0ceffbd8e72a01df397617c8bb7`. Live och readiness gav HTTP 200, oinloggad produktadministration gav 401 och energi-API:ts styrväg gav 404. ECR:s bildskanning rapporterade 0 kritiska, 1 hög, 10 medelhöga och 4 låga fynd. PWA-ändringen publicerades separat i en SSO-skyddad preview på exakt revision `abc5ed3`. Vercel rapporterade `READY` och byggloggen listar både sessionslistan och sessionsdetaljen. Ett anonymt anrop till sessionslistan omdirigerades till Vercel SSO. Det inloggade flödet är verifierat lokalt. GitHub registrerade inga Actions-körningar för previewgrenen. [Vercel-preview](https://flexexa-k4izsn0yb-div3rsa.vercel.app/app/konto/oversikt)

Den ordinarie kandidatsviten gav 411 godkända testfall. Det inställningsstyrda omstartsprovet kördes separat mot disponibel PostgreSQL 18 tillsammans med provet för ett utgånget arbetsanspråk. Båda passerade. Platsprovet kördes dessutom med ordinarie API- och arbetarroller i separat lokal PostgreSQL 18 och städade testdata.

## Fortsatt verifiering utan partner

Webbens 122 automatiska tester och 11 Chromium-scenarier passerade. Den separata lokala kedjan från portal via HTTPS och API till PostgreSQL verifierade konto, order, produktåtkomst, laddsessionslista, sessionsdetalj och paginerade fordon, inklusive avgränsning för förare och ekonomi.

Laddrevision `252b40b` rättar en samtidighetskonflikt som reproducerades i PostgreSQL 18 när två avräkningsarbetare kvitterade samma Stripe-rad. Efter rättningen återläser båda arbetarna samma kvittens. Om Stripe returnerar samma fakturarad för en annan bokföringsnyckel avbryts avräkningen och slutkvittensen sparas inte. Körningen med PostgreSQL samt betalnings-, avräknings- och mobilproven gav 89 godkända testfall. Rättningen är lokalt verifierad.

Stripe-kontot Flexexa Ladda – Staging bekräftades vara i testläge. Skrivskyddad avläsning visade tidigare slutförda Checkout-sessioner och betalda testfakturor. Utfall vid en ny automatisk förnyelse i staging återstår.

Laddrevision `d3d7689` passerade företagsprovet med tre produktkombinationer i ett separat PostgreSQL 18-kluster, inklusive referensklient, avgränsat mandat och återkallelse. Samma prov kan köras med `TEST_LIMITED_ROLLOUT_DATABASE_URL` riktad mot en tom lokal `charging_test`-databas. Ytterligare 13 prov passerade i separata kluster för kontokatalog, företagskostnader, historisk fordonsfördelning, migrationsparitet och fristående Gridex-flöde med simulerad betalning.

Samma lokala PostgreSQL 18-körning kompletterades med 14 prov för integritetsgranskning, fysiskt laddbevis från syntetiska källor, stängning av operatörsmånad och lokal återställning av en förseglad period. Sammanlagt passerade 28 testfall i disponibla kluster den 23 november. Ingen hanterad backupövning ingick.

### Avräkningsarbetarens releasekontroll

Laddarbetaren i `charging-subscription-sandbox` kör paketet från `c03c2a7`, verifierat med Lambda-arkivets hash. Arbetarens skrivskyddade runtime- och leverantörsprov passerade med sandboxens databasroll, verifierad TLS och Stripe i testläge. Avräkningens särskilda testläge är avstängt i den funktionen. Sandboxen hade noll fakturabindningar, radkvittensposter och radavsikter vid avläsning.

Den integrerade kandidaten innehåller den nya kvittensvägen från 057. Den hostade äldre vägen har redan konfliktsäker radkvittens i sitt separata register och har även skydd för betalningsåterställning och delade fakturor. Ett byte av hela Lambda-paketet skulle byta ut dessa betalningsvägar. De måste förenas och testas innan stagedrift. Den byggda kandidaten publicerades därför inte till den befintliga arbetaren.

Källjämförelsen hittade även ett tappat skydd i laddstoppets API och arbetare. `6649026` återför leverantörsspecifik återläsning, säkra sluttillstånd, idempotent återspelning av stopp och stagingens hantering av förnyelsejobb. Portat databasprov täcker bekräftelse, fel leverantörssession, avslag, timeout och upprepade stopp. Den lokala backendkörningen gav 412 godkända testfall och ett inställningsstyrt hopp för det tidigare separat godkända PostgreSQL-omstartsprovet.

### Aktiverad kundförhandsvisning och lokala mobilpaket

Den ursprungliga sessionsförhandsvisningen gav applikationens 404 `UNAVAILABLE` eftersom grenens fyra kontovärden saknades. Miljövärdena från den tidigare verifierade sandboxförhandsvisningen kopierades till sessionsgrenen. Ny preview på `c9271dd` har samma appkod som `abc5ed3`. Kontovyn ger HTTP 200 och visar inloggningen. Ett försök att hämta sessionsvägarna utan kundtoken gav 401 via Vercels skyddade hämtning. Verktyget gav ingen svarskropp från applikationen. GitHub registrerade inga Actions-körningar för grenen. Inloggad sessionsläsning i själva previewen återstår. [Kundförhandsvisning](https://flexexa-n9y3acezk-div3rsa.vercel.app/app/konto/oversikt)

Expo 58 passerade lint och typkontroll och exporterade både Android- och iOS-bundlar med previewkonfiguration lokalt. Chromium kontrollerade också PWA-manifest, aktiv service worker och noll installerbarhetsfel. Signering, installation och test på de stödda enheterna återstår.

### Betalningsrelease i sandbox och produktion

Laddrevision `ca6cf18` för samman fakturaåterhämtning, radkvittens, utgången Checkout och betalningsrisk med auditens driftkrav. Lokalt passerade 423 ordinarie backendtester, 98 riktade testfall inklusive avräkning i PostgreSQL och det riktade PostgreSQL-provet för Checkout och betalningsrisk. Det inställningsstyrda omstartsprovet hade passerat separat. Sandboxens migrering 061–062 är journalförd som `20261123204523`. Produktionsjournalen innehåller de två körningarna `flexexa_charging_production_056_through_060` och `flexexa_charging_production_061_062_audited_payment`. Produktionsarbetarens åtkomst till radkvittens och risktabell lästes tillbaka.

CloudFormation nådde `UPDATE_COMPLETE` för både `charging-subscription-sandbox` och den kanoniska produktionsstacken `charging-subscription-staging`. API och arbetare i respektive miljö rapporterade rätt artifacts kodhash. Sandboxen gav 200 för live, readiness och arbetarprov. Produktion gav 200 för live, readiness, arbetarens TLS-prov och skrivskyddad Stripe-avläsning. Båda gatewayarna nekade oinloggad kontoläsning med 401. Produktionsrelease: SHA-256 `9aa34375eee59e9709d7f81084a723d6f432a28770f5353f2d5a8b2a16e7335f`. Föregående API- och arbetarartefakter finns i produktionsstackens tidigare ändringsversion. Inga provköp eller belastningsprov kördes mot Stripe live. En ny fullständig Stripe-förnyelse i sandbox återstår.

### Förnyelseprov efter betalningsreleasen

Laddrevision `168b50d` lägger till ett lokalt prov för signerad `invoice.paid` med en verifierad hemmaladdningskredit. Provet kontrollerar ursprungligt abonnemangs-ID, nästa avtalsperiod, en enda behandlad inboxrad och att återspelning lämnar exakt ett abonnemang. Databassviten gav 92 godkända fall.

Den driftsatta sandboxarbetaren körde därefter `webhook-probe`. Mottagaren accepterade rätt signatur och avvisade fel signatur. Provet skapade ingen affärshändelse. Den anslutna Stripe-miljön bekräftades vara Flexexa Ladda – Staging i testläge. Stripe-connectorn exponerade skapande av testklocka men saknade tillgänglig operation för att flytta och radera klockan. Därför skapades ingen testklocka. En faktisk förnyelse initierad av Stripe återstår.

### Inloggat sessionsprov i skyddad förhandsmiljö

Den skyddade portalrevisionen `c9271dd` provades med en tillfällig e-postverifierad Auth-identitet och exakt en syntetisk laddsession i Commerce-sandboxen. Listan och detaljen gav HTTP 200 för det egna kontot, ett främmande konto gav 403, en okänd session 404 och helt oinloggad åtkomst 401. Svaren exponerade endast förväntade sessionsfält och hade `no-store`. Mobilprovet i Chromium kom inte igenom inloggningen. Efter provet verifierades noll kvarvarande Auth-användare, Auth-sessioner, sandboxkonton och laddsessioner för testet. Radering av den externa disponibla brevlådan kunde inte bekräftas med dess API.

### Mobilwebbläsare på laddhistorikens aktuella skyddade preview

Vercel rapporterade `READY` för `dpl_GynjZ5qr7UVSjRFjqXYBbqiuqMom` på `8f04fdaf46f74b7896ae601885924d6cebb516ff`. HTTPS utan Vercelåtkomst omdirigerade till SSO. Chromium 151 nådde Flexexas riktiga lösenordsvy vid 390 CSS-pixlars bredd efter att den befintliga Vercel-delningen återanvänts genom connectorn. Delningsparametern försvann ur adressfältet efter omdirigeringen. [Skyddad preview](https://flexexa-bghsmtjr8-div3rsa.vercel.app/app/konto/oversikt)

TLS-valideringen fungerade i en isolerad Chromiumprofil. Chromium prioriterar annars den befintliga användarens äldre NSS-databas före XDG. Starta en fristående process utan att ärva `HOME`, med tillfälliga kataloger för `XDG_DATA_HOME`, `TMPDIR` och Chromium-profilen. Importera miljöns levererade proxy-CA med `certutil` som betrodd SSL-rot enbart i den temporära databasen `$XDG_DATA_HOME/pki/nssdb`. Kör i inkognito, använd Vercels befintliga åtkomstväg i minnet och stäng samt ta bort profilen efteråt. TLS-valideringen var på under hela provet. [Chromiums NSS-katalogval](https://chromium.googlesource.com/chromium/src/+/HEAD/crypto/nss_util.cc#58)

Från den Vercel-auktoriserade mobilprofilen gav kundlistan, sessionslistan och sessionsdetaljen vardera HTTP 401 `UNAUTHENTICATED` med `Cache-Control: no-store` och separata `X-Request-ID`. Tekniska felklassrubriken var tom på alla tre autentiseringssvar. Dokumentets `connect-src` innehöll `'self'` och rätt Supabase-ursprung. Webbläsaren nådde Auths hälsorutt över HTTPS och fick HTTP 401 utan API-nyckel. Det här körbeviset omfattar Vercelåtkomst, TLS, renderad kundinloggning och avvisning av oinloggade kundanrop. Inga kunduppgifter skapades och inga kundanrop gjordes med inloggad identitet.

### Disponibel identitet för det återstående inloggade mobilprovet

Den tidigare verifierade identiteten från `c9271dd` är städad. Det anslutna Supabase-verktyget exponerar katalog- och SQL-operationer. Någon godkänd Auth Admin-kanal för att skapa, återkalla och radera nya testidentiteter fanns inte i denna körning. En avsedd driftoperatör kan skapa disponibla lösenordsidentiteter serverledes med Supabase Auth Admin `createUser` och `email_confirm: true`, med adresser och identiteter som godkänts för test. Använd lösenord i mobilprovet. Då behövs varken en engångsbrevlåda eller något mejl. Auth Admin-behörigheten stannar på serversidan. [Supabase Auth Admin createUser](https://supabase.com/docs/reference/javascript/auth-admin-createuser)

Förbered två separata testanvändare och avgränsade sandboxkonton med den godkända Commerce-provisioneringen. Ge den första rätt att byta mellan två testkonton, med en läsbar laddsession och ett konto med tom historik. Ge den andra ett konto som den första ska nekas. Kontrollera rätt list- och detaljsvar, främmande konto, återkallat medlemskap med samma fortfarande giltiga inloggning samt att utloggning rensar vyn. Endast syntetiska laddsessioner behövs.

Spara de skapade testposternas ID:n för städning. Logga ut och återkalla Auth-sessionerna innan de nya identiteterna raderas via Auth Admin. Städa endast de skapade sessions-, konto- och identitetskopplingarna i Commerce-sandboxen genom den godkända testkanalen. Verifiera därefter noll kvarvarande testposter för exakt de ID:n som skapades, inklusive Auth-sessioner och egna kontomedlemskap. Testa att den gamla inloggningen saknar åtkomst innan token och lösenord släpps ur minnet. [Supabase Auth Admin deleteUser](https://supabase.com/docs/reference/javascript/auth-admin-deleteuser)

### Kund-API-kontrakt på publicerad kod

Vercel bekräftade `d51c44e` i `dpl_DpDnWx7DLazWEJYfnwYAaXUfdDqm` på båda produktionsdomänerna. Kontovyn gav HTTP 307 till ordinarie kundportal med `connect-src 'self'`. Konto-, produkt-, order- och fordonsproxy gav HTTP 404 `UNAVAILABLE` med `no-store` och separata korrelations-ID:n i avstängt läge. Sessionsrouten finns på `8f04fda` i skyddad preview. [Produktionskälla](https://github.com/heke99/flexexa/commit/d51c44ebc791fe0fa49a48cd515372489d09ae3b)

Skyddad preview `8f04fda` passerade 15 skrivskyddade HTTP-prov i den redan verifierade mobilprofilen. De sex rutter som läser kunddata gav 401 med saknad token. Felaktigt bearerformat gav också 401. En syntaktiskt giltig men fabricerad token på kontolistan vidarebefordrades till Commerce och avvisades före databasåtkomst. Reserverade kontots nil- och max-ID, nil-ID i sessionsdetalj, dubbel sidmarkör, tecken utanför base64url, markör över 512 tecken och otillåten frågeparameter gav 400 `INVALID_INPUT`. Alla 15 svar hade enbart `error` i JSON, `Cache-Control: no-store` och varsitt unikt `X-Request-ID`. Felklassrubriken användes inte för de här väntade autentiserings- och valideringssvaren. [Skyddad preview](https://flexexa-bghsmtjr8-div3rsa.vercel.app/app/konto/oversikt)

Båda frontendcommits passerade kontraktsprovet mot lokal HTTPS och det isolerade Next–Commerce–PostgreSQL-provet mot den driftsatta Commerce-källrevisionen `ca6cf18`. Provet täcker driftfelens teknikklass och sanerade loggar, giltiga samt ogiltiga produkt- och orderunderlag, äldre avtal, giltiga fordonsmarkörer och exakt 25 fordon på sista sidan. Hosted-kontrollen stannar vid kundautentiseringen. Den tillgängliga Supabase-connectorn har databaskommandon och projektdokumentation. Ingen godkänd Auth Admin-anslutning eller disponibel sandboxidentitet fanns via connectorn, CLI eller dokumenterade fixtures. Giltiga kundläsningar och felinjektion mot driftsatt Commerce återstår i avsedd testmiljö. Provet ändrade inga värddata.
