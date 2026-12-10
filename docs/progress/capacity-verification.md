# Kapacitetsprov R51–R58

[Lastprofil v1](capacity-profile.v1.json) versionshanterar planens krav på minst 12 000 registrerade och aktiverade fordon och de föreslagna dimensioneringsvärdena från 22 november 2026. Föreslagna värden behöver jämföras med flottmix, pilotevidens och avtalade kvoter. Versionshantera varje justering med underlag och beslutsfattare.

## Lokalt testunderlag

Kör från reporoten. Samma kommando ger samma syntetiska JSONL-rader vid samma profilversion.

```sh
node scripts/quality/capacity-profile.mjs --check
node --test scripts/quality/capacity-profile.test.mjs
node scripts/quality/capacity-profile.mjs quick vehicles > /tmp/flexexa-quick-vehicles.jsonl
node scripts/quality/capacity-profile.mjs distributed principals > /tmp/flexexa-distributed-principals.jsonl
node scripts/quality/capacity-profile.mjs concentrated sessions | wc -l
```

Alla tre datamängderna kan genereras för `distributed`, `concentrated` och `quick`. De två fulla scenarierna har 12 000 fordon, 84 laddplatser av varierande storlek, två simulerade leverantörs-ID:n, privata och företagsägda relationer, 3 000 fordon i laddstatus och en förväntad historik om 8 760 000 sessioner över tolv månader per scenario. I det koncentrerade scenariot har ett företag samtliga fordon och två separata kontrollföretag har olika licenser och testroller. Snabbprovet har 1 000 fordon. Sessionsraderna är strömmande och innehåller Wh, ören, ursprunglig period och sent mottagna CDR-exempel med kreditbelopp.

Fixture-ID:n och roller är logiska testvärden. Läs in dem via en testadapter som skapar vanliga auth-roller, relationer och mandat i tilltänkt lastmiljö. Varje scenario återanvänder syntetiska fordons-ID:n och ska laddas i en egen eller återställd datamängd. Sätt verkliga effekt- och fasgränser per testplats, registrera pågående sessioner och kör den faktiska webb-, mobil-, API- och kötrafiken. Ett sessionsbelopp i fixture är syntetiskt ingångsunderlag. Det oberoende ekonomifacit som används i R55 beräknas från indata, avtal och händelser i det faktiska provet.

## Lokalt HTTP-prov med PostgreSQL

Verifikationsskriptet startar en ny loopback-bunden PostgreSQL-instans per scenario och kör samtliga SQL-migreringar från vald checkout av `charging-subscription`. Det använder checkoutens låsta Node-beroenden och Python från arbetarmiljön med paketen i `workers/fleet-planner/requirements.txt`. Kör som en vanlig lokal användare.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --seconds 5
```

Skriptet anropar det ordinarie autentiserade HTTP-API:t med `SupabaseAuth`. En lokal svarsstub för `/auth/v1/user` accepterar enbart de syntetiska testtoken som skriptet skapar. API:t använder riktiga approller och PostgreSQL:s radbehörighet. Körningen skapar 12 000 fordon och två kontrollfordon, traverserar samtliga 120 sidor och jämför med den befintliga listan i vardera fördelningen. Under fordonsläsning köas planering för hela flottan, och en förares ena tilldelning återkallas via HTTP medan den andra förblir läsbar. Kontrollerna omfattar dessutom korsade konton och pekare, obehörig planering, idempotent omförsök och ersättning av ett äldre jobb. Den verkliga arbetaren kör den pinnade lösaren och resultatet läses via samma konto-API.

Varje mätintervall testar första sidan med 100 fordon för ägar- och ekonomiroller. Standardläget schemalägger fem sekunder vardera vid 100 och 300 anrop/s. Normalintervallet delar resurser med planeringen och återkallelsen. Mätningen räknar från schemalagd begäran till läst svar, inklusive klientens lokala väntan och JSON-avkodning. Utdata inkluderar statuskoder, tappade testanrop, observerad tid, p95/p99, avstämda resursantal och om det korta mätintervallet nådde föreslagna gränser. Kör `--legacy-list` för att mäta den befintliga opaginerade listvägen. Den har fortsatt stöd för klientanrop utan queryparametrar.

Den 22 november 2026 kördes provet mot `charging-subscription` vid `5fd99f4922d1c3b4361420c755d034549719ee96` med PostgreSQL 18.6, Node 24.19.0, NumPy 2.5.4 och OR-Tools 9.15.6755. Samtliga 37 migrationsfiler spelades upp i båda klustren. Det blev totalt 4 000 lyckade listanrop utan oväntade fel, tappade anrop eller främmande fordonsrader. Traversering av 120 sidor i varje fördelning gav samma fordon i samma ordning som den befintliga listan.

| Fördelning | 100 anrop/s p95 / p99 | 300 anrop/s p95 / p99 | Beständig mottagning p95 för planjobb | Arbetarens tid för hela flottan |
| --- | --- | --- | --- | --- |
| 12 företag | 68,9 / 174,2 ms | 6,1 / 14,4 ms | 292,5 ms över 12 första jobb | 2,323 s över 12 jobb efter ersättning av det första |
| Ett företag | 37,2 / 79,7 ms | 8,5 / 45,2 ms | 139,8 ms för ett första jobb | 1,353 s för ett jobb efter ersättning av det första |

En tidigare integrerad körning på `986d990` pågick samtidigt som andra verifieringar i samma miljö. Det fördelade scenariot hade p95 över 4,9 sekunder i båda mätintervallen och testklienten nådde taket på 400 samtidiga anrop. Det koncentrerade scenariot hade p95 på 1 430,1 respektive 601,3 ms. Båda avstämningarna av fordonsåtkomst och planjobb passerade. Skillnaden mellan körningarna gör att driftens mätgränser behöver bedömas i en separat, reproducerbar lastmiljö.

En separat sekund per belastningsnivå med `--legacy-list` visade att opaginerad listning överskred 500 ms p95 i båda fördelningarna redan vid 100 schemalagda anrop/s. Vid 300 anrop/s i det koncentrerade scenariot svarade 199 av 300 anrop med HTTP 500. Företagsvyer som ska användas för stora flottor behöver den avgränsade listvägen.

Det lokala provet täcker delar av R51, R52 och R56. Återstående miljöprov omfattar full historik, fysisk laddning, klientbyggen och deras cache, betalnings- och webhooktrafik, beroendekvoter, fasgränser, driftens resursprofil och hela tidsprofilen för lasttest.

### Blandad lokal läsning och behörighetsgränser

`--mixed-routes` kör de ordinarie HTTP-vägarna med en fast blandning av fall. Provet använder första och mittersta fordonssidan, registreringssökning med matchande och icke-matchande verifieringsfilter, produktåtkomst och ekonomibehörig läsning av företagets egna order. Partnerspåret registrerar en testintegration och skapar riktiga medgivanden via API för 36 syntetiska privata konton. Varje sådant konto har en delad och en privat bil. Partnerns svar stäms av mot exakt den delade bilen. De 72 extra testbilarna tillhör behörighetsprovet utöver de 12 000 flottfordonen.

De avsiktliga nekandena omfattar ett främmande konto, en pekare för ett annat konto, förarens försök att läsa ekonomi, avsaknad partneridentitet, ett delat åtkomstbevis utanför partnerkontraktet och en obehörig plattformsadministrativ översikt. Det ordinarie statusanropet för plattformsroll verifierar att den vanliga användaren saknar administratörsrollen.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --seconds 1 --mixed-routes --telemetry --skip-reconnect
```

Resultatet redovisar schemalagda anrop, roll, statuskoder, väntade utfall, tapp och avvikelser per fall. P95, p99 och andelen oväntade utfall gäller de giltiga läsvägarna, med schemalagda anrop till respektive väg som nämnare för felfrekvensen. Avsiktliga nekanden redovisas med väntad status och felkod i egna fall. En framgång på en spärrad väg eller en lyckad läsning med oväntat innehåll ger felkod från provet efter att resultaten har skrivits ut. Använd fas- och varaktighetsflaggorna nedan för längre lokala mätningar av samma blandning.

På laddbackenden `e8a63803060019348eae2644cbb8f094dfcd70a0` kördes fem sekunder vardera vid 100 och 300 anrop/s i båda fördelningarna. Provet gav 4 000 av 4 000 väntade HTTP-utfall, inklusive 1 032 exakta nekanden, och inga otillåtna eller oväntade svar. Samtliga sju giltiga vägar klarade svarstidsgränsen vid 100 anrop/s.

| Femsekunderstopp vid 300 anrop/s och 600 simulatorobservationer/s | Ett företag | 12 företag |
| --- | --- | --- |
| Svarstid | Sju av sju läsvägar klarade p95-målet. Sökning hade högst p95 med 103,4 ms. | Samtliga sju läsvägar överskred p95-målet. P95 var 1 256,1–1 665,1 ms, högst för partnerläsning. |
| Simulatorobservationer | 3 000 av 3 000 beständiga. | 2 940 av 3 000 beständiga. Schemaläggaren nådde taket för samtidiga testobservationer. |

Ett separat profilerat tresekundersprov med 12 företag på `dd53cb20e8cb721ad7a7f651c6fef994fbff4a27` gav 900 väntade HTTP-utfall av 900 och 1 800 beständiga observationer av 1 800. Sökningens HTTP-p95 var 405,5 ms. Sökfrågan hade 8,17 ms p95 inklusive SQL-rundtur och söktjänstens poolväntan var 183,3 ms p95. Partnerlistan hade 556,1 ms HTTP-p95, 187,5 ms för poolväntan och 2,56 ms för transaktionslåset. I detta prov var anslutningsväntan större än själva sökfrågan och partnerns låsväntan.

För en lokal jämförelse med samma totala anslutningsbudget, kör `--scenario distributed --phase peak --peak-seconds 5 --telemetry --mixed-routes --profile-http` först med gemensam pool och därefter med `--split-pools`. Delningen reserverar sex anslutningar för API:t och fyra för de schemalagda simulatorobservationerna. HTTP-vägarna och den direkta uppdateringen i API:t fortsätter att använda API-poolen. JSONL visar konfigurationen i `connectionPools` och profileringen redovisar väntan per pool och per kodväg.

Fyra femsekundersprov på samma laddrevision `dd53cb2` gav vardera 1 500 av 1 500 väntade HTTP-utfall och 3 000 av 3 000 beständiga simulatorobservationer. Samtliga läsvägar nådde p95-målet i dessa körningar.

| Körordning | P95 sökning | P95 partnerlista | P95 poolväntan | P95 beständigt skuggvärde |
| --- | --- | --- | --- | --- |
| 1. Gemensam pool | 43,1 ms | 53,2 ms | 8,02 ms gemensam | 12,9 ms |
| 2. Delad 6/4 | 124,2 ms | 148,2 ms | 40,08 ms API, 15,49 ms telemetri | 21,7 ms |
| 3. Delad 6/4 | 39,1 ms | 48,3 ms | 5,53 ms API, 0,03 ms telemetri | 5,6 ms |
| 4. Gemensam pool | 25,3 ms | 23,9 ms | 0,05 ms gemensam | 5,2 ms |

Svarstiden varierade mellan körningarna. Delningen 6/4 gav ingen uppmätt fördel för dessa vägar med den lokala lasten och den fasta budgeten.

Detta är ett avgränsat blandprov av HTTP-kontrakt, behörighet och lokal samtidighet. Driftlik belastning med hela produktmixen och längre uthållighet återstår för R51 och R56.

#### Tiominutersprov av blandade läsvägar

Det fördelade provet kördes på `dd53cb20e8cb721ad7a7f651c6fef994fbff4a27` och det koncentrerade på `132c05e61899f2aacbd07b522577bc2779a11d4d`. Båda använde 43 migrationer i PostgreSQL 18.6, 12 000 flottfordon, 36 privata behörighetskontroller och en gemensam pool på tio anslutningar. Kommandot använde `--phase peak --peak-seconds 600 --mixed-routes --telemetry --metered-observations` med respektive `--scenario distributed` eller `--scenario concentrated`. Alla 180 000 anrop per körning vid 300/s gav väntat utfall, inklusive 46 956 avsiktliga nekanden per körning. Inga anrop föll bort och samtliga svar passerade kontrollerna för roll och kontoinnehåll.

| Läsväg | Anrop per körning | p95 / p99 · tolv företag | p95 / p99 · ett företag |
| --- | ---: | ---: | ---: |
| Första fordonssidan | 31 306 | 7,9 / 21,4 ms | 9,1 / 24,4 ms |
| Senare fordonssida | 31 304 | 11,7 / 27,0 ms | 9,8 / 25,8 ms |
| Filtrerad fordonssökning | 23 478 | 12,7 / 28,8 ms | 52,3 / 66,9 ms |
| Produktbehörighet | 15 652 | 9,0 / 25,2 ms | 14,1 / 27,7 ms |
| Orderläsning | 7 826 | 8,4 / 24,1 ms | 15,2 / 29,7 ms |
| Delegerad partnerläsning | 15 652 | 10,0 / 26,9 ms | 20,0 / 38,2 ms |
| Plattformsroll | 7 826 | 5,7 / 17,8 ms | 12,6 / 27,8 ms |

