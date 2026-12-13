# Elbilsabonnemang och ansökningar

Uppdrag: publik abonnemangssida → validerad icke bindande ansökan → privat Supabase-register och fryst mejljobb → Resend → skyddad kanonisk superadminvy.

Skill-routing: Supabase/Postgres, Next.js, React, verification, browser verification, deployments, env-vars, email-best-practices aktiva. Monorepo/Turbo avsiktligt bortvalt enligt användarbeslut. Inga betalningar, fysisk styrning eller tenant-ägda kundregister ändras.

- Samma projekt, ny /elbilsabonnemang i huvudnavigation; räknare även på startsidan.
- Startvärde 93 är kampanjinställning, inte fabricerade personrader. 907 nya unika ansökningar till första 1000. Nästa grupp därefter, ingen stoppgräns.
- Atomisk platsregistrering och unik normaliserad mejladress. Dubbletter ändrar inte uppgifter/räknare eller skickar nya bekräftelser.
- Privat förvärvsschema, RLS och inga publika tabellrättigheter. Server-RPC kräver hashverifierad serverhemlighet. Ingen service-role-nyckel i Next.js.
- Superadmin hekmat.h@div3rsa.com använder engångslänk via Supabase Auth och Resend. En smal Edge-funktion använder sin befintliga service-roll efter serverautentisering för att skapa enbart ägarens länk. Behörighet kontrolleras mot befintliga platform_memberships + superadminroll; avstängd medlem återaktiveras inte. HttpOnly-session högst 1h. Inga personuppgifter i publika svar.
- Privat uttag paginerat 100, läsning auditerad. Samtycke, erbjudandegrupp och leverantörens mejlreferens synliga.
- Varje bekräftelse får beständig kö, låst claim, återförsök med oförändrad payload/idempotensnyckel och kontrollstatus efter 23h. Vercel cron var tionde minut med Bearer-autentisering. Accepterat av leverantör skiljs från faktisk leverans.
- Avsändare är verifierad info@trafexa.com, tydligt Flexexa via Trafexa Nordic; svar till info@flexexa.com. Flexexa-domänen påstås inte vara mejlautentiserad.
- Separat integritetsinformation och frivilligt erbjudandesamtycke. Automatisk gallring efter 12 månader; nätverkshashbudgetar 2 dagar. Publika räknaren är kumulativ och minskas inte vid gallring. Rättelse/radering hanteras via dataskyddskontakt.
- Officiella Resend-simulatoradressen delivered@resend.dev markeras alltid tekniskt test och påverkar inte kampanjräknaren.

Verifieringsjournal: lint och typkontroll, 82 befintliga tester, produktionsbuild och HTTP/asset-gate passerade. Transaktionella Postgres-tester PASS: plats1000/1001, dubblett, fel hemlighet, ägarroll, avstängd roll, anonym isolering, mejlretry, gammalt claim och 23h-gräns; rollback lämnar inga ansökningar/användare. Tre migrationssteg återspelade i isolerat schema och rollbackade utan fel. Ny inputvalidering har separata tester. Produktionsflöde, leveranskvittens och slutlig browserkontroll uppdateras efter driftsättning.

Detta är ansökningsflödet. Kommersiell prislista, bindande abonnemang, partneranslutningar, betalning och fysisk laddning är inte verifierade av dessa tester.

Säkerhetsrådgivning: nya privata tabeller har avsiktlig default-deny utan klientpolicies. RPC:ns explicita anon/authenticated EXECUTE ger två rådgivningsvarningar; varje anrop verifierar 256-bitars serverkapabilitet före operation och admin kräver dessutom aktuell JWT/roll. Ingen hemlighet finns i klientbundle. Negativa åtkomsttester passerade. Se Supabase database-linter 0028/0029 för bakgrund; detta är ett medvetet server-API, inte generell anonym DB-åtkomst.

Produktionsverifiering 2026-11-02: deployment dpl_HbCSWrH6P1DatT68oUUnzrUHhfY9 READY på www.flexexa.com, källcommit60ebe9027c61f8e905540b24e97fd1d48c295bfe. Browser: formulär skickat med officiell Resend-simulator, tackmeddelande visat, räknaren kvar93/907. DB: is_test=true, position=null, email_state=sent, ett försök. Resend01a19bd9-49af-7850-a53f-c50902cb1466 rapporterad delivered.

