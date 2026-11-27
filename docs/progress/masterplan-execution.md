# Flexexa · körlista för återstående acceptans

Uppdaterad 27 november 2026. Kör de fyra spåren parallellt och registrera exakt källrevision, miljö, testutfall och städning. Markera utförda prov i driftjournalen och motsvarande rad i acceptansmatrisen. [Masterplan](../FLEXEXA_MASTERPLAN_2026-11-26.md) · [Driftjournal](limited-rollout.md) · [Acceptansmatris](masterplan-remaining-2026-11-22.md)

| Spår | Ansvar | Nästa kontroll | Beroende och acceptans |
| --- | --- | --- | --- |
| 1 · Ansökan och admin | Webb och plattformsbehörighet | Använd disponibel ansökan och två företag. Kör ägarlänk, kökvittens, inventering och återkallelse. Fortsätt med RLS och statistikbudget parallellt. | Behörig operatör med tvåstegsverifiering och avsedd testkonfiguration. Audit, kökvittens, avslag och städning verifieras i värdmiljön. |
| 2 · Kundportal och API | Kundgränssnitt och Commerce | Kör kontoläsning och kontoskapande på den publicerade skyddade previewn. Kör laddhistorik, sidindelning och återkallelse från två enheter på respektive sandboxkandidat. Upprepa företags- och mobilproven på releaseversionen. | Två disponibla inloggade sessioner med 200 från Commerce. Bevis på spärrade gamla sessioner och fungerande ny inloggning. Verklig partner-OAuth kräver partner. |
| 3 · Ekonomi | Checkout, faktura och avräkning | Verifiera betalt v5-testköp och automatiskt förnyad testfaktura. Följ exakt ett avdrag och en förlängning hela vägen till kundvy. | Rätt Stripe-sandbox, v5-testpris och läsning, flytt och städning av testklocka. Lokalt provfacit 1 273,75 kr. Faktisk operatörsavräkning kräver underlag. |
| 4 · Kapacitet och laddning | Simulator och drift | Använd det verifierade sandboxpaketet och kontrollera städning för exakt testkonto före körning. Starta dygnsprov när volymen finns. | Giltig sandboxsession, godkänd avgränsad städning och minst 9 562 MiB ledigt på en skrivbar volym för dygnsprovet. Verifiera digest, larm och återgång före acceptans. |

Enode och fysisk BMW-/laddboxpilot ligger på vänt. Hanterad återställning är uppskjuten för begränsad utrullning och kvarstår för bred acceptans. [Beslut](../DECISIONS.md)
