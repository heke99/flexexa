import type { Metadata } from "next";
import { ContactForm } from "@/components/contact-form";
import { siteBrand } from "@/lib/site-brand";

export const metadata: Metadata = { title: "Kontakt och partnerdialog" };

export default async function ContactPage({
  searchParams,
}: {
  searchParams: Promise<{ intresse?: string | string[] }>;
}) {
  const { intresse } = await searchParams;

  return (
    <main id="main">
      <section className="wrap section contact-layout">
        <div>
          <h1>Kontakta <em>{siteBrand.name}</em></h1>
          <p className="lead">Få hjälp med ditt laddkonto, abonnemang eller din faktura hos Gridex kundservice.</p>
          <a className="contact-email" href={siteBrand.chargingSupportUrl}>Kontakta Gridex kundservice</a>
          <div className="notice">
            <strong>Partnerdialog</strong>
            <p>Använd formuläret för frågor om energistyrning, laddsamarbeten och distribution.</p>
          </div>
        </div>
        <ContactForm interest={intresse === "energi" ? "Smart energistyrning" : "Partnerskap"} />
      </section>
    </main>
  );
}