Samtidigt sparades alla 360 000 observationer per körning vid 600/s, med 1,6 ms p95 till beständig status för tolv företag och 3,0 ms för ett företag. Båda körningarna matchade 12 000 aktuella värden och 360 003 historikrader, varav 90 003 med mätarepok. Mätningen gäller den lokala mixen av HTTP-läsningar och simulatortelemetri. Samtidig faktura-, klient- och verklig leverantörstrafik samt hela uthållighetsprovet återstår.

### Förutsättningar för ett långt lokalt prov

`--phase endurance` kör samma blandning av HTTP-läsningar och simulatorobservationer med normalraterna 100 anrop och 230 observationer per sekund. Ange fördelning och antal sekunder uttryckligen, med högst 86 400 sekunder. Denna fas mäter de lokala läsvägarna och simulatorn. Produktens hela uthållighetskrav omfattar dessutom omplanering av hela flottan, planerade avbrott, klienttrafik, ekonomiflöden och leverantörer.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --scenario distributed --phase endurance --endurance-seconds 8 \
  --fixture-token-seconds 5 --telemetry --mixed-routes --metered-observations
```

Långfasen använder histogram med fast minnesåtgång för ungefärliga p95/p99 och räknar alla observerade utfall separat. Kortfaserna behåller sina exakta percentiler. Skuggvärdena stäms av per fordon och den växande råhistoriken kontrolleras med antal och summor per konto. JSONL anger planerade och faktiskt schemalagda anrop, räknar eventuella klippta mätvärden och anger om hela schemat avslutades. Ruttgränser och avstämningar bedöms från sina respektive fält.

När testtoken förnyas behålls sessions-ID, OAuth-klient och ursprunglig inloggningstid. Identitetsstubben behåller högst två testtoken per session så att ett pågående anrop kan slutföras under förnyelsen. Medgivandet gäller hela den valda fasen med marginal. Använd `--fixture-token-seconds 5` för att prova flera förnyelser under ett kort prov. Standardvärdet är en timme. Autentiseringsflödet använder den ordinarie API-verifieraren med en lokal syntetisk identitetsrespons.

En dag vid 230 observationer/s schemalägger 19 872 000 observationer plus förkontroller. Ange `--scratch-dir` till en lokal testdisk som rymmer telemetritabell och index, WAL, övriga relationer, temporärt avstämningsutrymme och eventuell bygglast. Provet kontrollerar disken före schemaläggning och därefter var femtonde sekund. Det stoppar ny schemaläggning vid 512 MiB plus det största observerade utrymmesfallet mellan två avläsningar. Redan pågående anrop får gå klart. Ett avbrutet schema ger exitkod 2 efter avstämning. Ett nytt, större utrymmesfall mellan avläsningar kan fortfarande passera stoppreserven.

F-01 använder ett slutfört eller utrymmesstoppat uthållighetsprov med `telemetryRelationBytes` och avstämd historik. Långprovet på `bc67c7f` kalibrerar den lägsta räknade storleken per observation. Förkontrollen lägger till den större av uppmätt övrig förbrukning och budgeten för WAL och andra relationer. Reserven för temporära avstämningsfiler och eventuell parallell bygglast adderas separat. Körningen rapporterar databasens filstorlek, WAL-storlek vid slutavläsning och databasens kumulativa temporära skrivningar. De två sistnämnda måtten är en punktmätning respektive en ackumulerad mängd.

```sh
node scripts/quality/capacity-storage.mjs \
  --sample /path/to/endurance.jsonl --budget /path/to/storage-budget.json --scratch-dir /path/to/scratch
```

Budgetfilen anger `walMiB`, `temporaryMiB`, `otherRelationsMiB` och `parallelBuildMiB` i MiB. Ange noll för `parallelBuildMiB` när byggjobb använder annan volym. För äldre prover anger `sampleStartingFreeMiB` det lediga utrymmet verifierat i det provets förkontroll. Exitkod 2 betyder att prognosen och stoppreserven behöver större volym. Även den nya prognosen ska kontrolleras mot observerad WAL- och temporär användning för den valda miljön. Fullt dygn kräver samma budget och mätunderlag i lastverktyget, som gör egen förkontroll före start av PostgreSQL.

Åttasekundersprovet på laddrevision `119a50fb7f8fcded7752b5216bf62a4abede57bb` gav 800 av 800 väntade HTTP-utfall och 1 840 av 1 840 beständiga observationer. Alla 1 843 historikrader stämdes av, varav 463 med mätarepok. Provet gjorde 172 tokenförnyelser med 140 skapade syntetiska sessioner, 130 använda och lagrade sessionsposter samt 230 kvarhållna token. Telemetritabellen med index upptog 712 704 byte vid slutet av körningen. Tre enhetstester verifierade förnyelse, latensräkning och avbruten schemaläggning vid otillgänglig testdisk. Hela dygnsprovet återstår.

Tvåminutersprovet på `1bfc939` körde 12 000 fordon fördelade på tolv företag, 44 migrationer i PostgreSQL 18.6 samt `--roaming-cost-routes --metered-observations --fixture-token-seconds 15`. Samtliga 12 000 HTTP-anrop och 27 600 telemetriobservationer gav väntat utfall. Periodlistan och detaljvyn hade vardera 461 godkända ekonomianrop med rätt data från alla tolv företag. Alla 461 föraranrop nekades. Högsta läs-p95 var 9,0 ms, varav periodlistan hade 6,6 ms och detaljvyn 7,1 ms. Telemetri-p95 var 1,7 ms. Identitetsstubben förnyade 1 204 token och behöll 370 token för 210 skapade syntetiska sessioner med 200 använda sessionsposter i databasen. Tabell och index för simulerad telemetri tog 9 306 112 byte efter körningen. Siffrorna avser den lokala modellen med syntetisk identitet och cirka två minuters normal last.

#### Återkommande planjobb under blandad last

`--endurance-plan-interval-seconds` aktiverar planjobb under uthållighetsfasen. Provet turas om mellan företagen och använder en laddplats med upp till 24 av företagets fordon samt en syntetisk pris- och avresetidsprofil över 96 kvartar. Ett nytt jobb får vänta tills det föregående har behandlats. Minst tre sekunder mellan starter håller även företagets återkommande läsningar inom testidentitetens ordinarie anropsgräns. Intervall som helt hinner passera under ett tidigare jobb registreras som missade.

Provet följer autentiserad mottagning, aktiv köstatus i PostgreSQL, den ordinarie arbetaren med Pythonlösaren och resultatläsning via HTTP. När samma företag får en ny version kontrolleras att det äldre jobbets resultat har spärrats. Varje ny plan stäms av mot tillgängliga kvartar, fordonens effekt- och tidsgränser, platsens totala effektgräns och exakta energimål. Jobben är rådgivande. De genererar inga fysiska laddkommandon.

Lägg till `--endurance-plan-lost-ack` tillsammans med planintervallet för att öva förlorad kvittens efter det första planjobbets commit. En disponibel subprocess med separat begränsad workerinloggning hämtar jobbet, stannar efter att leasen blivit synlig i PostgreSQL och kör sedan den ordinarie lösaren. Provet väntar in det beständiga resultatet, avslutar subprocessen med SIGKILL utan slutkvittens och startar en ny worker. Den nya arbetaren ska finna kön tom. Samma jobb, resultat, leasenyckel och ett försök stäms av mot PostgreSQL och den ordinarie HTTP-vägen. En extra lokal databasanslutning används för den disponibla arbetaren. Ruttgränser, planintervall, lagringsvakt och telemetrirater ligger kvar. Provet täcker omstart efter commit.

`--endurance-plan-lease-takeover` prövar även avbrott före commit i den blandade lasten. När båda flaggorna är på provas avbrott före commit på det andra planjobbet. Provet dödar den första arbetaren efter synlig lease och före lösaren, och kontrollerar att en ny worker väntar så länge leasen gäller. Testet flyttar sedan just den disponibla jobb-leasen bakåt i tiden. En separat worker tar över med ny leasenyckel, sparar resultatet vid exakt försök två och lämnar kön tom. Samma tidsfrister, jobbserie och HTTP-resultat kontrolleras. JSONL redovisar syntetisk utgång och återhämtning i `endurance.planWorkload.leaseTakeover`.

Ett åttasekundersprov med laddrevision `67f2be2` och 12 000 koncentrerade fordon stämde av 1 000 HTTP-anrop, 2 610 telemetriobservationer och alla tre planjobb. 400 observationer kom från återanslutningsvågen. Jobbet med förlorad kvittens låg kvar med ett försök. Det andra jobbet hade exakt två försök efter övertagandet. De tre planerna stämde av 412 200 Wh och inga anrop eller observationer tappades. 22 riktade prov passerade.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --scenario concentrated --phase endurance --endurance-seconds 7 \
  --endurance-plan-interval-seconds 3 --telemetry --mixed-routes \
  --roaming-cost-routes --metered-observations
```

JSONL redovisar mottagning, arbetstid, missade intervall, ersatta jobb och avstämd energi i `endurance.planWorkload`. De extra anropen för planjobben ligger utanför den fasta läsblandningens anropstal. Ofullständiga planintervall ger separat utfall och exitkod 2.

`--endurance-report-interval-seconds` kör företagssidans ordinarie CSV-byggare mot autentiserade HTTP-anrop på samma klocka som läsningar, telemetri och planjobb. Ett företag har 109 frysta poster med rättad historik och en negativ kostnadspost. Varje rapport hämtar minst två sidors underlag och kontrolleras rad för rad mot källan som frystes före den sena rättningen. Samma företags förare och ett annat företags fakturaroll ska båda få 403. `endurance.reportWorkload` redovisar planerade, påbörjade, accepterade och slutförda rapporter, sidantal, avstämda Wh och öre samt nekad åtkomst. Rapporterna körs utöver den fasta HTTP-blandningen. En missad eller felaktig rapport ger exitkod 2.

Ett åttasekunders PostgreSQL-prov på laddrevision `7d5b7a1` med 12 000 koncentrerade fordon stämde av tre rapporter över sex HTTP-sidor, totalt 327 rapporterade rader, 1 093 710 Wh och 56 421 öre exklusive moms. Båda nekade läsningar gav 403. Samma körning slutförde 1 000 HTTP-anrop i den ordinarie blandningen, 2 610 observationer och tre planjobb. Ett tidigare försök slutförde alla rapporter men gav exitkod 2 efter att tre telemetriobservationer inte nådde köbeslut före schemats slut. 23 riktade prov passerade.

På `ec697bf` kördes 120 sekunder med ett planjobb var åttonde sekund, förseglad roamingekonomi, mätarobservationer och testtoken med 15 sekunders giltighet. Alla 15 planjobb slutfördes i tid. De täckte tolv företag, tre ersatta planer, 360 fordonsplaner och 2 061 000 avstämda Wh. P95 var 32,1 ms för mottagning och 146,8 ms för arbetaren. Samtliga 12 000 läsanrop gav förväntad status och nyttolast. Högsta p95 bland de lyckade läsvägarna var 84,4 ms. Alla 27 600 observationer sparades med 29,9 ms i p95, och samtliga 12 000 aktuella telemetrirader stämde mot facit. Provet använde lokal PostgreSQL 18.6, 44 migrationsfiler och syntetisk identitet. Planjobben behandlade 24 fordon åt gången. Planering av hela flottan samtidigt med produktionslik trafik under 24 timmar återstår.

På `fd55bf4` kördes 300 sekunder med alla 12 000 fordon i ett företag och ett planjobb var tionde sekund. Samtliga 30 planjobb slutfördes, varav 29 ersatte en tidigare plan. De stämdes av över 720 fordonsplaner och 4 122 000 Wh. Inget av de 30 000 läsanropen eller 69 000 telemetriobservationerna tappades eller gav oväntat utfall. Högsta läs-p95 var 135,3 ms och telemetri-p95 var 30,1 ms. Planmottagningens p95 var 50,3 ms och arbetarens p95 var 178,7 ms. Körningen omfattade 46 migrationer. Varje enskilt jobb behandlade 24 fordon med syntetisk identitet och prisprofil.

På `7734a72` kördes 600 sekunder med 12 000 fordon fördelade på tolv företag och 50 migrationer. Samtliga 60 000 läsanrop och 138 000 sparade telemetriobservationer gav förväntat utfall utan tapp. Alla 60 planjobb slutfördes, varav 48 ersatte en tidigare plan. De omfattade 1 440 fordonsplaner och 8 244 000 avstämda Wh. Fordonssummeringen gav 2 069 riktiga ekonomisvar. Alla 2 069 anrop från förare och alla 2 069 från främmande ekonomianvändare nekades. Högsta läs-p95 var 112,3 ms och telemetri-p95 var 30,7 ms. Försöket använde syntetiska identiteter, simulator och 24 fordon per planjobb. Full produktmix och dygnsprov i produktionslik miljö återstår.

