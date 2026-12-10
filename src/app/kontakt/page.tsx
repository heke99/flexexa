import type { Metadata } from "next";
import { ContactForm } from "@/components/contact-form";
import { siteBrand } from "@/lib/site-brand";

export const metadata: Metadata = { title: "Kontakt" };

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ intresse?: string | string[] }> }) {
  const { intresse } = await searchParams;

  return (
    <main id="main">
      <section className="wrap section contact-layout">
        <div>
          <h1>Kontakta {siteBrand.name}</h1>
          <p className="lead">Fråga oss om laddabonnemang, företagsladdning eller partnersamarbeten.</p>
          <p className="notice">Beskriv gärna vilka fordon, laddplatser eller energiresurser frågan gäller.</p>
        </div>
        <ContactForm interest={intresse === "energi" ? "Smart energistyrning" : "Partnerskap"} />
      </section>
    </main>
  );
}