Produktions-API: obehörig admin401, fel Origin403, ägarens Supabase-engångstoken verifierad, aktiv kanonisk superadminroll och skyddad listning200, utloggning åter401, återanvänd token401. Worker utan Bearer401, med giltig hemlighet200. Ny oanvänd inloggningslänk skickad till godkänd ägaradress; Resend01a19bdc-1976-762d-b9fb-3e53ae365c7c rapporterad delivered. Ingen inloggningshemlighet sparas i repo eller rapport.

Slutlig lokal testsvit84/84; lint, typkontroll, build och HTTP-gate passerade. Privat förvärvsregister är plattformsägt; två-tenant-affärsdata ändras inte och ingen tenantkoppling härleds från frontend.

## F-42 · Delad statistikbudget

Den lokala kandidaten behåller 15 sekunders statistikcache och sammanslagningen av samtidiga uppdateringar. Varje statistikbegäran gör ett atomiskt anrop till gemensam Valkey före cacheläsningen. Valkeys klocka bestämmer minutgränsen. Klient- och globalgränsen prövas i samma operation och båda räknarna löper ut samtidigt. PostgreSQL äger fortsatt statistiken och den separata POST-budgeten F-36. Kvotavslag ger 429 med `Retry-After` till minutgränsen och `Cache-Control: no-store`. Fel i kvottjänsten ger 503 före statistik-RPC.

Funktionen är avstängd tills `FLEXEXA_APPLICATION_STATS_QUOTA=true` anges. För varje miljö behövs en egen `FLEXEXA_APPLICATION_STATS_QUOTA_NAMESPACE`, samma `FLEXEXA_APPLICATION_STATS_CLIENT_LIMIT` och `FLEXEXA_APPLICATION_STATS_GLOBAL_LIMIT` för alla dess webbinstanser, samt `FLEXEXA_APPLICATION_STATS_VALKEY_URL` med autentiserad TLS (`rediss:`). Klientnyckeln är en separat HMAC av den befintliga nätverksidentiteten. Endast Vercels ingressrubrik med en giltig IP används när `VERCEL=1`; övriga anrop delar reservnyckeln. Den befintliga hemligheten och nätidentiteten måste vara konsekventa över miljön.

AWS/OpenTofu äger Valkey och det privata nätet. För driftsättning behövs verifierad privat TLS-väg från webbinstanserna till samma skrivande Valkey-endpoint, ett eget ACL-konto för statistikens nyckelprefix och verifierad kapacitet på en anropstopp. Gränserna gäller över regioner när instanserna når samma skrivande endpoint. Läsrepliker och regionalt separata primärer skulle ge olika tillstånd. Använd nyckelpolicy utan eviction för exklusiv kvot under last. Provisionera genom OpenTofu och bekräfta åtkomst, ingressidentitet och förväntat 429 på skyddad preview före aktivering. En WAF kan begränsa trafik före appen. Vercels SDK-kvoter är regionala enligt dess dokumentation. [SDK-dokumentation](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting-sdk)

Lokal verifiering efter `pnpm build` med `node scripts/web/verify-application-stats-quota.mjs` kräver Docker och OpenSSL. Två produktionsprocesser använder samma disponibla Valkey med TLS. Statistik-RPC körs mot en loopback-fixture som räknar anrop. Provet kör inga värdskrivningar eller mejl.