Sju sekunder på laddrevision `9da6d199220c0bc68d485c165e960284110d455b` gav tre färdiga jobb, två verifierade ersättningar och 412 200 avstämda Wh för 72 fordonsplaner. Samtidigt gav läsblandningen 700 av 700 väntade utfall och simulatorn sparade 1 610 av 1 610 observationer. Detta prov verifierade kö- och resultatflödet för den lilla jobbstorleken. Full flottstorlek per återkommande jobb, provade avbrott, fysisk leverantörstrafik och dygnets blandlast återstår.

#### Frysta roamingkostnader i blandningen

`--roaming-cost-routes` kräver `--mixed-routes` och migrationsfil 054 från laddbackenden. Flaggan lägger till sex anrop per trafikcykel med oförändrad total anropsfrekvens. Ekonomirollen läser periodlistan, första detaljsidan och fordonssummeringen. Provet kontrollerar nekade anrop till detaljsidan och fordonssummeringen som förare samt till fordonssummeringen i ett annat konto som ekonomiroll. Cykeln har 29 platser. De tidigare proven med ekonomiläsning använde 26 platser. Vanlig `--mixed-routes` använder 23 platser.

Provet importerar 48 kostnadsposter per företag och kopplar två poster vardera till 24 verifierade fordon genom den ordinarie granskningen. En kredit med enbart tokenkoppling ska redovisas som oallokerad. Provet förseglar månaden och en mindre föregående period i tillfällig PostgreSQL. Efter stängningen ändras en fordonskoppling och en underlagsrevision. Kontrollerna jämför den låsta perioden, detaljens ursprungliga revision, fordonens exakta antal, Wh och ören samt den oallokerade krediten med facit från importen. Fordonssummeringen läses med två sidor om 12 fordon och kontrollerar båda sidmarkörerna. JSONL redovisar förväntade utfall, roll och antalet företag vars underlag matchade, separat per roamingväg.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --scenario distributed --phase endurance --endurance-seconds 4 \
  --telemetry --mixed-routes --roaming-cost-routes
```

Fyrasekundersprovet på laddrevision `1bfc939affb939de1476a92a7086b4d39075fe66` gav 400 av 400 väntade HTTP-utfall och 920 av 920 beständiga telemetriobservationer. Periodlistan och detaljsidan gav vardera 15 av 15 korrekta svar över alla tolv företag. Alla 15 anrop som förare nekades med `403 FORBIDDEN`. Underlaget omfattade 24 frysta perioder med sammanlagt 36 dokument och tolv efterhandsrevisioner.

Två korta prov på `40156b2` använde PostgreSQL 18.6, 49 migrationsfiler, syntetisk inloggning och `--metered-observations`. Varje prov omfattade 12 000 flottfordon. Samtliga anrop gav väntad status och nyttolast och alla telemetriobservationer sparades och stämdes av.

| Fördelning | Provtid | HTTP | Telemetri | Kostnadsposter med verifierad fordonskoppling | Fordonssummering | Nekade anrop per kontroll |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Tolv företag | 20 s | 2 000 | 4 600 | 576 | 69 korrekta, p95 152,4 ms | 69 |
| Ett företag | 10 s | 1 000 | 2 300 | 48 | 34 korrekta, p95 26,4 ms | 34 |

Båda kontrollerna för fordonssummeringen gav exakta `403 FORBIDDEN` för förare och ekonomiroll som läste ett annat konto. När flottan fördelades över tolv företag riktades den andra kontrollen mot en förseglad period i ett annat företag. P95 beskriver dessa korta körningar med delade lokala resurser.

## Lokalt telemetriprov R53

Lägg till `--telemetry` för att prova den befintliga simulatoradaptern, arbetarrollen och uppdateringen av aktuell status i båda fordonsfördelningarna. Samma loopback-server används för autentiserad uppdatering och HTTP-läsning. Använd `--telemetry --skip-reconnect` för ett kort utvecklingsprov.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --seconds 5 --telemetry
```

Provet matar syntetiska avläsningar genom den befintliga adaptervalideringen och den riktiga statusuppdateringen i PostgreSQL. Det kör 230 schemalagda avläsningar/s tillsammans med listning, planjobb och återkallelse, följt av 600/s tillsammans med sidvis fordonsläsning. Återanslutningsvågen omfattar ytterligare 12 000 avläsningar under en minut ovanpå 230/s. Den avgränsade toppens längd styrs av `--seconds`. Återanslutningsvågen har en fast minut enligt [lastprofilen](capacity-profile.v1.json).

Välj `--scenario concentrated` för alla 12 000 fordon i ett företag eller `--scenario distributed` för 12 företag. Välj `--phase normal`, `--phase peak` eller `--phase reconnect` för en enskild fas. Med `--peak-seconds 600` kör toppfasen de föreskrivna tio minuterna med den paginerade fordonslistan och syntetiska telemetriobservationer. Toppfasen använder samma utrymmesgräns som uthållighetsprovet och redovisar utfallet i `peak.storage`. Kör belastningsprovet utan annan pågående lokal CPU-belastning. HTTP-server, databas och lastgenerator delar resurser i den lokala miljön.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /workspace/charging-subscription \
  --python /path/to/fleet-venv/bin/python \
  --scenario concentrated --phase peak --peak-seconds 600 --telemetry
