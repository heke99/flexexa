# Kontovy i Next · 22 november 2026

FX-001–004 har en autentiserad konto- och produktvy i rotprojektet. Kontovyn visar de privat- och företagsmedlemskap som ladd-API:t returnerar för den aktuella Supabase-sessionen. Kunden kan uppdatera listan och logga ut. Checkout och kontoåterställning hanteras i den befintliga kundportalen. [Novemberplanen](../FLEXEXA_MASTERPLAN_2026-11-01.md)

Förhandsvisningen är avstängd som standard. Då leder `/app/konto` och `/app/konto/oversikt` till den fasta kundportalen. För lokal körning behöver `FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW` vara `true`. `FLEXEXA_CUSTOMER_AUTH_URL` och `FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY` anger kundernas Auth-projekt och dess publika nyckel. `FLEXEXA_CUSTOMER_API_URL` anger ladd-API:ts HTTPS-ursprung för samma miljö. Next vidarebefordrar enbart den presenterade åtkomsttokenen till API:ts kontolista. Kontosvaren använder `no-store`. Förhandsvisningen håller sessionen i minnet och kräver ny inloggning efter omladdning.

Webbläsarprovet kör `node scripts/web/verify-customer-account.mjs` efter installation. Det använder Chromium och OpenSSL med lokal HTTPS och syntetiska identiteter. Provet skapar ett eget produktionsbygge i `.next` där CSP tillåter den lokala Auth-fixturens adress. Det provar separata kontolistor, MFA-hänvisning, omladdning, utloggning och tom webbläsarlagring. Databasprovet kör `node scripts/web/verify-customer-account-native.mjs /sökväg/till/charging-subscription` med båda projektens installerade beroenden. Det kör Next mot ladd-API:t och en ny lokal PostgreSQL-databas och provar två kunders kontogräns, ekonomirollen, felaktiga token, admincookies och blockerad omdirigering från API:t.

Arbetet använde projektets Next.js-, Supabase- och verifieringsprofiler. Den lokala produktionsbyggda Next-appen provades i Chromium mot verklig Supabase Auth och driftsatt sandbox-API den 23 november. En verifierad disponibel identitet såg sitt eget privatkonto efter lösenordsinloggning. Webbläsarlagringen var tom och utloggning rensade kontot ur vyn. Både testidentiteten och sandboxkontot med medlemskap verifierades borttagna efter provet. Skyddad Next-förhandsvisning finns på Vercel. Inloggat webbläsarprov på just den driftsatta förhandsvisningen samt installerade klienter återstår. Den fullständiga gemensamma PWA:n återstår. [Kravstatus](../progress/masterplan-remaining-2026-11-22.md)

## Produktåtkomst per konto

Kontovyn visar Laddabonnemang och Energioptimering med åtkomststatus för valt konto. Statusen följer ladd-API:ts beslut och skiljer en aktiv produkt från en begäran, indragen åtkomst eller ett beslut vars övriga villkor ännu saknas. Kontobyte och förnyad medlemskontroll rensar tidigare produktsvar. Knappen i vyn leder till befintlig produktportal för ändringar. Med samma förhandsvisning aktiverad leder `/app/produkter` till kontovyn. [Produktrutt](../../src/app/api/kundkonto/[accountId]/produkter/route.ts)

Produktprovet i Chromium kontrollerade fem statusar, två identiteter, ett fördröjt svar vid kontobyte samt försök igen efter ett tillfälligt API-fel. PostgreSQL-provet läste behörigheter och väntande begäran som ekonomimedlem, nekade annan kunds konto och kontrollerade att ogiltigt konto-ID eller saknad token stoppades utan anrop till ladd-API:t. [Webbläsarprov](../../scripts/web/verify-customer-account.mjs) · [Databasprov](../../scripts/web/verify-customer-account-native.mjs)

## Tvåstegsverifiering med kodapp

