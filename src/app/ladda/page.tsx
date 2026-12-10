import type { Metadata } from "next";
import Link from "next/link";
import { Arrow } from "@/components/site";
import { chargingOfferNames } from "@/domains/partner-offers/presentation";
import { formatOfferAmount, readPublicOffers } from "@/domains/partner-offers/publication";

export const metadata: Metadata = {
  title: "Ladda hemma och på vägen",
  description: "Jämför Gridex laddabonnemang med eget elavtal eller tillsammans med Gridex el.",
};

const questions = [
  ["Hur beställer jag?", "Se pris, villkor och aktuell tillgänglighet för respektive alternativ. Nya köp är stängda tills laddnätverk och kompatibla hemmaladdare har verifierats."],
  ["Vilka laddplatser omfattas?", "Abonnemanget gäller för laddplatser i det avtalade partnernätverket. Kontrollera täckningen när du väljer erbjudande."],
  ["Måste jag byta elhandelsbolag?", `Med ${chargingOfferNames.standalone} kan du behålla din nuvarande elleverantör. ${chargingOfferNames.withElectricity} ger rabatt på laddabonnemanget vid bekräftad rabattgrundande elleverans.`],
  ["Hur fungerar ladddemon?", "Demon visar i webbläsaren hur laddmål och avresetid påverkar en plan. Inga laddare eller bilar styrs från demonstrationen."],
];

export default function ChargePage() {
  const offers = readPublicOffers();

  return (
    <main id="main">
      <section className="wrap hero charge-hero">
        <div className="hero-copy">
          <h1>Ladda hemma och på vägen</h1>
          <p className="lead">Ett laddabonnemang för din bil, med ersättning för verifierad hemmaladdning och publik laddning inom det avtalade nätverket.</p>
          {offers && (
            <p>
              {chargingOfferNames.standalone} kostar {formatOfferAmount(offers.standardAmountMinor)} kr/mån inklusive moms.
              Med en bekräftad rabattgrundande elleverans från Gridex kostar laddabonnemanget {formatOfferAmount(offers.gridexAmountMinor)} kr/mån inklusive moms.
              Elavtalet faktureras separat.
            </p>
          )}
          <div className="actions">
            <Link href="/elbilsabonnemang" className="button primary">Jämför laddabonnemangen <Arrow /></Link>
            <Link href="/energioptimering" className="text-link">Kartlägg ditt hem <Arrow /></Link>
          </div>
          {offers && <p className="fine">{offers.availabilityReason}</p>}
        </div>
        <div className="charge-visual">
          <div className="battery-illustration" aria-hidden="true"><span>↯</span></div>
          <h2>Planera din laddning</h2>
          <p>Se hur laddmål och avresetid påverkar en laddplan.</p>
          <Link href="/app" className="text-link">Öppna ladddemon <Arrow /></Link>
        </div>
      </section>

      <section className="wrap section">
        <h2>Så fungerar laddabonnemanget</h2>
        <div className="three-grid">
          <article className="step">
            <h3>Hemmaladdning</h3>
            <p>Ersättning för verifierad laddenergi visas på laddfakturan. Beräkningen utgår från det rörliga elhandelspriset enligt abonnemangsvillkoren.</p>
          </article>
          <article className="step">
            <h3>Publik laddning</h3>
            <p>Vilka laddplatser som ingår beror på det avtalade partnernätverket. Du ser aktuell täckning i erbjudandet före beställning.</p>
          </article>
          <article className="step">
            <h3>Kundportalen</h3>
            <p>Se tidigare beställningar och uppgifter om ditt abonnemang när du loggar in.</p>
          </article>
        </div>
      </section>

      <section className="wrap section">
        <h2>Vanliga frågor om laddning</h2>
        <div className="faq">
          {questions.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}<span aria-hidden="true">+</span></summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
    </main>
  );
}
