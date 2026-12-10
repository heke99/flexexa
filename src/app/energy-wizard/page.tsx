import { customerPortalEntry } from "@/lib/customer-portal-entry";
import { EnergyWizard } from "@/components/energy-wizard";

export const metadata = {
  title: "Energiguide",
  description: "Kartlägg bostad, elförbrukning, elbil, solceller och batteri.",
};

export default function EnergyWizardPage() {
  return (
    <main id="main" className="wrap section">
      <EnergyWizard />
      <aside className="notice">
        <strong>Energiplanering för företag</strong>
        <p>Godkända företag kan använda planerings-API:t och se laddplaner i webbappen. Planeringen kräver godkänd produktåtkomst.</p>
        <a className="button" href={customerPortalEntry("produkter")}>Se produktåtkomst</a>
      </aside>
    </main>
  );
}