När ladd-API:t kräver tvåstegsverifiering kan en redan registrerad och verifierad TOTP-kodapp bekräfta inloggningen i PWA:n. Konton läses på nytt först när Supabase gett AAL2 för samma användare. Avbrott rensar vyn omedelbart. En lyckad verifiering som anländer efter avbrott utlöser lokal utloggning för den sena sessionen. Övriga faktortyper och återställning går via kundportalen. Chromium med en lokal Supabase-fixture provade fel kod, sen lyckad verifiering efter avbrott, lyckad inloggning och avgränsad produktläsning. Den avsedda kundmiljön återstår att prova med riktig Supabase Auth. [Webbläsarprov](../../scripts/web/verify-customer-account.mjs)

## Åtkomstbegäran och e-postkod

Kontoägaren kan begära åtkomst för de två erbjudandena i produktvyn. Ladd-API:t kontrollerar aktuell ägarroll, kontotillhörighet och företagskravet för energioptimering. En ny läsning visar den sparade begäran. Chromium verifierade knappen och statusen Begärd. Det lokala PostgreSQL-provet nekade främmande konton och ekonomianvändaren, stoppade fel ursprung innan ladd-API:t och bekräftade att omförsök sparar en begäran utan att ändra produktlicensen.

E-postkod för befintliga kunder aktiveras separat genom `FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW=true` tillsammans med kontoförhandsvisningen. Chromium verifierade samma sessionsgränser som för lösenord samt fel kod, omsändningsspärr och avbruten verifiering. Den driftade Supabase-mallen behöver bekräftas med numerisk engångskod innan funktionen kan aktiveras i staging. Lokala prov använde syntetiska inloggningssvar. [Verifierare](../../scripts/web/verify-customer-account.mjs)

## Beställningar, fordon och offline

Kontoägare och ekonomimedlemmar kan läsa de senaste beställningarnas referens och status. Belopp visas när ordern har ett verifierat prisunderlag i SEK. Ägare kan öppna den befintliga kundportalens beställningssida. För en väntande privatbeställning leder PWA:n till just den beställningen med dess validerade referens. Efter statusuppdatering försvinner länken när API:t bekräftar att köpet är betalt. Fordonsvyn visar 25 åt gången, med kontoavgränsad sidmarkör och ladd-API:ts fordonsbehörigheter. Next och PostgreSQL bekräftade att föraren ser sitt tilldelade fordon och att annan kunds konto, sidmarkör och beställningar nekas. Chromium bekräftade också att ett fördröjt ordersvar för det föregående kontot aldrig visas för det nya kontot. [Webbläsarprov](../../scripts/web/verify-customer-account.mjs) · [Databasprov](../../scripts/web/verify-customer-account-native.mjs)

Service workern ger en svensk reservvy för fem publika sidor efter ett nätfel. Den skapar ingen Cache Storage och hanterar bara publika navigeringar utan frågesträng. Chromium stängde den lokala servern och bekräftade att inloggade läsningar och skrivningar misslyckades under avbrottet, att inget anrop spelades upp efter återanslutning och att en ny identitet kunde logga in. Chromium 151 med en fristående testprofil bekräftade manifestets standalone-läge, att båda PNG-ikonerna hade deklarerade dimensioner, att service workern tog kontroll och att Chrome DevTools rapporterade noll installerbarhetsfel. Installation och uppgradering på stödda enheter återstår. [Service worker](../../public/service-worker.js)

## Kontoskapande och skyddad förhandsvisning

Inloggade kunder utan eget privatkonto kan skapa ett från Next. Ladd-API:t kan återge resultatet efter ett förlorat svar och skiljer kontoägarskap från förarbehörighet på ett annat privatkonto. Kontovyn läser om medlemskapet innan den visar ett bekräftat ägarskap. Nio Chromium-scenarier, ett kopplat Next- och PostgreSQL-prov samt 109 riktade ladd-API-prov passerade lokalt.