```

Med `--metered-observations` har 3 000 av fordonen mätkapaciteten `read_energy` och en egen stabil mätarepok. Det fyller även det partiella indexet för mätarhistoriken. Provet jämför historikens antal rader med mätarepoker och kontrollerar epoken i skuggstatus och API-läsning. Grundläget använder syntetiska observationer där mätarepoken saknar värde.

HTTP-provet verifierar att en identisk version kan upprepas, att en sen version och en motsägande upprepning avvisas och att en felaktig leverantörsidentitet aldrig skrivs. Förare och främmande konton saknar åtkomst. Därefter stämmer provet av sista version, mättidpunkt och lagrade kumulativa Wh mot skickade avläsningar per fordon, samt läser tillbaka den senast lagrade statusen via konto-API:t. Telemetritiden mäts från schemalagd avläsning till beständigt skuggvärde. En fullständigt genomförd körning återger slutresultat för båda fördelningarna i JSONL.

Den 22 november 2026 kördes båda fördelningarna mot `charging-subscription` vid `4cfcfcf8bf49428f4ab33ee31e28f1634b7c09bf` på PostgreSQL 18.6 och Node 24.19.0. Alla 29 950 schemalagda avläsningar per fördelning skrevs utan fel eller tapp, inklusive 13 800 normala avläsningar och 12 000 återanslutningar i minutprovet. Samtliga 12 000 skuggvärden per fördelning och den kumulativa mätarsumman 2 384 225 619 Wh matchade syntetiskt facit. Tabellen visar p95 från planerad avläsning till beständigt skuggvärde.

| Fördelning | 230 avläsningar/s + blandad last | 600 avläsningar/s + 300 listanrop/s | 12 000 återanslutningar + 230 avläsningar/s |
| --- | --- | --- | --- |
| 12 företag | 13,3 ms | 6,5 ms | 1,5 ms |
| Ett företag | 185,5 ms | 470,2 ms | 16,5 ms |

Alla 4 000 anrop till den paginerade fordonslistan lyckades med rätt konto under det korta blandade provet. När samtliga fordon tillhörde ett företag gav 300 listanrop/s samtidigt med 600 avläsningar/s en p95 på 778 ms för fordonslistan. Det överskred den föreslagna R51-gränsen på 500 ms.

Ett uppföljande femsekundersprov i en ledig lokal miljö på `01724850a6daf23e5b63b5d61dab55acfc7373e8` gav 8,5 ms p95 för listan i det koncentrerade scenariot och 8,9 ms i det fördelade. Den första sidans SQL-plan använde `vehicles_account_plate_id_idx` och tog 0,384 ms i ett separat instrumenterat prov. Instrumenteringen mätte 1,90 ms p95 inklusive SQL-rundtur för fordonsfrågan och 1,82 ms väntetid p95 på databasanslutning i listtjänsten. En fordonsläsning gjorde 36 SQL-anrop över två autentiserade transaktioner. Händelseslingans belastning var 62 procent och p95-fördröjningen 10,6 ms. Det lokala uppföljningsprovet återskapade ingen isolerad flaskhals i fordonsfrågan.

Ett instrumenterat tvåsekundersprov på `6147b61472ff34c8ca492537019be24582ec4ace` pågick samtidigt som andra lokala processer. Det koncentrerade scenariot gav 1 341,9 ms p95 för listan. P95 för väntan på anslutning var 667,6 ms i åtkomstkontrollen och 675,5 ms i listtjänsten. Själva fordonsfrågan tog 5,49 ms p95 inklusive rundtur och testklientens schemalagda fördröjning till avsändning var 14,9 ms p95. Händelseslingans belastning var 91,9 procent och 11 av 1 200 telemetriobservationer nådde testets kötak. De höga svarstiderna sammanföll med väntan i den gemensamma poolen på tio anslutningar. Resultatet motiverar isolerad lokal mätning och särskild uppföljning av väntetid och resursfördelning i lastmiljön.

Använd `--profile-http` vid felsökning för intervall, faktisk avsändningsfördröjning, SQL-plan och fasprofiler för kontoåtkomst, fordonsfråga och poolväntan. Varje steg behåller högst 4 096 latensmätningar för percentiler. Antalet anrop och summan av tider omfattar alla anrop. Kör tidsjämförelser med samma instrumenteringsläge.

På revisioner med den simulerade telemetrihistoriken verifierar provet också att den äldre avläsningen sparas, att en identisk upprepning lämnar en rad och att en motsägande upprepning saknas i historiken. Antal, summor och versioner i historiktabellen stäms av per konto. Prov på äldre revisioner visar aktuell skuggstatus med `history.available=false`. Leverantörsingång, avräkning av sessionsenergi och fysisk mätning återstår för R53.

### Tiominuterstopp

På `charging-subscription` vid `46cf79002b628940067c0bd389cd101578a23e7e` spelades 41 migreringar upp på PostgreSQL 18.6. Båda körningarna den 22 november 2026 använde 12 000 fordon, två separata kontrollfordon, den gemensamma poolen med tio anslutningar och testklienten utan SQL-profileraren. Den fördelade körningen använde `--scenario distributed --metered-observations` med samma fas och varaktighet som kommandot ovan.

| Mätning | Ett företag | 12 företag |
| --- | --- | --- |
| Körtid, svensk tid | 12.32–12.42 | 12.44–12.54 |
| Fordon med mätarepok | 0 | 3 000 |
| Fordonslistan vid 300 anrop/s i 600 sekunder | 180 000 av 180 000 med HTTP 200. P95/p99 7,9/28,0 ms. | 180 000 av 180 000 med HTTP 200. P95/p99 8,1/26,7 ms. |
| Telemetri vid 600 observationer/s i 600 sekunder | 360 000 av 360 000 beständiga. P95 1,3 ms till beständigt skuggvärde. | 360 000 av 360 000 beständiga. P95 1,4 ms till beständigt skuggvärde. |
| Aktuell status och historik | 12 000 avstämda värden och 360 003 historikrader. | 12 000 avstämda värden och 360 003 historikrader, varav 90 003 med mätarepok. |

Vardera datamängden matchade 13 500 042 000 syntetiska kumulativa Wh. Samtliga listanrop gällde första sidan med 100 poster. Båda körningarna gav noll tappade anrop, oväntade fel eller främmande fordonsrader. Tre förkontrollrader ingår i historiken. Den sena observationen bevarades, den identiska upprepningen lagrades en gång och den motsägande upprepningen uteslöts.

Detta verifierar ett avgränsat lokalt topprov för sidvis listning och simulatorobservationer. Den lokala poolgränsen på tio används även av `src/main.mjs`. `deploy/lambda.mjs` och `src/energy-api-runtime.mjs` begränsar respektive instans till en anslutning. Instansskalning, TLS över nät och full Supabase-sessionsverifiering ligger utanför den lokala mätningen med en gemensam pool och syntetisk identitetsrespons. Lastmatrisen för samtidiga klienter, driftprofil och fysiska leverantörer återstår.

Det separata omprovet med `--phase reconnect --telemetry --metered-observations` på `d43e30e` verifierade 12 000 återanslutningar och 13 800 ordinarie observationer under en minut per fordonsfördelning. Alla sparades. P95 till beständig status var 1,2 ms med ett företag och 1,5 ms med tolv. Båda körningarna stämde av 12 000 aktuella värden och 25 803 historikrader, inklusive 6 453 mätvärden med mätarepok. Fordonslistan provades före återanslutningen. Själva minutprovet mätte telemetri.

## Provmatris

Den publika webbcheckouten på `37aec07` beskriver det separata flottjobbet i [Energy Wizard-underlaget](../work/2026-11-12-energy-wizard-partner-api.md). Samma underlag anger att det syntetiska 5 000-fordonsprovet av solver har en snävare omfattning än lastprovet. Produktionskontraktet för [de tidigare publika planeringsrutterna](../../public/openapi/energy-planner-v1.json) anger att planering och pris kräver produktåtkomst. Bind följande prov till den aktuella privata API-ingången, stödda klientbyggen och de faktiska bakgrundsjobben innan körning.

| Prov | Körning och mätning | Beroende för godkänd acceptans |
| --- | --- | --- |
| R51 | Kör båda fulla fördelningarna med 100 respektive 300 API-anrop/s i normal- och topplast. Kör laddning, app, portal, partner-API, webhook och ekonomijobb samtidigt. Mät p95, p99 samt andel oväntade fel per kritisk rutt, inklusive behörighet och databas. Kör 24 timmars blandad last. | Isolerad miljö med ordinarie klientvägar, riktig rollmodell, representativ historik och mätning vid API-ingången. |
| R52 | Uppdatera priser och många avresetider, följ alla jobb-ID:n till beständigt mottagande och slutlig flottplan. Sätt en leverantörskvot på ett företag. Kontrollera effekt och fas per plats, giltig planversion och kötid för övriga företag. | Flott-API, databas, arbetare, platsgränser och leverantörssimulator. |
| R53 | Kör 230 händelser/s, en topp på 600/s i tio minuter och en separat minut med 12 000 extra återanslutningar. Mata sena, dubbla och urordnade mätningar. Mät från accepterad händelse till aktuell status och stäm av historik och energi. | Telemetriingång, lagrade mätvärden enligt datakontrakt och avläsbar sessionssummering. |
| R54 | Bryt en leverantör, ge okänd kommandokvittens, återkalla mandat, låt ett kommandos tidsgräns gå ut och starta om en arbetare. Kontrollera avstämning före omkörning, köövertagande, kommandospår och tid till normal köålder efter återställning. | Beständig kö, kvotsimulator, statusavläsning och styrgränser. |
| R55 | Stäng en period under blandad last. Jämför faktura, bilspecifikation, export, ersättning, sen CDR, kredit och webhookåterspelning mot ett oberoende facit i Wh och ören. Mät från komplett verifierat underlag till avslutad fakturaperiod. | Testfakturering, avtal och godkänd isolerad betalnings- och webhookmiljö. |
| R56 | Byt företag och roll samt återkalla ett mandat i aktuell och stödd äldre app. Prova läsning, nedladdning, export, cache, händelser och exekvering av redan köade jobb med vanliga klientroller. Stäm av varje avsiktligt nekad begäran. | Stödda klientbyggen, dokumenterad roll- och mandatmatris, flera företag och riktiga sessionsuppgifter i lastmiljön. |
| R57 | Migrera representativ historik. Stoppa och återuppta bakgrundsfyllning. Mät låsväntan och trafikpåverkan. Återställ databasen och stäm av redan skickade externa effekter innan arbetare återupptas. | Samma databasmotor och relevanta inställningar som drift, återställningsunderlag och isolerade externa mål. |
| R58 | Genomför start, paus och återupptagning samt fånga mätt effekt och slutlig kWh för varje styrväg som ska stödjas. Jämför verklig utrustning, observerad kapacitet, avtalad kvot och planerad volym per leverantör. | Avtalad utrustning, behörigt testmandat, leverantörsmiljö och oberoende mätning. |

## Körbevis

Lagra ett redigerat resultat per prov och scenario med `acceptanceId`, `scenario`, `profileVersion`, `startedAtUtc`, `finishedAtUtc`, `revision`, `clientBuilds`, `environment`, `environmentParity`, `command`, `datasetCounts`, `observations`, `artifactReferences`, `outcome` och `openIssues`. Ange om miljön är lokal, simulerad, leverantörstest, driftsatt test eller fysisk pilot. Spara kvot, köålder per jobbtyp och leverantör, databasens låsväntan och anslutningsbelastning, leverantörsanrop, kostnad per aktiv bil, spårade differenser samt relevanta korrelations-ID:n utan verkliga kund- eller fordonsuppgifter.

För R51 jämförs normal- och topplast separat per rutt. Räkna oväntade fel och timeout bland giltiga anrop. Redovisa avsiktliga nekanden och kontrollerade avbrott separat. För jobb skiljs beständigt mottagande, köväntan och resultat från leverantörens kvittens och fysisk effekt. För R53 startar klockan vid mottagen giltig händelse. För R54 startar återhämtningstiden när leverantörsåtkomsten har återställts och fortsatt kvotblockering redovisas separat. För R55 startar tiden vid komplett verifierat underlag. Använd profilens nollgränser för tappade affärshändelser, dubbla verksamhetseffekter, obehörig åtkomst och överskridna platsgränser. Länka provade larm och återställningsförfaranden med uppmätt återställningstid och dataförlust per flöde.

## Status

Den lokala kontrollen verifierar syntetisk testdatagenerering, profilens mål och HTTP-provet ovan. Sex regressionstester passerade med Node 24.19.0. Strömmande generering verifierade 8 760 000 sessionsrader för vardera full fördelning och 730 000 för snabbscenariot. Körbevis för komplett driftlik last, återhämtning, avtalade kvoter och fysisk styrning är öppna. Ansvar för uppföljningen och den integrerade revisionen följer [projektstatus](../PROJECT_STATE.md).

Skill-routing i denna leverans. Repots `verification` och `observability` styr bevis och mätpunkter. Supabase- och PostgreSQL-färdigheterna tillämpas på autentiseringsadaptern, migreringsreplay och radbehörigheter i det lokala HTTP-provet. Webbläsar-, infrastruktur- och driftsättningsfärdigheterna tillämpas i motsvarande klient- och miljöprov.

## Omprov av den koncentrerade fördelningen den 23 november

Ett 60-sekundersprov på laddrevision `5fa53ec` med 51 migreringar hittade ett tidsfel i lastverktyget. En timer kunde släppa en observation före dess beräknade väggklockstid och då avvisade den ordinarie adaptern mätningen som framtida. Första körningen avvisade 2 828 av 13 800 observationer, samtidigt som processen avslutades med status 0. Testverktyget begränsar nu avläsningstiden till faktisk tid vid utskick och returnerar felkod när någon observation saknar beständig lagring.

Omprovet med ett företag och 12 000 fordon gav 6 000 av 6 000 väntade HTTP-svar, alla 13 800 observationer beständigt sparade och alla sex rådgivande planjobb avstämda. Högsta p95 bland lyckade läsvägar var 49,6 ms. Telemetri-p95 var 2,4 ms. Testet kördes lokalt med syntetisk identitet, PostgreSQL 18.6, förseglad roamingekonomi och normalrater på 100 läsanrop respektive 230 observationer per sekund. Den produktionslika dygnskörningen återstår.

### Omprov av periodstängning den 23 november

Det isolerade PostgreSQL-provet på aktuell laddkandidat stängde och exporterade 124 000 syntetiska CDR för 2 000 fordon. Exporten omfattade 620 sidor. Det förseglade underlaget matchade det oberoende facit på 845 981 816 Wh och 213 490 180 öre. En sen post på 3 900 Wh och 75 öre stämdes av separat. Periodstängning med samtidig import tog 2 926 ms och exporten 1 567 ms. Omprovet med 12 000 fordon avbröts när den lokala testdisken blev full. Den disponibla databasen städades. Tidigare fullskalebevis med 744 000 poster avser tidigare revision.

Senare samma dag passerade omprovet på laddrevision `45f8597` med 12 000 fordon och 744 000 syntetiska CDR. Alla 3 720 exportsidor stämdes av mot ett oberoende facit på 5 077 304 000 Wh och 1 281 416 000 öre. Samtidig import stämdes av separat med 3 900 Wh och 75 öre. Stängningen tog 20 766 ms med samtidig import och exporten 13 242 ms i disponibel lokal PostgreSQL 17. Ordinarie klienttrafik, verklig operatörsdata och fakturaleverans ingick inte.


### Ny topplast med fordonssummering och telemetri

På laddrevision `2166d13` kördes toppraten 300 HTTP-anrop och 600 simulatorobservationer per sekund med 12 000 fordon, förseglade roamingkostnader och mätarobservationer. Testverktyget `9a44acb` startade PostgreSQL 18.6 lokalt. Den koncentrerade fördelningen kördes i 600 sekunder med en gemensam pool på tio anslutningar. Av 180 000 schemalagda HTTP-anrop gav 178 953 väntade svar. Av 360 000 observationer lagrades 357 579. Lastgeneratorns tak på 400 pågående operationer gav 1 047 uteblivna HTTP-anrop och 2 421 uteblivna observationer. De anrop som skickades gav väntade statusar och nyttolaster. Samtliga 12 000 aktuella telemetrirader matchade facit för de observationer som lagrades.

Högsta läs-p95 var 1 098,5 ms för partnerrutten. Första fordonssidan gav 747,4 ms och fordonssummeringen gav 811,6 ms mot den föreslagna gränsen på 500 ms. Telemetri-p95 var 368,5 ms för beständigt skrivna observationer. Provet avslutades med kod 2 på grund av utebliven telemetri. Utrymmesvakten löste inte ut och minsta uppmätta lediga utrymme var 3 565 MiB. Kögränsen visar var lastgeneratorn slutade skicka trafik. Provet mätte inte väntetid i databaspoolen eller orsaken till att kön växte.

Två separata minutprov använde samma revisionspar, trafikmix och totalbudget med sex anslutningar för API och fyra för telemetri.

| Fördelning | HTTP med väntat utfall | Beständiga observationer | Högsta läs-p95 | Telemetri-p95 |
| --- | ---: | ---: | ---: | ---: |
| Ett företag | 17 203 av 18 000 | 36 000 av 36 000 | 2 685 ms | 47,5 ms |
| Tolv företag | 18 000 av 18 000 | 36 000 av 36 000 | 251,4 ms | 44,1 ms |

I minutprovet med ett företag nådde 797 anrop lastgeneratorns kötak. De anrop som skickades gav väntade svar, men flera läsvägar låg över gränsen. Verktyget gav först kod 0 eftersom telemetrin och schemaläggningen slutfördes. Det returnerar nu kod 2 även när läsgränsen eller en nekandekontroll fallerar. Ett separat instrumenterat åttasekundersprov med delade pooler bekräftade kod 2 vid 531,3 ms p95 för partnerrutten. Där var API-poolens väntan 153,3 ms p95 och partnerns fordonsfråga 1,4 ms p95 inklusive databasrundtur. Telemetripoolens väntan var 90,9 ms p95. Det visar väntan före SQL i det korta provet. De längre proven saknade den instrumenteringen.

P95 i tabellen räknas från schemalagd avsändning i den lokala lastgeneratorn, inklusive lokal kö och loopback. Driftens API-ingång, nätverk, ordinarie autentisering, samtidiga ekonomijobb och fysiska leverantörer ingick inte. Flottan fördelad över tolv företag klarade den provade minuten. Båda fördelningarna behöver full topptid med samma konfiguration för en jämförbar bedömning.

Vid nästa lokala förkontroll nådde arbetsytan 8 185 MiB ledigt efter städning av äldre återskapbara byggcachefiler. Telemetritabell och stoppreserv uppskattas till sammanlagt 6 933 MiB. Det lämnar 1 252 MiB för WAL, temporära filer och andra relationer. Dygnsprovet behöver bedöma och mäta de delarna separat.

### Färre databasrundor i den koncentrerade topplasten

Laddkandidaten `a7d5047` samlar inställningen av verifierade identitetsuppgifter i ett SQL-anrop. PostgreSQL sätter även principal- och kontokontexten när den läser respektive rad genom ordinarie radbehörighet. För en redan registrerad identitet sparar det fyra SQL-anrop utan konto och sex med konto. Sessionskontroll, identitetslås och behörighetsläsning sker fortfarande vid varje relevant aktörstransaktion. Anropsbegränsningen har en egen transaktion. De inledande `SET LOCAL`-satserna låter rapportläsningar välja isoleringsnivå före första frågan. 22 prov med nativ PostgreSQL, nio prov för periodstängning och operatörsekonomi, sex prov för företagsrapporter samt 125 adapter-, HTTP- och databastester passerade på kandidaten.

De lokala topplastproven använde testverktyget `57426bc`, 12 000 fordon i samma företag, PostgreSQL 18.6, 54 migrationer och en gemensam pool på tio anslutningar. I alla körningar erbjöds 300 blandade HTTP-anrop och 600 simulatorobservationer per sekund. Trafikmixen omfattade verifierade fordonssummor från redan förseglade kostnader.

| Laddrevision | Provtid | HTTP med väntat utfall | Beständiga observationer | Högsta läs-p95 | Telemetri-p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `6ab2e7c`, före ändringen | 60 s | 17 883 av 18 000 | 35 667 av 36 000 | 1 895,5 ms | 626,6 ms |
| `6ab2e7c`, omprov | 60 s | 16 623 av 18 000 | 32 951 av 36 000 | 3 210,1 ms | 1 016,9 ms |
| `a7d5047`, kandidat | 600 s | 179 907 av 180 000 | 359 614 av 360 000 | 62,6 ms | 6,8 ms |

På kandidaten låg alla läs-p95 under 500 ms, med 16,4 ms för första fordonslistan, 30,2 ms för partnerrutten och 33,6 ms för fordonssummeringen. Lastgeneratorn nådde sitt tak på 400 pågående operationer och skickade aldrig 93 av de schemalagda HTTP-anropen och 386 telemetriobservationerna. De anrop som skickades gav väntade statusar och nyttolaster. Inga telemetriskrivningar rapporterade fel och alla 12 000 aktuella fordonsrader stämdes av mot de faktiskt lagrade observationerna. Provet avslutades med kod 2 och dygnsprovet startades inte. Kötaket visar var anrop föll bort. Olika provtider och delade lokala resurser begränsar jämförbarheten. Orsaken till de tillfälliga kötopparna återstår att mäta.

Vid 9 minuter och 30 sekunder tog PostgreSQL:s datakatalog 512 MiB, varav 353 MiB var `pg_wal` och 158 MiB var `base`. Minsta uppmätta lediga utrymme var 7 757 MiB. Det ger en lokal punktmätning av WAL under topplast. Planeringen av dygnsprovet behöver även utrymme för WAL-variation och temporära avstämningsfiler.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /path/to/charging-subscription --python /path/to/fleet-venv/bin/python \
  --scratch-dir /path/to/scratch --scenario concentrated --phase peak --peak-seconds 600 \
  --telemetry --metered-observations --mixed-routes --roaming-cost-routes
```

