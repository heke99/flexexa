# Flexexa · samlad leverans- och verifieringsstatus

[Ny masterplan för återstående rättningar och F-01–F-44](../FLEXEXA_MASTERPLAN_2026-11-26.md)

Uppdaterad 24 november 2026. Samlar arbetet enligt masterplanen från 1 november och den reviderade byggordningen från 22 november. [Masterplan](../FLEXEXA_MASTERPLAN_2026-11-01.md) · [Byggordning](../FLEXEXA_REVISED_BUILD_ORDER_2026-11-22.md) · [Kravmatris R42–R58](masterplan-remaining-2026-11-22.md)

## 1. Grund, portal och klienter

| Leverans | Bevis och status |
| --- | --- |
| Baslinje, gemensam webb och PWA | Webbens rotflytt, projektstruktur, QA-skript och riskregister. Baslinjen omfattar FX-001–016, faser A–K och de 93 auditfynden. [Produktmatris](november-product-baseline.md) · [Auditbaslinje](revised-baseline.md) |
| Kundkonto | Next-vy för kontoskapande, konto- och produktåtkomst, åtkomstbegäran, beställningar, fortsättning på väntande order och paginerade fordon. Lösenord, TOTP, valbar e-postkod, utloggning, kontroll av medlemskap och bortsortering av sena svar vid kontobyte har lokala prov. [Kontoprover](../work/2026-11-22-customer-account-preview.md) |
| Laddhistorik | De tio senaste sessionerna och sessionsdetalj per konto i PWA:n. Lokalt passerade 122 automatiska tester och 11 Chromium-scenarier. Skyddad förhandsversion `c9271dd` kör samma appkod som `abc5ed3`. Inloggat HTTPS-prov gav 200 för egen lista och detalj, 403 för främmande konto, 404 för okänd session och 401 utan inloggning. Inloggat mobilwebbläsarprov återstår. Auth-identitet, Auth-sessioner och sandboxrader är verifierat borttagna. Radering av den externa engångsbrevlådan är obekräftad. [Pilotprotokoll](limited-rollout.md) · [Skyddad förhandsmiljö](https://flexexa-n9y3acezk-div3rsa.vercel.app/app/konto/oversikt) |
| Installerbarhet, mobil och integritet | PWA-manifest och service worker verifierades i Chromium. Offlineprovet visar publik reservvy och inga köade kontoanrop. Expo 58 klarade lint, typkontroll och lokal export för Android och iOS. Personlig dataexport och integritetsärenden har separata behörighets- och databasprov. [Körjournal](../work/2026-11-22-local-actions.md) · [Kontoprover](../work/2026-11-22-customer-account-preview.md) |

**Öppet** · Publicera laddhistoriken efter inloggat mobilprov. Prova signerade appbyggen på stödda enheter och äldre klientversioner. Slutför operativ integritetsacceptans och stäm av kvarvarande auditfynd och Engineering Startkit v3.1.0 mot integrerad kod.

## 2. Företags-API, laddstyrning och fordonsdata

| Leverans | Bevis och status |
| --- | --- |
| Företagsanslutning och partner-API | Konton, roller, produktlicenser, delegering och återkallelse. Tre produktkombinationer passerade via HTTP och referensklient i separat PostgreSQL 18. Prov täcker fel företag, för snävt mandat, återkallelse, kö och OAuth-anspråk. Partners abonnemangsgränssnitt har läsoperationer. Sandboxregistret saknade riktiga partnerklienter vid driftavläsningen. [Pilotprotokoll](limited-rollout.md) |
| Planering och laddplats | Asynkron planeringskö med OR-Tools, kWh- och procentmål och verifierad uppföljning av mätarperiod. Migrering 060 kopplar pilotkonto och fordon till kanonisk laddplats, laddpunkt och mätpunkt. Simulatorprovet begränsade 350 kW till 4,5 kW och spärrade ett redan köat kommando efter gränsändring. Ny plan körde på 2,5 kW. [Laddpilot](charging-pilot.md) · [Stagingjournal](limited-rollout.md) |
| Felhantering och leverantörsberedskap | Adapterkontrakt, mätardubbletter och -byte, start, paus, återupptagning, förlorad kvittens, återkallat samtycke och produktåtkomst. Omstartsprov stämde av en tidigare utförd effekt utan nytt utskick. Kandidaten återförde även den driftsatta stoppvägens avstämning mot rätt leverantörssession. Easee, Zaptec och OCPP har protokollunderlag. [Laddpilot](charging-pilot.md) · [Adapterkandidater](charging-provider-candidates.md) |
| Fordonskatalog | Normaliserade pilotvarianter från licensierad källa. BMW ConnectedDrive kan användas för jämförelse av tidslinjen vid framtida hemmaladdningsprov. Verifierad sessionsenergi behöver en mätavläsning vid laddpunkten. [Fordonsprov](vehicle-pilot.md) |

**Öppet** · Kör verklig partner-OAuth när partner finns. Fysisk boxadapter, fasgränser, reservbeteende, uppmätta kWh, leverantörskvoter och produktionslik blandlast kräver fortsatt verifiering. Enode och det fysiska laddprovet är senarelagda.

## 3. Laddabonnemang, roaming och ekonomi

| Leverans | Bevis och status |
| --- | --- |
| Checkout, faktura och förnyelse | Releasen `ca6cf18` förenade lokal kod med driftsatta skydd för utgången Checkout, återhämtning, återbetalning, tvist, delade fakturor och beständig radkvittens. Samtidiga arbetare och tappad kvittens provades i PostgreSQL. 423 backendtester och 98 riktade testfall passerade inför release, plus separat PostgreSQL-prov för Checkout och betalningsrisk. [Releasejournal](limited-rollout.md) |
| Hemmaersättning och rättelse | Proven täcker verifierat elhandelspris, energitillägg, versionsstyrd prisrättelse och godkänd kredit i testläge. Det signerade lokala förnyelseprovet `168b50d` verifierade rätt kredit, en förlängning och en behandlad inboxpost vid återspelning. Sandboxens webhookmottagare godtog giltig och avvisade ogiltig signatur i separat driftprov. [Verifieringsjournal](limited-rollout.md) |
| CDR och företagsekonomi | Förseglade perioder, spårbara sena CDR och rättelser, jämförelse mot operatörsutdrag, kostnad och energi per verifierat fordon, oallokerade rader och CSV. Provet med 744 000 syntetiska CDR stämdes av mot oberoende Wh- och öresfacit. 28 riktade PostgreSQL-prov täckte även en syntetisk operatörsmånad och återläsning av en stängd period. [Kapacitets- och CDR-bevis](capacity-verification.md) · [Kravmatris](masterplan-remaining-2026-11-22.md) |
| Gridex och Rewards | Testoffert, separat betalningsspärr för kombinerat köp, återställning av offert och order samt uttryckligt godkännande före ansökan. Rewards-simuleringen har tidsbundet mandat, mottagare och separat historik. [Körjournal](../work/2026-11-22-local-actions.md) · [Kravmatris](masterplan-remaining-2026-11-22.md) |

**Öppet** · Kör en verklig automatisk Stripe-förnyelse i testläge. Stripe CLI är installerad med stöd för att flytta och radera testklockor. Parkopplingen till Flexexa Ladda – Staging löpte ut innan godkännande. Verklig roaming, aktuellt kombinerat Gridex-flöde och Rewards kräver verifierat operatörs- eller marknadsunderlag i sina respektive miljöer.

## 4. Drift, återställning och kapacitet

| Miljö eller prov | Senast verifierat |
| --- | --- |
| Betalnings-API och arbetare | `ca6cf18` driftsatt i sandbox och produktion. CloudFormation `UPDATE_COMPLETE` i båda. Produktionsdatabasen verifierad till och med migrering 062. API live och readiness gav 200, oinloggad kontoläsning 401. Produktionsarbetarens TLS och skrivskyddade Stripe-liveprov passerade. [Driftjournal](limited-rollout.md) |
| Energi-API och planeringsarbetare | AWS-staging kör `97773e7`, båda ECS-utrullningarna slutförda. Produktionsmiljöns senast avlästa bilddigest börjar med `53ab5649`. Den nya laddhistoriken är i portalens skyddade preview. [Stagingjournal](limited-rollout.md) · [Projektstatus](../PROJECT_STATE.md) |
| Larm och återställning | Fyra produktionslarm kopplade till SNS. Det separata CloudWatch-provet nådde mottagarens inkorg. Lokal återställning i separat PostgreSQL-kluster bevarade 12 000 profiler, 24 000 sessioner, åtkomstgränser och förseglad period. Hanterad Supabase-återställning är senarelagd som krav för begränsad utrullning. [Larmjournal](../work/2026-11-22-local-actions.md) · [Lokal återställning](r57-postgres-restore.md) · [Hanterad återställning](r57-managed-restore.md) |
| R51 · uthållighet med 12 000 fordon | Kortprovet på `bc67c7f` med delade anslutningspooler passerade. Dygnsprovet startade 23 november kl. 16.07 och stoppades 24 november kl. 12.45 svensk tid efter cirka 20 timmar och 38 minuter. Stopporsaken var `SCRATCH_SPACE_LOW` vid 511 MiB ledigt. Av 1 440 planjobb slutfördes 1 238. Under den körda delen tappades 76 schemalagda läsanrop och 73 telemetriobservationer. Mätaravstämning och städning passerade. Dygnsgrinden är underkänd. [Kapacitetsjournal](capacity-verification.md) |

**Öppet** · Åtgärda lagringsbehov och tapp och kör om dygnsprovet. Godkänn R51–R58 samlat på samma kandidat före breddlansering. Verifiera begränsad företagsutrullning med verklig partnerapp när en finns. Enodestöd, fysisk laddpilot och den hanterade backupövningen ligger på vänt enligt fattade beslut. [Beslut](../DECISIONS.md)

## Hur klart är arbetet?

Den senaste samlade matrisen redovisar **delbevis för 17 av 17** acceptansfall i den reviderade byggordningen och minst en öppen acceptanspunkt per fall. Den bredare masterplanen har separata produktkrav, leveransfaser och auditfynd. Den har ännu ingen verifierad andel på 80 procent. För varje godkännande gäller den miljö, version och belastning som provet utfördes med. [Samlad kravstatus](masterplan-remaining-2026-11-22.md) · [Maskinläsbart kravregister](masterplan-coverage.json)
