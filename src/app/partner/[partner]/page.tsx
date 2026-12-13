import { notFound } from "next/navigation";
import { partnerCatalog, partnerLinks } from "@/domains/partner-offers/catalog";
import { formatOfferAmount } from "@/domains/partner-offers/publication";
import { gridexCampaignGuideUrl } from "@/lib/gridex-partner-transition";

export const metadata = { title: "Ladderbjudanden hos Gridex", robots: { index: false, follow: true } };

export default async function PartnerPage({ params }: { params: Promise<{ partner: string }> }) {
  const { partner } = await params;
  const links = partnerLinks(partner);
  if (!links) notFound();
  const catalog = partnerCatalog(partner);
  if (!catalog) {
    return <main id="main" className="wrap section"><h1>Ladderbjudanden hos Gridex</h1><p>Erbjudandena kunde inte hämtas. Försök igen senare.</p></main>;
  }

  return (
    <main id="main" className="wrap section partner-entry">
      <h1>Välj laddabonnemang</h1>
      <p className="lead">Behåll ditt elavtal eller kombinera laddabonnemanget med ett elavtal hos Gridex.</p>
      <p className="fine">Länken anger vilken kampanj du kommer från. Rabatt kräver verifierad elleverans. Partnerlänken innehåller enbart kampanjkoden.</p>
      <div className="actions">
        <a className="button primary" href={catalog.energy_wizard_url} referrerPolicy={catalog.energy_wizard_url === gridexCampaignGuideUrl ? "no-referrer" : undefined}>Hitta mitt energiupplägg</a>
        <a className="text-link" href={links.orders}>Fortsätt en befintlig beställning</a>
      </div>
      <div className="offer-grid partner-offers">
        {catalog.offers.map(offer => (
          <article className="partner-offer" key={offer.id}>
            <h2>{offer.name}</h2>
            <p className="partner-price">{formatOfferAmount(offer.amount_minor)} <small>kr/mån</small></p>
            <p className="fine">Inklusive moms</p>
            <p>{offer.price_condition}</p>
            <p>Nya avtal har {offer.renewal_binding_months} månaders bindningstid i taget och {offer.notice_months} kalendermånads uppsägningstid. Tjänsten fortsätter till bekräftat slutdatum.</p>
            <p className="launch-status">{offer.availability_reason}</p>
            <a className="button primary" href={offer.purchase_available ? offer.url : offer.terms_url}>{offer.purchase_available ? "Till erbjudandet" : "Läs villkoren"}</a>
          </article>
        ))}
      </div>
      <p className="fine">Jämför erbjudandena och läs de publicerade villkoren här.</p>
    </main>
  );
}
