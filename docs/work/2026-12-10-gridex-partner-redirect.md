# Prov för omdirigering av Gridex kampanjsida

Flexexas publika `/partner/gridex` kan provas med en tillfällig HTTP 307 till `https://gridex.se/partner/gridex`. Ställ in `FLEXEXA_GRIDEX_PARTNER_REDIRECT=true` i den avgränsade provmiljön. Tomt, saknat eller annat värde ger den befintliga kampanjsidan. Endast `GET` och `HEAD` på `flexexa.com` och `www.flexexa.com` utan frågeparametrar eller `Authorization` omfattas. Det avslutande tomma `#` i `Location` tar bort ett eventuellt fragment från den gamla adressen. Svaret har `Cache-Control: no-store` och `Referrer-Policy: no-referrer`.

Före trafikflytt, läs tillbaka båda värdarna och Gridex kampanjsida i avsedd miljö. Kontrollera aktuell katalog, länkarna vidare till Energiguiden och befintliga beställningar, tidigare transaktionslänkar och återgång medan provet använder 307. Ta bort inställningen för återgång. Permanent flytt kräver eget releasebeslut enligt den samlade migreringsplanen.

Gridex kampanjsida har kanonisk adress `/laddning` och är satt till `noindex, follow`. Båda värdarnas sitemap och robotsregler kan ligga kvar vid detta prov. Den gamla erbjudandekatalogen, dess OpenAPI och kundportalens adresser fortsätter på sina respektive värdar.

Lokal verifiering körde Next 16.4.5 med omdirigeringskoden, Flexexas `next.config` och den befintliga kampanjsidan, katalogen och metadatafilerna i ett avgränsat bygge. Chromium provade båda gamla värdnamnen via loopback-TLS. HTTP-svaren hade kvar `#` i `Location`, webbläsaren släppte det inkommande fragmentet och frågesträngar gick kvar till den gamla kampanjsidan. Det interna omdirigeringsanropet gav 404 vid direktbesök.

## Ruttvis prov för laddinformation och kampanjguiden

| Inställning | Gammal adress | Avsedd adress |
| --- | --- | --- |
| `FLEXEXA_GRIDEX_CHARGING_INFO_REDIRECT=true` | `/ladda` utan frågesträng | `https://gridex.se/laddning#` |
| `FLEXEXA_GRIDEX_ENERGY_GUIDE_REDIRECT=true` | `/energy-wizard?partner=gridex` med exakt den frågesträngen | `https://gridex.se/energiguide?partner=gridex#` |

Båda lägena använder tillfällig 307 utan cache eller referrer och kräver var sin inställning på de båda publika Flexexa-värdarna. Ta bort respektive inställning för att återgå till den gamla sidan. Den vanliga Energiguiden och `/energioptimering` kan öppna det lokala utkastet på den Flexexa-värd och i den flik där det skapades. En installerad PWA startar fortsatt på sin ursprungliga `/`.

`FLEXEXA_GRIDEX_SUBSCRIPTIONS_REDIRECT=true` aktiverar ett separat prov för `/elbilsabonnemang` utan frågesträng. Webbläsaren öppnar Gridex `/laddning` och behåller `#erbjudanden` eller `#fragor` när det exakta fragmentet finns i den gamla adressen. Övriga fragment går till sidans början. När JavaScript saknas finns länkar till Gridex och den tidigare abonnemangsinformationen på `/elbilsabonnemang?visa=flexexa`. Sidan har `no-store`, `no-referrer` och `noindex, follow`. Ta bort inställningen för att återställa den vanliga abonnemangssidan. Arkivet och den juridiska undersidan ligger kvar på sina befintliga adresser.

Verifiera Gridex målsidor, domäner och navigering i avsedd miljö före växling. Den 11 december 2026 svarade `/laddning` och `/energiguide?partner=gridex` på den publika Gridex-värden med 404.

Valda färdigheter för ändringen var `nextjs`, `routing-middleware`, `verification` och `agent-browser-verify`. Databas, autentisering och betalning ligger utanför den publika omdirigeringens kodväg.