Vercel byggde `f6c585c` som skyddad förhandsvisning med grenbundna sandboxvärden. Sandboxens commerce-Lambda kör kontofixen från `d338fee`. Den rapporterade paketets lokala kodhash och readiness gav HTTP 200. En riktig sandboxidentitet fick HTTP 201 för skapande och omförsök med samma konto. Kontolistan visade exakt en ägarrelation. Inloggad Chromium nådde verklig Auth och sandbox-API från lokalt körd Next. Vercels skydd var aktivt på den driftsatta adressen och dess inloggade flöde är oprövat. Testkontot, Auth-identiteten, kopplingen och medlemskapet verifierades borta. [Skyddad förhandsvisning](https://flexexa-n9so76j9p-div3rsa.vercel.app/app/konto/oversikt)

## Driftacceptans för integritetsärenden

Publicerad kontaktväg för dataskydd är `info@flexexa.com`. Trafexa Nordic AB behöver bekräfta vilken funktion som bevakar ärenden, vem som ersätter vid frånvaro och vilka regler som styr utlämnande, gallring och lagstadgad bevaring för själva tjänsten.

- Behörig handläggare läser ärendekön med laddrepots `src/run-privacy-request-review.mjs`. Använd befintlig godkänd arbetsroll och lokala anslutningsfiler enligt API-dokumentationen. Börja med `{}` för första sidan och följ sidmarkören till sista sidan. Ärendereferensen används för spårbarhet i handläggningen.
- Registrera mottagning och ansvarig handläggare i godkänt ärendesystem. Identifiera personen via etablerad kundkanal. Sammanställ enbart personens egna uppgifter eller pröva radering mot godkända undantag och lagstadgad bevaring. Använd en godkänd säker leveranskanal och dokumentera beslutet.
- Före kundaktivering övar utsedd handläggare både tillgång och radering med disponibla sandboxuppgifter. Kontrollera att båda ärendena upptäcks, att ansvar och svar kan följas, att radering respekterar beslutade undantag och att alla testuppgifter städas efteråt.

Ärendemottagning och behörig läsning har körbevis i sandbox och lokala tester. Handläggningsövningen behöver kvitteras av Trafexa före produktionsaktivering.

## Kund-API:ts svar och felsökning

Båda förhandsvisningsflaggorna accepterar exakt `true` eller `false`. En utelämnad flagga betyder avstängt. E-postkod kräver en aktiv kontoförhandsvisning. En aktiv kontoförhandsvisning kräver två HTTPS-ursprung och Auth-projektets publika nyckel. Ogiltiga värden stoppar produktionsbygget. En ogiltig konfiguration som tillförts i drift ger HTTP 404 med `UNAVAILABLE`, teknikklassen `CONFIGURATION_INVALID` och loggade konfigurationsnamn.

Kundproxyn svarar med `Cache-Control: no-store` och ett nytt servergenererat `X-Request-ID`. Svarets JSON är fortsatt `{error}` vid fel. Lokal ogiltig indata och avvisad sidmarkör ger HTTP 400. Saknad eller avvisad autentisering ger 401. Nekad åtkomst och de specifika kraven på MFA, återställning och verifierad e-post ger 403. Saknad laddsession ger 404. Konflikt vid skapande av privatkonto ger 409. Trafikbegränsning ger 429 med `Retry-After` när Commerce anger sekunder inom ett dygn.

Övriga Commerce-fel ger HTTP 503 med `UNAVAILABLE`. Svarets `X-Flexexa-Error-Class` anger `COMMERCE_TIMEOUT` efter tio sekunder, `COMMERCE_TRANSPORT` vid nätfel eller omdirigering, `COMMERCE_REJECTED` för ett oväntat 4xx-svar, `COMMERCE_UNAVAILABLE` för 5xx och `COMMERCE_INVALID_RESPONSE` för ogiltigt svarsformat eller oväntad framgångsstatus vid skrivning. Strukturerade driftloggar innehåller samma korrelations-ID, en fast ruttkategori, teknikklassen och vid behov HTTP-status eller namnen på felkonfigurerade fält.

Ett ogiltigt produktbeslut eller en ogiltig orderrad gör hela läsningen tillfälligt otillgänglig. Äldre ordrar utan prisavtal kan fortfarande visa referens och status. Bara en betald eller återbetald order med ett verifierat SEK-belopp för en vara visar pris. Kund-ID:n använder vanliga UUID-varianter och avvisar nil- och maxvärden. Fordonssidor följer Commerce-markören. En sista sida med exakt 25 fordon har också `nextCursor: null`.

Kör `node scripts/web/verify-customer-api-contract.mjs` efter `pnpm build` för att prova felklassning, tidsgräns, konfigurationsgrind och loggfält mot en lokal HTTPS-fixture.
