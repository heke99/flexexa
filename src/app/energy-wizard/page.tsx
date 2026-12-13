import { customerPortalEntry } from "@/lib/customer-portal-entry";
import {EnergyWizard} from "@/components/energy-wizard";
import { gridexSubscriptionsPath } from "@/lib/gridex-partner-transition";

export const dynamic = "force-dynamic";
export const metadata={title:"Energioptimering — hitta ditt energiupplägg",description:"Kartlägg bostad, elförbrukning, elbil, solceller och batteri. Få tydliga förslag på nästa steg för ditt energiupplägg."};
export default function EnergyWizardPage(){return <main id="main" className="wrap section"><EnergyWizard campaignOfferHref={`${gridexSubscriptionsPath}?partner=gridex#erbjudanden`}/><aside className="notice"><strong>Vill du prova att planera laddningen?</strong><p>Energioptimering är en API-tjänst för godkända företag. Företaget kan också se sin dashboard i webbappen. Elavtal och laddabonnemang ger ingen automatisk åtkomst.</p><a className="button" href={customerPortalEntry("produkter")}>Välj Energioptimering</a></aside></main>;}
