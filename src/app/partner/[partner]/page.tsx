import { notFound } from "next/navigation";
import { partnerCatalog, partnerLinks } from "@/domains/partner-offers/catalog";
import { chargingOfferNames } from "@/domains/partner-offers/presentation";
import { formatOfferAmount } from "@/domains/partner-offers/publication";

export const metadata = { title: "Ladderbjudanden", robots: { index: false, follow: true } };

export default async function PartnerPage({ params }: { params: Promise<{ partner: string }> }) {
  const { partner } = await params;
  const links = partnerLinks(partner);
  if (!links) notFound();

  const catalog = partnerCatalog(partner);
  if (!catalog) {
    return <main id="main" className="wrap section"><h1>Ladderbjudanden</h1><p>Erbjudandena kunde inte hämtas. Försök igen senare.</p></main>;
  }

  return (
    <main id="main" className="wrap section partner-entry">
      <h1>Välj laddabonnemang</h1>
      <p className="lead">Behåll ditt elavtal eller kombinera laddabonnemanget med ett elavtal från Gridex.</p>
      <div className="offer-grid partner-offers">
        {catalog.offers.map(offer => {
          const withElectricity = offer.id === "flexexa-gridex";
          return (
            <article className="partner-offer" key={offer.id}>
              <h2>{withElectricity ? chargingOfferNames.withElectricity : chargingOfferNames.standalone}</h2>
              <p className="partner-price">{formatOfferAmount(offer.amount_minor)} <small>kr/mån</small></p>
              <p className="fine">{withElectricity ? "Inklusive moms när rabatten gäller" : "Inklusive moms"}</p>
              <p>{withElectricity
                ? "Laddpriset gäller under bekräftad rabattgrundande elleverans från Gridex. Elavtalet och avgifterna faktureras separat."
                : offer.price_condition}</p>
              <p>Nya avtal har {offer.renewal_binding_months} månaders bindningstid i taget och {offer.notice_months} kalendermånads uppsägningstid. Tjänsten fortsätter till bekräftat slutdatum.</p>
              <p className="launch-status">{offer.availability_reason}</p>
              <a className="button primary" href={offer.url}>Se villkor och nästa steg</a>
            </article>
          );
        })}
      </div>
      <div className="actions">
        <a className="button" href={catalog.energy_wizard_url}>Kartlägg ditt hem</a>
        <a className="text-link" href={links.orders}>Fortsätt en befintlig beställning</a>
      </div>
      <p className="fine">Länken anger vilken kampanj du kommer från. Rabatt kräver verifierad elleverans. Partnerlänken innehåller enbart kampanjkoden.</p>
    </main>
  );
}
