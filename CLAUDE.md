# Flexexa · överlämning till Claude

Läs byggordningen och masterplanen innan du väljer releasebas. Använd driftjournalen för exakta revisioner och körlistan för nästa acceptansprov.

- [Aktuell masterplan i fyra delar](docs/FLEXEXA_MASTERPLAN_2026-11-26.md)
- [Reviderad byggordning](docs/FLEXEXA_REVISED_BUILD_ORDER_2026-11-22.md)
- [Körlista](docs/progress/masterplan-execution.md)
- [Driftjournal](docs/progress/limited-rollout.md)
- [Acceptansmatris R42–R58](docs/progress/masterplan-remaining-2026-11-22.md)
- [Kapacitetsbevis](docs/progress/capacity-verification.md)

## Verifierat läge

- Del 1. Ansökningskvitto, storleksgräns, ägarinloggning och mejlkö är uppdaterade i produktion. Förarbehörigheter, kontoläsning, förarinbjudningar och fakturabindning har godkända prov i båda databasschemana. Det autentiserade audit-, admin- och mejlprovet i rätt miljö återstår.
- Del 2. Kontoskapande, produktbegäran vid flikbyte, laddhistorik och sessionskontrakt har lokala bevis. Kundpreview byggdes med sandboxkonfiguration. Gör inloggat värdprov med två disponibla sessioner, verifiera global återkallelse, ny inloggning och städning. Installerat Android- och iOS-prov samt verklig partner-OAuth återstår.
- Del 3. Produktionsarbetaren d0ef63b verifierar Checkout-betalningen före spärrbeslut. Syntetisk operatörsmånad, samtidiga fakturaarbetare och Stripe SDK:s transport har lokala bevis. Gör betalt v5-testköp och kontrollera att automatisk förnyelse med krediten hamnar på 1 273,75 kr i testscenariot. Rätt testpris samt behörighet att läsa, flytta och radera testklockan behövs. Verklig operatörsavräkning kräver operatörsunderlag.
- Del 4. Privat simulatoruppgift är paketerad och lokalt provad. Den blandade lastprofilen har lokala bevis med 12 000 fordon, återanslutning, avbrott på båda sidor om commit, CSV, CDR-import och syntetisk betalningsarbetare. Kör privat värdprov med verifierad städväg och den fulla dygnsprofilen på skrivbar volym med minst 9 562 MiB ledigt.

## Arbeta vidare

1. Kontrollera dagsaktuell Git-, Vercel-, AWS- och Supabase-status före ändringar. Senast dokumenterad webbrelease är d48eeab. Commerce API hade 0654bf8 i sandbox och ca6cf18 i produktion.
2. Kör oberoende slutprov parallellt. Kör tester lokalt. Dokumentera exakt källrevision, miljö, testresultat, städning och drift-ID.
3. Publicera godkända ändringar på en verifierad releasebas och läs tillbaka revision och hälsa. Kör ekonomiprov med syntetiska data eller rätt Stripe-sandbox.
4. Enode och fysisk BMW-/laddboxpilot är uppskjutna. Hanterad återställning är uppskjuten som krav för begränsad utrullning och kvarstår för bred acceptans.
5. Alla fyra delarna har öppna slutprov. Kravmatrisens delbevis är utgångspunkten för nästa agent.

## Källor att checka ut

- Flexexa-webb, dokumentation och uthållighetsprover. [Arbetsgren](https://github.com/heke99/flexexa/tree/codex/flexexa-revised-plan) · [Senaste verifierade arbetsrevision](https://github.com/heke99/flexexa/commit/dbef25e744beb126a34a060b96ad02feaa97f864)
- Commerce, Energy, mobil och databas. [Arbetsgren](https://github.com/heke99/charging-subscription/tree/codex/flexexa-revised-plan) · [Senaste verifierade arbetsrevision](https://github.com/heke99/charging-subscription/commit/d16c303a5f7d97c12c99be05d40140681fb150d6)
- [Agentregler och arkitektur](AGENTS.md) · [Projektbeslut](docs/DECISIONS.md) · [Originalplan V1](FLEXEXA_MASTER_BUILD_PROMPT_V1.md)

Arbetsgrenarna samlar även lokala kandidater. Driftjournalens revisioner anger vad som har publicerats. Historiska körloggar som länkar till tidigare arbetsmiljöer är referenser till den körningen. De spårade bevisen finns under `docs/progress/evidence/`. Den [senaste V1-avstämningen](docs/progress/masterplan-coverage-handoff-2026-12-01.json) använder arbetsgrenens verifierare. Kör `node scripts/quality/masterplan-report.mjs --check` på Flexexas arbetsgren för den avstämningen.

Den här dokumentationscommitten på `main` har en exakt avgränsad Vercel-spärr mot att återbygga den äldre produktionsbasen. Ta bort den när nästa verifierade produktionsbas förs till `main`. Läs tillbaka liveversionen efter varje relevant publicering.
