import type { Metadata } from "next";
import Link from "next/link";
import { Arrow, EnergyGraphic } from "@/components/site";

export const metadata: Metadata = {
  title: "Laddning och energistyrning för företag",
  description: "Gridex Laddning för fordonsflottor, fastigheter, elbolag och energipartner.",
};

const businesses = [
  ["Fastigheter och fordonsflottor", "Planera laddning utifrån era fordons laddbehov och den effekt som finns tillgänglig på platsen."],
  ["Elbolag och energipartner", "Komplettera kunderbjudandet med energiplanering och smartladdning där utrustning och avtal ger stöd."],
  ["Laddoperatörer och bilhandlare", "Prata med oss om laddnätverk och hur laddabonnemang kan erbjudas era kunder."],
];

const capabilities = [
  ["Anslutning", "Kartlägg bilar, laddare och andra energiresurser i verksamheten."],
  ["Smart styrning", "Planera laddning efter användarnas behov, elpris och tillgänglig kapacitet."],
  ["Flexibilitet", "Bedöm om resurserna kan användas i ett flexibilitetsupplägg via en extern BSP-partner. Krav och marknadsåtkomst fastställs i respektive samarbete."],
  ["Uppföljning", "Följ vem som får styra, vilka åtgärder som utförts och vilket underlag som används för avräkning."],
];

export default function EnergyPage() {
  return (
    <main id="main">
      <section className="wrap hero">
        <div className="hero-copy">
          <h1>Laddning för företag</h1>
          <p className="lead">Samordna laddning med den effekt som finns tillgänglig. Vi hjälper er att bedöma vilka fordon, laddare och energiresurser som kan ingå i ert upplägg.</p>
          <div className="actions">
            <Link href="/kontakt?intresse=partner" className="button primary">Kontakta oss om företagsladdning <Arrow /></Link>
          </div>
        </div>
        <EnergyGraphic />
      </section>
      <section className="wrap section">
        <h2>Laddning för er verksamhet</h2>
        <div className="three-grid">
          {businesses.map(([title, description]) => (
            <article className="step" key={title}><h3>{title}</h3><p>{description}</p></article>
          ))}
        </div>
      </section>
      <section className="tint-section">
        <div className="wrap section">
          <h2>Från anslutning till uppföljning</h2>
          <div className="offer-grid">
            {capabilities.map(([title, description]) => (
              <article className="step" key={title}><h3>{title}</h3><p>{description}</p></article>
            ))}
          </div>
          <p className="fine">Funktioner och behörigheter fastställs för respektive avtal. Läs mer om <Link href="/energy-wizard/planering">företagets energiplanering</Link>.</p>
        </div>
      </section>
    </main>
  );
}