På den integrerade laddrevisionen `bc67c7f` kördes ett 20-sekunders omprov med samma koncentrerade topp och 12 000 fordon. Det gav 6 000 väntade läsutfall, 12 000 sparade observationer och noll tapp. Lastverktyget redovisar nu kötakstapp per schemalagd minut separat för läsningar och telemetri. Kortprovet verifierade rapportformatet och det integrerade flödet. Det ersätter inte den underkända tiominuterskörningen.

Den efterföljande tiominuterstoppen på `bc67c7f` med testverktyget `f1b9152` använde `--split-pools`, med sex anslutningar för API:t och fyra för telemetrin. Lokal PostgreSQL 18.6 körde 54 migrationer. Alla 180 000 HTTP-anrop gav väntat utfall och alla 360 000 simulatorobservationer sparades. Inget tapp registrerades under någon av de tio minuterna. Lastgeneratorn hade som mest 307 HTTP-anrop och 160 observationer pågående, under respektive tak på 400. Alla 12 000 aktuella fordonsrader stämdes av, inklusive 3 000 mätarfordon.

Högsta läs-p95 var 81,7 ms för fordonssökningen. Första fordonslistan gav 36,8 ms, partnerrutten 54,0 ms och den förseglade fordonssummeringen 52,9 ms. Telemetri-p95 var 6,0 ms. Vid 9 minuter och 39 sekunder tog PostgreSQL:s datakatalog 513 MiB, varav 353 MiB var WAL och 160 MiB var `base`. Minsta lediga utrymme var 7 594 MiB. Provet gav exitkod 0. Det tidigare provet med gemensam pool redovisas ovan och gäller en annan revisionskombination. Poolindelningens enskilda effekt återstår att mäta i jämförbara upprepade prov.

### Det avbrutna lokala dygnsprovet och ny förkontroll

Det tidigare dygnsprovet på `bc67c7f` startade den 23 november 2026 kl. 15:07:46 UTC och stoppade efter 20 h 38 min med 511 MiB ledigt. Schemat nådde 7 426 560 HTTP-anrop och 17 081 088 telemetriobservationer. 76 schemalagda HTTP-anrop och 73 schemalagda observationer nådde lastgeneratorns kötak. 1 238 av 1 440 planjobb slutfördes. Avstämningen verifierade 17 081 018 historikrader inklusive förkontroller och mätte 6 952 026 112 byte för telemetritabellen med index. Den tillfälliga databasen togs bort.

Det mätunderlaget ger en dygnsprognos på 7 714 MiB för telemetritabell och index, jämfört med den tidigare uppskattningen på 6 421 MiB från tiominutersprovet. Avläsningarna från före och under dygnsprovet visar minst 1 117 MiB annan förbrukning. Med 512 MiB i stoppreserv och provbudgeten på 128 MiB för temporär avstämning kräver förkontrollen minst 9 471 MiB vid en disponibel volym utan parallell bygglast. Det tidigare lediga utrymmet på 8 257 MiB underkänns nu. En angiven byggreserv adderas även när den tidigare förbrukningen var större än budgeten för WAL och andra relationer.

```sh
node scripts/quality/capacity-http.mjs \
  --charging /path/to/charging-subscription --python /path/to/fleet-venv/bin/python \
  --scratch-dir /path/to/scratch --scenario concentrated --phase endurance --endurance-seconds 86400 \
  --storage-sample /path/to/endurance.jsonl --storage-budget /path/to/storage-budget.json \
  --endurance-plan-interval-seconds 60 --endurance-report-interval-seconds 60 --fixture-token-seconds 15 \
  --endurance-operator-cdr-interval-seconds 60 \
  --endurance-billing-interval-seconds 60 \
  --endurance-plan-lost-ack --endurance-plan-lease-takeover \
  --telemetry --metered-observations --mixed-routes --roaming-cost-routes --split-pools
```

#### Normal- och topplast inom samma dygn

Dygnsprofilen ersätter normal trafik med 600 sekunders topplast från sekund 43 200. Normaltrafikens 100 HTTP-anrop och 230 telemetriobservationer per sekund växlar till 300 respektive 600 och tillbaka på samma klocka. Det ger 8 760 000 schemalagda HTTP-anrop och 20 094 000 schemalagda telemetriobservationer inom 86 400 sekunder. Planjobb, HTTP och telemetri använder gemensam starttid. Lastverktyget låter tidigare antagna operationer slutföras efter det schemalagda slutet. Händelser som ännu inte nått köbeslut vid slutet räknas som `unreached`.

`endurance.segments` redovisar de tre tidsfönstren och deras rater. `admissionByScheduledMinute` anger absolut minut och lastfas medan `admissionByPhase` summerar planerat, schemalagt, köat, avslutat, tappat och ej nått köbeslut. `droppedByScheduledMinute` summerar hela minuten även när den innehåller båda faserna. HTTP-läsgränsen gäller både samlad trafik och respektive fas i `routeSamplesByPhase`. För ett kort uthållighetsprov kan `--endurance-peak-start-seconds` och `--endurance-peak-seconds` anges tillsammans. Tidigare korta normalprov kan fortsätta köras utan dem.

Dygnsfasen lägger 12 000 återanslutningsobservationer ovanpå normal telemetri under de 60 sekunderna efter toppen. HTTP fortsätter med normal takt, och telemetrin använder samma klocka för ordinarie trafik och återanslutning. Markören `endurance.reconnect` anger start, längd och planerat antal. `admissionByPhase.reconnect` och `committedBySource.reconnect_observation` redovisar återanslutningen separat. Ett kort prov kan välja `--endurance-reconnect-seconds` för en kortare period med samma tillskott på 200 observationer per sekund.

Tillsammans med de tre telemetriförkontrollerna prognostiserar samma kalibrering 20 106 003 historikrader, 7 805 MiB för telemetritabell och index samt minst 9 562 MiB för testvolymen. Stoppreserven och övriga budgetposter är oförändrade.

`--endurance-operator-cdr-interval-seconds` kör den ordinarie arbetarimporten för syntetiska operatörsposter på samma klocka som HTTP, telemetri, planjobb och rapporter. Varje intervall sparar ett original och en rättning, återspelar den försenade originalleveransen och avvisar konflikter för konto, innehåll och version. Sista läsningen stämmer av radantal, aktuella versioner, historik, Wh och signerade belopp per konto. `endurance.operatorCdrWorkload` innehåller schemaläggning, kvittenser, avvisningar och avstämning. Ett fel eller uteblivet intervall ger exitkod 2. Detta är tjänstens CDR-import från granskat underlag. En verklig operatörs webhookleverans kräver en verifierad operatörsadapter och dess transportkontrakt.

Ett åttasekunders PostgreSQL-prov med laddrevision `665b1d8` och 12 000 fördelade fordon stämde av tre CDR på tre konton, sex sparade versioner, tre idempotenta återspelningar och nio avvisningar. De aktuella versionerna summerade till 15 153 Wh och 666 öre exklusive moms. Samma prov slutförde 1 000 ordinarie HTTP-anrop, 2 610 telemetriobservationer, tre planjobb och tre CSV-rapporter. Alla 24 riktade tester passerade.

`--endurance-billing-interval-seconds` lägger till ordinarie Commerce-webhook och betalningsarbetare på samma klocka. Signerade händelser skickas till `POST /webhooks/stripe` på loopback. En egen databasanslutning med ingressrollen får bara infoga i betalningsinkorgen. Arbetaren uppdaterar den disponibla prenumerationen från `past_due` till `paid` och förlänger perioden först när dess syntetiska fakturaunderlag styrker full betalning. Dubbel leverans ger ingen ny behandling. Felaktig signatur och fel miljöläge avvisas före persistens. Slutrapporten `endurance.billingWorkload` stämmer av schemalagda intervall, mottagna och färdiga händelser samt avvisningar mot PostgreSQL. Händelserna och den injicerade leverantörsläsningen är syntetiska och kontaktar inga externa system. Verklig Stripe-leverans, debitering och kreditkörning kräver separata prov.

Ett åttasekundersprov på laddrevision `d16c303` med PostgreSQL 18.6 och 12 000 fördelade fordon slutförde tre betalningsintervall. Sex unika händelser stämdes av i betalningsinkorgen. Tre upprepningar gav ingen ny behandling och två ogiltiga leveranser saknades i inkorgen. 1 000 ordinarie HTTP-anrop, 2 610 observationer, tre planjobb, tre CDR-intervall och tre rapporter stämdes av på samma klocka. Den första körningen avslöjade att orderlistans testfacit saknade den nya syntetiska ordern. Det uppdaterade facit kräver båda kända order-ID:n i rätt ordning. Omprovet gav exitkod 0 och alla 25 riktade tester passerade.

Ett femsekunders lokalt prov på `5c0a3c0` med 12 000 fördelade fordon körde fyra sekunders normaltrafik och en sekund topp. Två av de normala sekunderna innehöll återanslutning. Samtliga 700 HTTP-anrop och 1 920 observationer stämdes av. Det inkluderade 400 återanslutningsobservationer utan tapp, ej nått köbeslut eller skrivfel. Samtliga 1 923 historikrader stämdes av inklusive förkontroller. 21 riktade prov passerade. Körningen täckte den förkortade återanslutningen med samma tilläggstakt.

Fem sekunders PostgreSQL 18.6-prov med verktyg `5f61b9b`, laddrevision `a5f7427` och 12 000 fordon körde en sekund normalt, två sekunder på topp och två sekunder normalt. Alla 900 HTTP-anrop och 1 890 telemetriobservationer stämdes av, och två planjobb slutfördes. Högsta läs-p95 var 20,3 ms i normalfasen och 135,6 ms vid toppen. Inga operationer tappades eller missade schemat. Arton riktade tester passerade. Den nya förkontrollen avvisade `/tmp` med 6 971 MiB ledigt. [Mätdata](../../../scratch/f01-mixed-endurance-results.0W6Zsp/summary.json)

En körd förkontroll med 7 516 MiB ledigt gav kod 2. Testverktyget rapporterade samma prognos och avbröt före start av PostgreSQL. Två separata fyrasekundersprov med nativ PostgreSQL och 12 000 fordon per fördelning gav vardera 400 väntade HTTP-utfall och 920 sparade observationer. PostgreSQL:s storleksmått lästes tillbaka och båda testdatabaserna städades.

Fullt omprov och produktionslik acceptans för driftsatta klienter, fysisk leverantörstrafik, ekonomijobb och webhookåterspelning återstår.

### F-01 · Mottagning och avslut per lastminut

HTTP-provet med blandade rutter och telemetriprovet redovisar nu schemalagda, köade, avslutade och tappade operationer i `admissionByScheduledMinute`. Posterna räknas till minut enligt ursprunglig tidpunkt i lastprofilen. En avslutad operation har lämnat lastgeneratorns kö. Status, svarsinnehåll och beständig lagring kontrolleras fortsatt separat. Varje schemalagd operation ska antingen ha köats eller tappats, och varje köad operation ska avslutas före slutrapporten.

