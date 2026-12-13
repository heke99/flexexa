import { customerPortalEntry } from "@/lib/customer-portal-entry";
import { partnerLinks } from "@/domains/partner-offers/catalog";
import { gridexCampaignGuideUrl, gridexCampaignUrl } from "@/lib/gridex-partner-transition";

export const metadata = { title: "Partner-API för erbjudanden" };
export const dynamic = "force-dynamic";

const cataloguePath = "/api/v1/partners/gridex/offers";
const example = `const response = await fetch("${cataloguePath}");
if (!response.ok) throw new Error("Erbjudanden kan inte hämtas");
const catalogue = await response.json();
// Visa pris, price_condition och availability_reason tillsammans.
// Länka till catalogue.landing_url eller catalogue.energy_wizard_url.
// Visa aldrig köp som öppet när purchase_available är false.`;

export default function DeveloperPage() {
  const links = partnerLinks("gridex")!;

  return (
    <main id="main" className="wrap section developer-page">
      <h1>Partner-API för ladderbjudanden</h1>
      <p className="lead">Visa Gridex Laddnings publika erbjudanden i er app och länka vidare till kundportalen. Kunden hanterar sitt konto och godkänner avtal i portalen.</p>

      <div className="notice">
        <strong>Publik erbjudandekatalog</strong>
        <p>API:t ger pris, prisvillkor, tillgänglighet och länkar. Gridex är den första kampanjkoden i kontraktet. Köp är stängda.</p>
      </div>

      <section className="section compact">
        <h2>Hämta erbjudandena</h2>
        <p>Prova exemplet på den här webbplatsen. Kopiera adressen till JSON-svaret för anrop från en annan webbplats.</p>
        <pre><code>{example}</code></pre>
        <p>Belopp anges i ören, SEK, inklusive moms. Priset för Gridex El + Laddning gäller under bekräftad rabattgrundande elleverans. Elavtalet och avgifterna faktureras separat. Visa prisvillkoret intill priset.</p>
        <a className="text-link" href={cataloguePath}>Öppna JSON-svaret</a> · <a className="text-link" href="/openapi/partner-offers-v1.json">OpenAPI 3.1</a>
      </section>

      <section>
        <h2>Låt kunden fortsätta</h2>
        <p>Öppna landningslänken i webbläsaren. Kunden kan jämföra erbjudandena, kartlägga hemmet och logga in i kundportalen. Skicka inga personuppgifter, profiler eller autentiseringstokens i länken.</p>
        <div className="actions">
          <a className="button primary" href={links.landing} referrerPolicy={links.landing === gridexCampaignUrl ? "no-referrer" : undefined}>Prova kundresan</a>
          <a className="button" href={links.energyWizard} referrerPolicy={links.energyWizard === gridexCampaignGuideUrl ? "no-referrer" : undefined}>Öppna energiguiden</a>
        </div>
      </section>

      <section id="planering" className="section">
        <h2>Energiplanering för godkända företag</h2>
        <p>Företag med godkänd produktåtkomst kan se sitt underlag i webbappen. En behörig administratör granskar extern API-åtkomst separat.</p>
        <p>Kunddata kräver inloggning, en registrerad OAuth-klient, avgränsade rättigheter och kundens medgivande för berörda bilar. Den publika kartläggningen sker lokalt i webbläsaren.</p>
        <p>Partneranslutning avvaktar. Grid Rewards bygger på verifierad nettoersättning efter BSP- och aggregatoravgifter.</p>
        <a className="button" href={customerPortalEntry("produkter")}>Se produktåtkomst i kundportalen</a>
      </section>

      <section className="section">
        <h2>Åtkomst och cache</h2>
        <p>Partnerkoden anger kampanjkälla. Konto, elleverans, rabatt och avtal verifieras i ordinarie flöden. SSO, orderskrivning för partner och återrapportering av kunddata kräver serverautentisering, rättigheter och överenskommelser före aktivering.</p>
        <p>Publika GET-svar kan cachelagras i högst 60 sekunder och tillåter läsning från andra webbursprung. Vid fel ska appen visa att erbjudandet inte kan hämtas. Okända partnerkoder ger 404. Kundportalen kontrollerar erbjudandet och köpstatusen innan en beställning kan genomföras.</p>
        <a className="text-link" href="/kontakt?intresse=partner">Kontakta oss om integrationen</a>
      </section>
    </main>
  );
}