Värdavläsningen den 26 november visade en dev-VPC i Stockholm, ingen VPC-peering, ingen PrivateLink-tjänst och ingen Vercel-utfärdare i AWS IAM. Vercels nätverksfunktioner för teamet kunde inte fastställas med anslutningen. Direkt privat TLS kan provas genom Secure Compute när teamets åtkomst är bekräftad. En separat möjlig väg är att låta Vercels OIDC-identitet anropa exakt ett Lambda-alias via AWS:s regionala Invoke-API. Lambdan kör i privat nät, tar endast emot klientens HMAC och tillämpar båda gränserna mot Valkey. Det kräver ett nytt infrastrukturprov och en separat produktionsmiljö eftersom den befintliga OpenTofu-roten gäller dev. Prova tillåtet och nekat IAM-anrop, uppmätt latens och hur kvoten beter sig vid Valkey-failover innan någon driftaktivering. [Vercel Secure Compute](https://vercel.com/docs/networking/secure-compute) · [Vercel OIDC för AWS](https://vercel.com/docs/oidc/aws)

Bryggprovet kördes dessutom med en namngiven Valkey-användare som bara kunde köra `EVAL`, `GET`, `SET` och `TIME` inom provets nyckelprefix. En främmande nyckel gav `NOPERM`. Både delad kvot och förlorad kvittens efter beständig räknare passerade med samma avgränsning. [Bryggprov med Valkey-ACL](../../../scratch/flexexa-bridge-verification.EfHsgv/web-bridge-acl.log)

### Signerad väg från Vercel till privat Valkey

Den lokala Lambda-kandidaten väljs med `FLEXEXA_APPLICATION_STATS_QUOTA=true` och `FLEXEXA_APPLICATION_STATS_QUOTA_MODE=lambda`. Webbprocessen behöver Lambda-aliasets ARN i `FLEXEXA_APPLICATION_STATS_LAMBDA_ARN` och den OIDC-bundna anropsrollens ARN i `FLEXEXA_APPLICATION_STATS_LAMBDA_ROLE_ARN`. AWS SDK skickar ett synkront, signerat anrop till Stockholm med enbart klientens HMAC. Lambda äger kvotgränserna, använder samma Valkey-operation som direktläget och hämtar cacheåtkomst från sin exekveringsroll. Det finns ingen publik funktionsrutt. Ett uteblivet svar efter att kvoten förbrukats ger 503 och leder inte till ett nytt anrop.

Det fristående OpenTofu-utkastet i `infra/opentofu/modules/application-stats-quota/` gäller endast det granskade utvecklingskontot, VPC:n och de två privata subnäten. Det har ingen koppling till den aktiva dev-staten. Vercel-rollen kräver exakt team-, projekt- och preview-anspråk och får anropa bara det versionsbundna aliaset `live`. Lambda har en egen säkerhetsgrupp till cacheporten, separat Valkey-användare med nyckelprefix och IAM-autentisering, samt en egen samtidighetsgräns. Kontrollera befintlig OIDC-provider i samma AWS-konto innan modulen kopplas in. En befintlig provider ska ha en ägare i OpenTofu. Inga långlivade AWS- eller Valkey-nycklar behövs för bryggan.

Lokal byggning av Lambda-zippen från Flexexa-roten:

```sh
artifact_dir=$(mktemp -d)
pnpm dlx esbuild@0.27.4 infra/aws/application-stats-quota/handler.mjs \
  --bundle --platform=node --format=cjs --target=node24 --outfile="$artifact_dir/index.cjs"
(cd "$artifact_dir" && zip -X bridge.zip index.cjs && unzip -t bridge.zip)
```

Kör `node scripts/web/verify-application-stats-quota.mjs --bridge` efter webbbygget. Provet kör en direktansluten process och en process med signerad Lambda-transport mot samma Valkey över validerad TLS. AWS STS och Invoke simuleras lokalt och kontrollen verifierar SigV4 och valt alias. En förlorad kvittens efter lagrad räknare ger 503, en kvarvarande räknare och exakt ett Invoke. Kör skriptet utan `--bridge` för två direktanslutna processer.

Före preview krävs en separat granskad OpenTofu-plan, bekräftade Vercel OIDC-anspråk, positivt och negativt `Invoke DryRun` samt verifierad Valkey IAM-autentisering. Prova därefter samma gemensamma budget från alla avsedda Vercel-regioner och mät kallstart, timeout och belastning. Dev-modulen använder en ensam Valkey 8.1-nod. Produktion kräver separat godkänd nät- och statsisolering samt en verifierad failovermodell. Befintlig webbkonfiguration har kvoten avstängd tills den uttryckligen aktiveras. [Vercel OIDC](https://vercel.com/docs/oidc/aws) · [Lambda Invoke](https://docs.aws.amazon.com/lambda/latest/api/API_Invoke.html) · [ElastiCache IAM](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/auth-iam.html)

OpenTofu 1.12.6 validerade modulen och en lokal kopia av dev-roten med modulen kopplad som `count = 0`. Båda använde dev-låsets AWS-provider 6.64.0 från en lokal spegel vars ZIP-hash matchade låsfilen. Kör `tofu init -backend=false -input=false -lockfile=readonly`, `tofu validate` och `tofu test` i en disponibel kopia av modulen med dev-låsfilen. De fyra lokala planproven verifierar rätt dev-VPC, privat Lambda och exakt preview-OIDC/alias, samt avslag för annat konto, subnät med publika IP-adresser och CIDR i fel zon. AWS-läsning bekräftade de två dev-subnäten och att den avsedda Vercel-utfärdaren ännu inte är konfigurerad. En riktig AWS-plan med avsedd läsroll, Vercel OIDC och IAM-inloggning till Valkey återstår.

En uppföljande IAM-läsning bekräftade att `flexexa-github-plan` enbart litar på Flexexa-repots exakta PR-identitet. IAM-simuleringen gav läsrätt till de berörda AWS-tjänsterna och nekade skrivning till dev-state och lås. Den lokala miljön saknar en AWS-session för en motsvarande läsroll. En verklig plan behöver en lokalt tillgänglig läsroll och kan köras fristående utan backend eller statelås. Vercels publika teammetadata bekräftade `https://oidc.vercel.com/div3rsa` och RS256. Previewns signerade `iss`, `aud` och `sub` återstår att verifiera. AWS saknade fortfarande bryggans Lambda, Valkey-grupp, IAM-roller och Vercel-utfärdare. [Vercel OIDC-anspråk](https://vercel.com/docs/oidc/reference#token-claims)

Den 13 december bekräftade läspilotens IAM-kvitto att Vercel-utfärdaren nu finns i samma konto. Kvotmodulen läser den befintliga providern med `iam:GetOpenIDConnectProvider`. Planen kräver att dess klient-ID redan innehåller den avsedda Vercel-målgruppen. Kvotrollen behåller sitt exakta `flexexa`-preview-subjekt och får bara anropa kvotfunktionens alias. Providerns livscykel hanteras av läspilotens befintliga uppsättning. Den lokala moduländringen har ännu inte tillämpats i AWS.

Förkontrollen den 1 december bekräftade Valkey 8.1 i Stockholm, de två privata subnäten och att Lambda, Valkey-gruppen och Vercel-utfärdaren ännu saknades i dev-kontot. Lambda-paketet byggdes lokalt med esbuild 0.27.4 för Node 24. ZIP-integritet och import passerade. Paketets SHA-256 är `e7b27673a99ab91be3d13cd309bf1a15b0a9b83e54a669b8047e0b2ddd90e59e`. Den tillgängliga AWS-anslutningen gav skrivskyddad resursavläsning men ingen lokal session för planrollen. Den befintliga GitHub-planen gäller endast foundation och kördes inte på nytt. En granskad faktisk plan och signerade anspråk från den avsedda previewn återstår.

### Signerad identitet i skyddad preview

Flexexas provdistribution `dpl_DF8jWsfNjx2AnfaaCkYsB88u4aRQ` verifierade Vercels riktiga RS256-signatur och exakt utfärdare, målgrupp och preview-subjekt mot teamets publicerade nycklar. Den autentiserade begäran den 1 december kl. 17.33.57 svensk tid gav HTTP 200, `no-store`, `signedPreviewScope: true` och `ingressSingleIp: true`. Ett oautentiserat anrop gav 302 via Vercels skydd. API:t gav endast två booleska värden. Lokal verifiering passerade nio syntetiska signatur- och anspråksfall.

Den tillfälliga previewn byggdes utan produktionsalias med två källfiler. Vercels källhash `7bfb31ca3397f743cc0cea7c40263db8e0cef153` matchar den sparade funktionen. Konfigurationen använde `builds` med `api/scope.js` och `@vercel/node`. Ingen token eller adress lästes tillbaka. AWS saknar fortfarande providern, Lambda och Valkey. De 25 befintliga IAM-rollerna gav ingen lokal väg till planrollen. Signaturprovet verifierar därför den avsedda webbidentiteten medan AWS-anrop, kvot mellan instanser och regionalt avbrottsprov återstår. [Källkod](../../scripts/web/support/verify-vercel-quota-scope.cjs)