När anrop ligger efter schemat och kön når 400 pågående operationer får händelseslingan en begränsad möjlighet att behandla redan färdiga operationer. En sammanhängande överbelastning får en sådan väntan. Vid fortsatt full kö räknas nya planerade operationer fortfarande som tapp. JSONL redovisar antal sådana väntningar, operationer som kunde köas efter väntan samt längsta tid från planerad tidpunkt till köbeslut. Testet med en avsiktligt full kö bekräftade både att en färdig operation kan frigöra plats och att fortsatt full kö ger ett redovisat tapp.

På `c544bab` användes PostgreSQL 18.6, 57 migrationer, separata pooler på 6 API- och 4 telemetrianslutningar, syntetiska identiteter och 12 000 fordon. Trafiken erbjöd 300 HTTP-anrop och 600 observationer per sekund.

| Fördelning | Provtid | HTTP med väntat utfall | Beständiga observationer | Högsta läs-p95 | Telemetri-p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ett företag | 10 s | 3 000 av 3 000 | 6 000 av 6 000 | 1 067,2 ms | 74,7 ms |
| Tolv företag | 10 s | 3 000 av 3 000 | 6 000 av 6 000 | 74,9 ms | 14,8 ms |
| Ett företag med instrumentering | 8 s | 2 400 av 2 400 | 4 800 av 4 800 | 364,8 ms | 96,8 ms |

Alla tre lokala scheman slutfördes utan tapp eller paus vid kötaket. Det första koncentrerade provet gav kod 2 eftersom lästidsgränsen överskreds trots att alla anrop gav väntade svar. Längsta tid till HTTP-köbeslut var 62,4 ms och antalet pågående HTTP-anrop nådde 237. I det instrumenterade provet tog anskaffning av en API-anslutning 102,0 ms p95. Partnerruttens väntan på anslutning tog 101,0 ms p95 medan dess fordonsfråga tog 1,22 ms p95. Det visar väntan före databasfrågan i just det provet. De olika provtiderna och den delade lokala miljön begränsar jämförelsen. Samtliga tillfälliga databaser togs bort. Nytt tiominutersprov med jämförbara villkor och full dygnslast återstår.

### F-01 · Två lokala poolindelningar med tio anslutningar

`--split-pools` använder fortsatt sex API- och fyra telemetrianslutningar som standard. `--api-pool-connections` fördelar den lokala budgeten på tio anslutningar mellan poolerna. Flaggan gäller lastverktyget. Båda poolerna måste få minst en anslutning.

Fyra separata PostgreSQL 18.6-kluster på laddrevision `c544bab` körde samma instrumenterade 15-sekunderstopp med 12 000 fordon hos ett företag. Ordningen 6+4, 7+3, 7+3, 6+4 gav två prov per konfiguration. Varje prov gav 4 500 av 4 500 väntade HTTP-utfall och 9 000 av 9 000 beständiga observationer. Tapp, felaktiga telemetrirader och kvarvarande testdatabaser var noll.

| Körning | API + telemetri | Högsta HTTP-p95 | Väntan på API-pool p95 | Väntan på telemetripool p95 | Telemetri-p95 | Läsgräns |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| A1 | 6 + 4 | 89,7 ms | 10,48 ms | 0,02 ms | 5,0 ms | Godkänd |
| B1 | 7 + 3 | 644,6 ms | 204,29 ms | 173,16 ms | 186,5 ms | Underkänd |
| B2 | 7 + 3 | 84,0 ms | 9,77 ms | 3,11 ms | 8,6 ms | Godkänd |
| A2 | 6 + 4 | 55,0 ms | 1,59 ms | 0,01 ms | 4,1 ms | Godkänd |

I B1 svarade partnerrutten med 644,6 ms p95. Väntan på anslutning inom partnerrutten hade 211,63 ms p95 och fordonsfrågan 1,58 ms p95. Variationen mellan B1 och B2 begränsar slutsatsen om orsak. Resultaten ger stöd för att behålla 6+4 i lastverktyget före längre jämförbara prov.

Fordonssökningens SQL-rundturer låg på 46,09–60,24 ms p95 i samtliga prov. De 465 sökfrågorna per prov tog sammanlagt 16,18–19,29 sekunder i överlappande frågetid. Sökningen utvärderar `upper(regexp_replace(plate, …))` och fordonsreferensen under kontofiltret. Ett avgränsat nästa prov kan jämföra en lagrad version av samma registreringsnormalisering med dagens uttryck, med bevarad referenssökning, tenantgräns och sidmarkör.

### F-01 · Sekunddiagnostik vid koncentrerad HTTP-topp

`--profile-timeline` kompletterar `--profile-http` för blandad topp med separata pooler. Varje tidsfönster redovisar väntande anslutningar vid provögonblicket, väntetider och innehavstid för poolerna, HTTP-ankomster och avslut per rutt, fördröjning från schema, Node-processens CPU, händelseslinga och GC. När `cpu.stat` finns visas förändringar i Linux-cgroupens CPU-räknare. En separat lokal PostgreSQL-anslutning läser grupperade väntklasser i `pg_stat_activity` ungefär en gång per sekund. Den visar ett ögonblicksurval och kör utanför lastens 6+4 anslutningar. Inga SQL-parametrar eller användaruppgifter ingår i rapporten. HTTP-rader omfattar samtliga avslut, även förväntade nekanden. Tidsvärden knyts till tidsfönstret där operationen slutfördes.

I partnerns fordonsläsning visar `partner-vehicles:pool-wait` väntan på en databasanslutning. `partner-vehicles:identity-lock-exclusive` och `partner-vehicles:identity-lock-shared` visar rundturstiden för exklusiva respektive delade identitetslås. Rundturstiden omfattar eventuell låsväntan och tiden för att skicka frågan och ta emot svaret. Båda ingår även i totalsiffran `partner-vehicles:advisory-lock`.

Samma diagnostik kan aktiveras med `--phase endurance` för körningar upp till 900 sekunder. Lägg till `--profile-http --profile-timeline` till det ordinarie kortprovets kommando och läs `profiling.endurance.timeline`. Tidslinjen räknar förfrågningar som fixturens Auth-server avvisar på grund av känd tokenutgång eller okänd token. Den räknar även HTTP 401 från den första Auth-kontrollen och från kontrollen av partnerbeviset efter kvotkontrollen. Fälten innehåller bara antal per fast felklass eller kontroll. Last, kögränser och acceptanskrav hämtas från samma profiler som för ordinarie prov. Den extra mätningen är ett separat diagnostiskt prov.

```bash
node scripts/quality/capacity-http.mjs \
  --charging /path/to/charging-subscription --python /path/to/python --scratch-dir /path/to/scratch \
  --scenario concentrated --phase peak --peak-seconds 60 --telemetry --metered-observations \
  --mixed-routes --roaming-cost-routes --split-pools --profile-http --profile-timeline
```

Laddrevision `a8705fd` och testverktygets bas `e6ed5f8` kördes med PostgreSQL 18.6, 58 migreringar och 12 000 fordon hos ett företag. Lasten erbjöd 300 HTTP-anrop och 600 simulatorobservationer per sekund. Begäran, resultat och beständig lagring stämde utan tapp i båda försöken.

| Prov | Väntade HTTP-utfall | Beständiga observationer | Högsta HTTP-p95 | API-pool p95 | Telemetri-p95 | Exitkod |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 s | 900 av 900 | 1 800 av 1 800 | 591,6 ms partner | 214,73 ms | 68,9 ms | 2 |
| 60 s | 18 000 av 18 000 | 36 000 av 36 000 | 30,6 ms fordonssökning | 0,02 ms | 3,9 ms | 0 |

I det korta provets första sekund väntade 105 API-checkouter vid provögonblicket. Samma sekund tog rate-limit-frågan 2,3 ms p95 och API-poolen 253,0 ms p95. Vid sekund tre visade PostgreSQL fyra av sex API-anslutningar väntande på rådgivande lås. Minutprovet hade som mest 44 väntande API-checkouter vid ett sekundprov. Före sista avslutet var högsta API-p95 per tidsfönster 85,7 ms och högsta partner-p95 per tidsfönster 261,4 ms, båda under de första två sekunderna. I första sekunden mätte Node en maximal händelseslingefördröjning på 71,63 ms. GC:s största enskilda uppmätta paus i minutprovet var 13,85 ms. Ingen cgroup-strypning registrerades i något av proven, och minutprovets 59 PostgreSQL-stickprov visade inga lock-waits. Rapporten lokaliserar den korta latensöverträdelsen till anslutningskön och observerar rådgivande lås, utan att ange vilket aktörslås som orsakade kön eller vad som startade belastningsspiken.

Klustren stängdes och städades. Minst 6 950 MiB ledigt observerades under minutprovet. Rårapporter och exitkoder finns i `/workspace/scratch/f01-pool-timeline-results.XaLG2I`. Aktiverade lokala färdigheter var investigation-mode, observability, verification och Supabase PostgreSQL-rådgivning. Supabase drift, Vercel, webbläsare och fysisk utrustning låg utanför det lokala provet.

Ett separat disponibelt PostgreSQL-prov på samma laddrevision höll ett delat rådgivande lås på den syntetiska partneridentitetens exakta nyckel. Sex samtidiga riktiga fordonsläsningar för sex privata konton tog alla sex API-anslutningar och väntade på samma blockerare enligt `pg_blocking_pids`. När den avsiktliga blockeringen släpptes gav samtliga sex rätt kontospecifika fordon. Efter `Service.revokeSession` gav nästa anrop 401 med `SESSION_REVOKED`. Provet visar hur partnerns exklusiva identitetslås kan binda hela poolen under överlappning. Blockeringen var avsiktlig, och provet fastställer därför inte hur ofta samma förlopp inträffar spontant. Reproduceraren och utfallet ligger i samma artefaktkatalog under `partner-lock-rehearsal.*`.

Den lokala laddkandidaten `b61459f` använder delat lås bara när partnerns proof-anslutning verifierar en redan etablerad identitet. Alla vanliga aktörsvägar, inklusive sessionsåterkallelse och ny identitet, behåller exklusivt lås på samma nyckel. Kandidatens nativeprov fick sex av sex kontospecifika 200-svar medan samma delade lås var kvar. En exklusiv återkallning blockerade en samtidig proof-kontroll. När skrivningen blev beständig fick det väntande anropet 401. Även den ordinarie återkallningstjänsten gav 401 för nästa kontroll i en separat session. Okänd partneridentitet nekades utan att en ny identitet skapades. Fyra nativeprov för identitet och session samt båda ordinarie partnerflöden passerade. Kandidaten ligger i en separat lokal arbetsyta.

Kandidatens separata 60-sekundersprov använde samma trafik, 12 000 koncentrerade fordon och 6+4 anslutningar. Alla 18 000 HTTP-anrop fick väntade utfall, alla 36 000 observationer lagrades och exitkoden var 0. Jämfört med grundprovets 60 sekunder gick partner-p95 från 23,1 till 19,6 ms och största partner-p95 per tidsfönster från 261,4 till 105,9 ms. Största API-anslutningsväntan p95 per tidsfönster gick från 85,7 till 29,8 ms. PostgreSQL tog 60 stickprov och visade en rådgivande väntan för en anslutning. Ett par jämförbara minutprov visar beteendet under dessa körningar. Den kontrollerade låsrepetitionen visar den specifika mekanismen. Längre upprepade prov och driftacceptans återstår. Samtliga kluster togs bort och minsta lediga lagring var 6 950 MiB.

### F-01 · Fem minuters koncentrerad topp

Två körningar använde laddkällan `a5f7427` inklusive fordonsmigrering 063, Flexexas testverktyg `7adb908`, nativ PostgreSQL 18.6 och 12 000 fordon hos ett syntetiskt företag. Båda körde 300 sekunder med samma trafikflöde och 6+4 anslutningar som ovan. Den andra körningen fick ett ostört lokalt mätfönster. En separat processamplare läste CPU-tid från `/proc` en gång per sekund.

| Prov | Väntade HTTP-utfall | Beständiga observationer | Schemalagda tapp HTTP / telemetri | Högsta läs-p95 | Exitkod |
| --- | ---: | ---: | ---: | ---: | ---: |
| Första körningen | 89 692 av 90 000 | 179 721 av 180 000 | 308 / 279 | 114,2 ms | 2 |
| Kontrollerad omkörning | 90 000 av 90 000 | 180 000 av 180 000 | 0 / 0 | 22,8 ms | 0 |

