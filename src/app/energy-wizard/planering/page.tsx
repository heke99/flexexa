import { customerPortalEntry } from "@/lib/customer-portal-entry";

export const metadata = { title: "Energiplanering för företag" };

export default function PlannerPage() {
  return (
    <main id="main" className="wrap section">
      <h1>Energiplanering för företag</h1>
      <p className="lead">Planera laddning utifrån bilarnas behov och tillgänglig effekt. Godkända företag kan se bilar och laddplaner i webbappen eller ansluta via API.</p>
      <aside className="notice">
        <h2>Så får företaget tillgång</h2>
        <p>En behörig administratör granskar åtkomsten till produkten och API:t separat. Varje produkt har egna villkor. Styrning kräver verifierad bil, laddbox och styrmandat.</p>
        <a className="button" href={customerPortalEntry("produkter")}>Begär företagsåtkomst i webbappen</a>
      </aside>
      <p><a href="/energioptimering">Kartlägg ditt hem utan inloggning</a></p>
    </main>
  );
}
