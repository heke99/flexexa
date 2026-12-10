import Image from "next/image";
import Link from "next/link";
import { Arrow } from "@/components/site";
import { customerPortalEntry } from "@/lib/customer-portal-entry";
import { readPublicOffers } from "@/domains/partner-offers/publication";

export default function HomePage() {
  const offers = readPublicOffers();
  return (
    <main id="main">
      <section className="hero wrap charging-home">
        <div className="hero-copy">
          <h1>Ladda hemma och på vägen.</h1>
          <p className="lead">
            Ett laddabonnemang för din bil. Få ersättning för verifierad hemmaladdning
            och ladda på anslutna publika stationer. Du väljer själv ditt elavtal.
          </p>
          <div className="actions">
            <Link className="button primary" href="/elbilsabonnemang">Jämför laddabonnemang <Arrow /></Link>
            <a className="text-link" href={customerPortalEntry("konto")}>Till min laddning</a>
          </div>
          {offers?.purchaseAvailable === false && <p className="fine hero-note">{offers.availabilityReason}</p>}
        </div>
        <figure className="charging-photo">
          <Image
            src="/images/laddpunkt.webp"
            alt="Laddkabel ansluten till en publik laddstation"
            width={1200}
            height={799}
            unoptimized
          />
          <figcaption>
            Foto <a href="https://commons.wikimedia.org/wiki/File:Close-up_of_an_electric_car_charging_station_with_a_car_plugged_in.jpg">Ivan Radic</a>,
            {" "}<a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>. Beskuret.
          </figcaption>
        </figure>
      </section>
      <section className="wrap section charging-services" aria-labelledby="charging-services">
        <h2 id="charging-services">För hemmet och företaget</h2>
        <article className="charging-service">
          <h3>Smartladdning</h3>
          <p>Se vilka möjligheter din bil, laddbox och ditt elavtal ger för att planera laddningen hemma.</p>
          <Link className="text-link" href="/energy-wizard">Öppna energiguiden <Arrow /></Link>
        </article>
        <article className="charging-service">
          <h3>Laddning för företag</h3>
          <p>Se hur ni kan samordna laddning, effekt och energiresurser.</p>
          <Link className="text-link" href="/energi">Se företagslösningen <Arrow /></Link>
        </article>
      </section>
    </main>
  );
}