I första körningen blev alla accepterade operationer rätt avstämda. Samtliga tapp inträffade första minuten. CPU-strypning föregick kötopparna i båda poolerna runt sekund 33–34. Alla tio cgroup-perioder under den hårdast belastade sekunden var strypta. Högsta uppmätta API-väntan vid ett stickprov var 393 och motsvarande telemetrivärde 313. PostgreSQL-stickproven visade inga blockerande lås i det fönstret. Det finns ingen per-processmätning som avgör vad som orsakade CPU-toppen.

Omkörningen hade noll strypta perioder, läs-p99 på högst 39,0 ms och telemetri-p95 på 2,2 ms. API-p95 per sekund nådde som mest 34,7 ms och högsta API-väntan i stickproven var sju. Över 299 hela sekundfönster använde PostgreSQL:s klientprocesser 282,32 CPU-sekunder och den gemensamma Node-processen för API och lastgenerator 151,47 CPU-sekunder. Processamplaren använde 2,24 CPU-sekunder. Omkörningen visar att kandidaten klarar det koncentrerade femminutersprovet under observerade förhållanden. Tappet från första körningen är kvar i resultatet.

Båda tillfälliga klustren, testidentiteterna och arbetsytorna städades. Rådata, exitkoder och kontrollräknade summeringar finns lokalt under `/workspace/scratch/f01-concentrated-300s.eybXN2` och `/workspace/scratch/f01-quiet-concentrated-300s.qkOs00`. Vid detta prov krävde förkontrollen för normalprofilen minst 9 471 MiB på en disponibel testvolym. När värden kontrollerades hade `/tmp` 6 975 MiB och `/workspace` 1 992 MiB. Dygnsprovet återstår.

Lastverktygets källkodshash täcker nu laddtjänstens `src/`, migreringar, paketlås och Python-planerarens källfil och låsfil. Två separat startade PostgreSQL-körningar på samma git-revision gav olika hash när en syntetisk kommentar lades till i testkopians `src/db.mjs`. Båda lastkörningarna passerade och arbetskopian städades. Äldre hashvärden gäller den tidigare, snävare filuppsättningen. Testbevis finns lokalt i `/workspace/scratch/f01-source-fingerprint.HXbSzB`. [Lastverktyg](../../scripts/quality/capacity-http.mjs)

Samma laddrevision med den nya källkodshashen körde också en 60-sekunderstopp med 12 000 fordon fördelade på tolv företag. Alla 18 000 HTTP-anrop över 19 ruttscenarier gav väntade utfall och alla 36 000 observationer lagrades. Största läs-p95 var 12,0 ms och största läs-p99 29,9 ms. Telemetri-p95 var 1,8 ms. Tapp och felaktiga telemetrirader var noll. Testklustret och arbetskopian städades. Summering och rådata finns lokalt i `/workspace/scratch/f01-distributed-current.ELzfak`.

### F-01 · Lagringsvakt genom slutavstämning

`bf23cdb` håller samma lagringsvakt aktiv genom telemetriavstämning och PostgreSQL:s slutliga storleksavläsning. Slutkontrollen inväntar ett eventuellt pågående mätprov och gör en sista mätning. Ett sent utrymmesstopp eller PostgreSQL:s diskfullsignal registreras i JSON och ger exitkod 2. Ett redan fullföljt schema redovisas som slutfört.

Tre tvåsekundersprov med nativ PostgreSQL och laddrevision `a5f7427` gav vardera 200 väntade HTTP-utfall och 460 beständiga observationer utan avstämningsfel. Normal körning gav exitkod 0. Injicerad sen platsbrist och en injicerad PostgreSQL-diskfullsignal gav exitkod 2 och rätt stopporsaker. Sexton riktade tester passerade. Testklustren städades. Körkommando och summering finns lokalt i `/workspace/scratch/f01-guard-tail-results.dC5gJE`.

Volyminventeringen bekräftade att `/tmp` rymmer 9 004 MiB totalt. `/workspace` hade 1 990 MiB ledigt vid den förkontrollen. Återställningsbara beroendekopior och Docker-data gav ingen verifierad väg till normalprofilens dåvarande krav på 9 471 MiB.

### F-01 · Avbrott före och efter ett sparat planresultat

`8adebf0` körde sex sekunder med 12 000 fordon, normal- och topplast, 1 000 väntade HTTP-utfall, 2 120 beständiga observationer och två planjobb utan tapp. En begränsad worker fick SIGKILL efter commit före slutkvittens. Ersättaren fann kön tom. Samma jobb, resultat och lease-token fanns kvar efter ett försök. Högsta läs-p95 var 42,8 ms. Ett tidigare prov med fungerande workeråterhämtning underkändes av läs-p95 på 1 080,3 ms. Ett injicerat fel efter claim gav exitkod 2 och städade subprocessen. [Mätdata](../../../scratch/f01-worker-ack-results.uGwrW8/summary.json)

`d8c4f84` stoppade en worker efter claim före lösning och commit. Ersättaren fann kön tom medan leasen var giltig. Bara testjobbets lease-tid flyttades bakåt, och nästa worker använde ny token. Ordinarie solver gav ett beständigt resultat på 1 000 Wh. HTTP-replay gav samma jobb-ID, en jobbrad och exakt två försök. Provet använder en syntetisk lease-utgång och mäter ingen återhämtningstid under faktisk dygnslast. [Körkommando](../../../scratch/f01-native-lease-recovery.OSBjqk/README.md)

### F-01 · Tiominutersprov med delad CPU-kvot

Fördelad 600-sekunderstopp på Flexexa `ef9ea68` och laddrepo `add7498` körde samtliga tio schemaminuter och gav exitkod 2. Av 180 000 schemalagda HTTP-anrop gav 120 543 väntat utfall. Av 360 000 schemalagda telemetriobservationer sparades 275 634. Lastgeneratorns kögräns tog 59 457 respektive 84 366 operationer. Samtliga accepterade operationer gav väntat utfall och avstämningen hittade noll felaktiga telemetrirader. Högsta läs-p95 var 7 159,2 ms. Lagringsvakten löste aldrig ut.

CPU-kvoten ströp 4 077 av 6 002 perioder. Samplade processer utanför lastprovet använde 1 207,79 CPU-sekunder, främst Java, Clang och länkning från Androidbygget. De båda schemaminuterna med lägre samtidig CPU-last gav noll schematapp. Ett koncentrerat fyrasekundersprov kom igenom alla anrop och observationer men överskred läsgränsen. För referenserna, körbevis och reproduktion se [provjournal](../../../scratch/f01-current-full-peaks.6ANNix/README.md) · [Mätdata](../../../scratch/f01-current-full-peaks.6ANNix/summary.json).

### F-01 · Två tiominuterstoppar utan parallellt bygge

Omprovet på Flexexa `b57f6fa` och laddrepo `b574ee7` gav exitkod 0 på tolv företag och 12 000 fordon. Alla 180 000 HTTP-anrop gav rätt utfall och samtliga 360 000 schemalagda observationer sparades. Högsta läs-p95 var 10,8 ms och telemetri-p95 2,1 ms. Cgroupen ströp två av 6 003 perioder och synliga externa processer använde 6,45 CPU-sekunder. Minsta lediga utrymme var 822 MiB och det disponibla PostgreSQL-klustret städades. [Rårapport](../../../scratch/f01-quiet-full-peaks.lfb5eK/distributed-600s/peak.jsonl)

Koncentrerad 600-sekunderstopp med samma revisioner och 12 000 fordon hos ett företag gav också exitkod 0. Alla 180 000 HTTP-anrop och 360 000 observationer stämdes av utan tapp eller felrader. Högsta läs-p95 var 20,8 ms på fordonssökningen, med p99 34,1 ms. Telemetri-p95 var 2,6 ms. Cgroupen ströp noll av 6 003 perioder. Minsta lediga utrymme var 822 MiB och det disponibla PostgreSQL-klustret städades. [Rårapport](../../../scratch/f01-quiet-full-peaks.lfb5eK/concentrated-600s/peak.jsonl)

### F-01 · Skalad uthållighet med workeromstart och lagringsmätning

Flexexa `86b3765` och laddrepo `b574ee7` körde 720 sekunder med 12 000 fordon hos ett företag. En femsekunderstopp låg mitt i normaltrafiken, med samma andel topptid som dygnsprofilen. 73 000 HTTP-anrop och 167 450 telemetriobservationer stämdes av utan tapp eller felrader. Alla tolv planjobb slutfördes, inklusive planjobbet som tappade worker-kvittensen efter commit. Högsta läs-p95 för normalfasen och toppen var 16,1 respektive 24,8 ms. Telemetri-p95 var 1,6 ms. Ingen CPU-strypning observerades under 719 hela provsekunder.

Minsta fria utrymme var 1 059 MiB. Som mest observerades 176 MiB WAL. Telemetritabellen med index använde 58 499 072 byte för 167 453 historikrader inklusive tre förkontroller. Det är 349,35 byte per rad i denna körning. Prognosen behöll den historiskt uppmätta nivån på 407,00 byte för hela dygnets lagringsbudget och gav fortsatt 9 557 MiB. Den tillgängliga testvolymen underkändes i dygnsförkontrollen. [Rårapport](../../../scratch/f01-storage-calibration-720s.L0xuI0/peak.jsonl)

En ny läsning med samma 720-sekunderskalibrering projicerade 20 094 003 historikrader och krävde 9 557 MiB. Arbetsytans provvolym hade 832 MiB ledigt och `/tmp` 709 MiB. `/dev/shm` hade 9 003 MiB. Förkontrollen avvisade alla tre kandidaterna. De 14 lokala proven för lastprofil, lagringsvakt och utebliven kvittens passerade. [Kalibrering](../../../scratch/f01-storage-calibration-720s.L0xuI0/calibration-preflight.json) · [Lagringsvaktens prov](../../scripts/quality/capacity-endurance.test.mjs)

### F-08 · Avstämning av indexvarningar

Skrivskyddade avläsningar av Supabase Advisor och `pg_constraint`/`pg_index` den 26 november kl. 16.17 UTC jämfördes per schema, tabell och främmande nyckel. Giltigt, färdigt och fullständigt B-träd med FK-kolumnerna först oavsett ordning gav 94 nycklar utan täckning. Advisor gav 89. Tio av katalogens nycklar har bara matchande partiella index och saknas i Advisors varningar. Fyra fullständiga index för `inbox_events`, `outbox_events`, `membership_roles` och `role_permissions` har FK-kolumnerna i motsatt ordning och flaggas av Advisor. Advisor omfattar även en nyckel i `private.flexexa_identity_provisioning_completions` utanför katalogurvalet. Differensen stäms av som `94 − 10 + 4 + 1 = 89`. Ingen schemaändring gjordes. [Advisors indexregel](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys)

Bland de åtta tabellerna med flest observerade mutationer i katalogurvalet hade sandlådans `app_sessions` högst uppskattat radantal, 21. `fleet_plan_jobs` hade uppskattningsvis en rad och 1 874 165 sekventiella sökningar i samma kumulativa statistik. En uppföljning måste mäta frågeplanen för faktiska jobb- och föräldraoperationer vid representativ volym. Katalogräknaren anger varken vilken fråga som valde sekventiell sökning eller dess kostnad.

#### Sessionslistning och återkallelse

PostgreSQL 18.6 spelade upp 59 laddmigreringar och fylldes med 96 153 disponibla sessioner för 12 000 användaridentiteter. Listning och masståterkallelse kördes med effektiva rollen `charging_api` och aktiv RLS. Samtliga listvarianter returnerade samma 100 rader. Provet för främmande nyckel sökte sessionsreferenser för en befintlig användare utan sessioner. Varje tid är lokal SQL-p95. Skrivprovet infogade 1 000 nya sessioner per transaktion och återställde transaktionen efter mätning.

| Kandidat | Lista | Återkallelse | FK-uppslag | Insättning | Nytt index |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tidigare frågor | 164,10 ms | 172,16 ms | 4,05 ms | 7,36 ms | 0 |
| Avgränsad fråga | 8,89 ms | 7,74 ms | 3,30 ms | 7,36 ms | 0 |
| Användare och utfärdare | 0,33 ms | 3,05 ms | 0,004 ms | 9,88 ms | 1,61 MiB |
| Användare, utfärdare och tid | 0,36 ms | 2,63 ms | 0,03 ms | 15,41 ms | 8,77 MiB |
| Endast användare | 0,34 ms | 2,44 ms | 0,02 ms | 10,54 ms | 0,98 MiB |

Migration `065` väljer `(principal_id, issuer)`. Den kan avgränsa båda villkoren och täcker den främmande nyckeln. Den gav nästan samma lästid som det minsta indexet och hade lägst uppmätt insättningstid bland indexkandidaterna i provet. Samma ändring undviker att skriva om redan återkallade sessioner. Nativeprovet verifierar avgränsning till användare och utfärdare, exakt 100 listade rader, bevarad tidigare återkallelsetid och fortsatt åtkomst för den andra användaren. En skrivskyddad Supabase-kontroll bekräftade tvingande RLS och den främmande nyckeln i båda laddschemana. Det nya indexet saknades i båda. Kandidaten behöver avläsning av index, frågeplan och CloudWatch efter utrullning. [Mätdata](../../../scratch/f08-session-index.j5UGZ5/result-candidate-comparison.json) · [Provskript](../../../scratch/f08-session-index.j5UGZ5/benchmark.mjs)

Det ordinarie migreringsskriptet verifierade också uppgraderingen från en journal med de 59 tidigare migrationerna och en redan skapad session. `065` lade till ett giltigt, färdigt index och en journalpost. Sessionen var oförändrad och `migrate --check` gav `ready=true` med tomma listor för väntande, okända och ändrade migrationer. [Körlogg](../../../scratch/flexexa-bridge-verification.EfHsgv/backend-targeted.log)

Supabase journalförde indexet i sandbox som `20261126173017` och i produktion som `20261126174623`. En separat katalogavläsning bekräftade giltigt och redo B-träd med de två förväntade nycklarna och bibehållen tvingande RLS i båda schemana. Produktions-API:t gav 200 med verifierad databashälsa före och efter ändringen samt 401 för oinloggad säkerhetsläsning. Prestandajämförelsen ovan avser den lokala volymen. [Driftverifiering](limited-rollout.md#commerce-sessioner-och-global-utloggning)

En ny Advisor-avläsning gav 87 oindexerade främmande nycklar, varav 41 i vardera laddschemat. Tidigare Advisor-underlag omfattade 89. Katalogdelen för sessionsindexet är verifierad i båda miljöerna. Den inloggade releaseacceptansen för Commerce återstår. [Advisors FK-regel](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys)

#### Orderuppslag för abonnemang

PostgreSQL 18.6 med 12 000 syntetiska abonnemang på `86622d8` jämförde befintligt index `(account_id, order_id)` med ett extra B-träd på `order_id`. Fyra körningar med 17 mätningar vardera gav p95 0,188–0,282 ms respektive 0,050–0,120 ms för ångeranmälans låsfråga och 0,536–0,565 ms respektive 0,117–0,121 ms för workerns faktiska riskuppdatering. Indexet upptog 760 KiB och ökade antalet buffertberöringar och mängden WAL vid 1 000 insättningar. Ägaranropet gav HTTP 200, en främmande tenant nekades och FK-skyddet stoppade radering av den länkade föräldraraden. Värdinventeringen hade noll abonnemang i produktion och tre i sandbox. Den uppmätta absoluta vinsten och den nuvarande trafiken ger inget underlag för en migration. [Körkommando och bevis](../../../scratch/f08-subscriptions.ZvaJtx/README.md) · [Frågeplaner och rådata](../../../scratch/f08-subscriptions.ZvaJtx/result.json)

### F-10 · Index utan registrerad läsning

Den 26 november matchades alla 89 aktuella Advisor-poster för oanvända index mot PostgreSQL 17.6 via `pg_index`, `pg_constraint` och `pg_stat_all_indexes`. Två index upprätthåller exklusionsvillkor. `asset_connections_tenant_id_provider_account_id_external_a_excl` och `consent_no_active_overlap` har noll läsningar i statistiken och skyddar fortfarande överlappningsregler vid skrivning. De övriga 87 upptog tillsammans 920 KiB. Det största indexet i gruppen upptog 16 KiB. I de fem granskade verksamhetsschemana fanns inga exakta indexdubbletter där minst en hade noll läsningar. Jämförelsen omfattade nycklar, ordning, operatorklass, villkor, uttryck och indexegenskaper.

Databasens observerade `stats_reset` var 25 augusti 2026 kl. 20.33 UTC. Index som skapats senare har kortare faktisk observationsperiod. Bland träffarna finns sandboxens nya `app_sessions_principal_issuer`, schemalagd planering, förarinbjudningar och dataförfrågningar. Indexen ligger kvar. Uppföljningen ska följa de faktiska frågevägarna vid representativ last och de sällankörda flödena. [Advisors indexregel](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index) · [Exklusionsvillkor](https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-EXCLUSION)

### F-09 · Auth-pool och global utloggning

Supabase Advisor rapporterade en fast pool på 10. `flexexa-dev` körde PostgreSQL 17.6 med 60 maximala och tre reserverade anslutningar. Rollen `supabase_auth_admin` saknade egen rollgräns. Vid det skrivskyddade stickprovet sågs 13 andra klientanslutningar och inga direkta Auth-backends. Värdens `/auth/v1/health` rapporterade GoTrue `v2.199.0`. [Miljö och provmetod](../../../scratch/f09-native-auth-budget/README.md)

Lokal GoTrue `v2.199.0` och PostgreSQL 18.6 kördes med samma anslutningsbudget. Fyra armar i ordningen 10, 15, 15, 10 körde totalt 96 samtidighetsprovade lösenordsinloggningar, 96 tokenförnyelser och 16 planjobb genom ordinarie API, worker och solver. Fast pool gav lösenords-p95 298,58–351,98 ms och refresh-p95 30,42–40,29 ms. Pool på 25 procent gav respektive 321,76–347,00 ms och 32,19–46,11 ms. Den större poolen öppnade fem extra anslutningar och provet visade ingen säkerställd latensvinst. Värdens inställning står kvar på 10. Nästa mätning behöver omfatta värdens Auth, övriga pooler och faktisk verksamhetslast samtidigt. [Råmätning](../../../scratch/f09-native-auth-budget/results.json)

Auth-provet hittade även ett ordningsfel i global utloggning. På tidigare kod gav det reproducerat 401 efter att GoTrue lyckats med sin del. Laddrepo `964dd38` och exakt Commerce-kandidat `0654bf8` gav 200 och sparade båda lokala återkallelserna. Äldre åtkomst- och refresh-token avvisades och en ny inloggning fungerade. [Före rättning](../../../scratch/f09-native-auth-budget/revoke-broken.json) · [Efter rättning](../../../scratch/f08-commerce-release.aP45BS/gotrue-regression/revoke-fixed.json) · [Driftstatus](limited-rollout.md#commerce-sessioner-och-global-utloggning)

### WAL-kompression i ett separat mätprov

Fyra körningar på PostgreSQL 18.6 och laddrevision `bd44a12` jämförde `wal_compression` av och `pglz` med 12 000 resurser. `fsync`, `full_page_writes` och `synchronous_commit` var aktiva i båda fallen. Första skrivomgången efter checkpoint genererade cirka 17,0 MB WAL utan kompression och 13,4 MB med `pglz`, cirka 21 procent mindre. I senare omgångar var skillnaden liten. Samtliga fyra körningar stämde av 48 000 rader och 318 024 000 Wh. Telemetritabell och index tog lika mycket plats. Provet mätte genererad WAL och gav inget nytt värde för högsta samtidiga lagringsbehov. Dygnsprovets förkontroll ligger därför kvar på 9 557 MiB. Prov mot `/workspace`, `/tmp` och `/dev/shm` gav 418, 516 respektive 9 003 MiB ledigt. Alla 20 lokala profil- och lagringsprov passerade. [Mätresultat](/tmp/f01-wal-compression.0Gclug/result.json)

### Slutavstämning av det lokala dygnsprovet

Verktyget `scripts/quality/capacity-endurance-readback.mjs` läser både körledarens slutstatus och den råa rapporten. Kör avstämningen separat för `concentrated` och `distributed` med laddrevisionen och implementationens SHA-256 från den låsta kandidatens förkontroll. Verifieraren kontrollerar 12 000 bilar och profilens antal flottföretag, ett i den koncentrerade profilen och tolv i den fördelade. Den jämför 8 760 000 planerade HTTP-försök, 20 106 000 telemetriobservationer, trösklar per fas och databasens avstämning. Telemetrin ska även stämma per schemalagd minut och fas. Verifieraren avvisar bortfall, skrivfel och motsägande räknare. Samtliga fyra jobbflöden ska redovisa 1 440 slutförda omgångar med 60 sekunders intervall. Kod 0 anger godkänd lokal körning, kod 2 visar underkänd slutavstämning och kod 3 anger att slutstatus saknas.

```sh
node scripts/quality/capacity-endurance-readback.mjs "$run_directory" "$charging_revision" "$scenario" "$implementation_sha256"
```

Använd `--short-780` för att avstämma det ordinarie kortprovet med 60 sekunders normaltrafik, 600 sekunders topp och 120 sekunders normaltrafik. Återanslutningen pågår under den första minuten efter toppen. Kör med poolerna 6+4, 15 sekunders testtoken, de fyra minutjobben och båda återhämtningsproven för planarbetaren. Verifieraren kräver rårapportens SHA-256 i `final.json` och kontrollerar 198 000 HTTP-anrop, 413 400 telemetriobservationer, noll schemalagda tapp, databasavstämning och 13 slutförda omgångar per jobbflöde.

```sh
node scripts/quality/capacity-endurance-readback.mjs "$run_directory" "$charging_revision" "$scenario" "$implementation_sha256" --short-780
```

När körledaren stoppar ett pågående Linux-prov ska den spara stopporsaken och använda `SIGUSR2` efter fasmarkören `CAPACITY_PHASE_START`. Med Docker `--init` och Node som direkt barn, till exempel via `exec node …`, går signalen till lastköraren. `docker kill --signal=USR2 "$container_id"` stoppar schemaläggningen och låter pågående arbete och PostgreSQL-avstämningen avslutas. Rapporten anger `INTERRUPTED` och exitkod 2 för det avbrutna provet. `SIGTERM` och `SIGINT` startar även det inbäddade PostgreSQL-paketets databasstopp och kan ge en tom rapport. En nödgräns före fasmarkören stoppar klustret direkt, eftersom lastfasen ännu inte har startat.

Behåll de yttre minnesreserverna och den befintliga tidsgränsen på 300 sekunder från första stoppsignal. Om samma disponibla container fortfarande kör efter tidsgränsen skickar körledaren `SIGKILL`. Spara båda signalhändelserna, rårapporten och slutstatus på den kvarhållna värdvolymen. Rapporten beskriver en avbruten körning även om all antagen last gick att stämma av.

Syntetiska rapporter för båda profilerna passerade verifieraren. En saknad telemetriobservation, ett fel i körledarens slutstatus och avvikelser i scenario, flottföretag, implementationens SHA-256 och jobbkadens avvisades separat.

Den 2 december stoppade minnesvakten dygnsprovet efter 75 917 sekunder. Ledigt minne i värdmiljön sjönk till 1 336 MiB mot gränsen 1 536 MiB. Containern gav exitkod 1 och rårapporten var tom. Provet behöver köras om. Ett separat avbrottsprov via `SIGUSR2` stämde av 247 nya telemetriobservationer och 250 historikrader inklusive tre förinlästa rader. Det skrev en rapport på 8 110 byte och gav väntad exitkod 2. Docker med `--init` vidarebefordrade signalen och 27 lokala testfall passerade. Nästa dygnsprov behöver minst 9 562 MiB på en diskbaserad testvolym.

En ny inventering den 2 december uppmätte 1 200 MiB på den diskbaserade arbetsytan. Det optimistiska utrymmet efter återvinning av samtliga inventerade byggkataloger utanför aktiva miljöer var 8 642 MiB, fortfarande 920 MiB under kravet. De minnesbaserade volymerna låg också under kravet. Ingen ny lastkörning startades.

### Diskbaserad körvolym den 2 december

Verifierade byggcachekataloger, installerade beroenden i inaktiva provcheckouter och nedstängda lokala `charging_test`-kluster rensades. Testloggar och källkod sparades. Två oanvända Docker-volymer med PostgreSQL arkiverades privat. Arkivens innehåll och numeriska filmetadata jämfördes med de skrivskyddade originalen före borttagning. Arkiven och deras SHA-256-värden finns kvar på arbetsytan.

Den ordinarie lagringsförkontrollen passerade på den diskbaserade arbetsytan med 12 098 MiB ledigt mot kravet på 9 562 MiB.

Det diskbaserade dygnsprovet med 12 000 fordon startade lastfasen den 2 december kl. 18.25 svensk tid. Körningen använder Flexexa `056be02` och laddrepo `c98a41a`. Den isolerade lokala PostgreSQL-körningen håller ordinarie minnes- och diskreserver. Läs slutstatusen tillsammans med rårapporten med det versionsbundna avstämningsverktyget. [Pågående körning](../../../scratch/f01-native-disk-day.zdPknS/)

Första minutens avläsning visade aktiv lastfas, 11 994 MiB ledigt på testdisken och 8 028 MiB kvar till värdmiljöns minnesgräns. Den fasta 24-timmarsfasen väntas sluta den 3 december kl. 18.25 svensk tid. Slutavstämningen följer efter lastfasen. En engångskörning för att läsa slutrapporten är registrerad till den 3 december omkring kl. 20.00 svensk tid.
