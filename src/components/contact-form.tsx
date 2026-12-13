"use client";

import Link from "next/link";
import { useState } from "react";
import { siteBrand } from "@/lib/site-brand";

export function ContactForm({ interest }: { interest: "Partnerskap" | "Smart energistyrning" }) {
  const [draftUrl, setDraftUrl] = useState<string | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const subject = `${siteBrand.name} — ${data.get("interest")}`;
    const body = [
      `Namn: ${data.get("name")}`,
      `Företag: ${data.get("company") || "—"}`,
      `E-post: ${data.get("email")}`,
      `Intresse: ${data.get("interest")}`,
      "",
      String(data.get("message")),
    ].join("\n");
    const url = `mailto:${siteBrand.supportEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setDraftUrl(url);
    window.open(url, "_blank", "noopener");
  }

  return (
    <form className="contact-form" onSubmit={submit}>
      <h2>Berätta vad ni har i tankarna.</h2>
      <div className="form-grid">
        <label>Namn<input name="name" autoComplete="name" required maxLength={100} /></label>
        <label>Företag<input name="company" autoComplete="organization" maxLength={150} /></label>
      </div>
      <label>E-post<input name="email" type="email" autoComplete="email" required maxLength={200} /></label>
      <label>Jag vill prata om<select name="interest" defaultValue={interest}>
        <option>Partnerskap</option>
        <option>Smart energistyrning</option>
        <option>Laddabonnemang</option>
        <option>Bilhandel & distribution</option>
        <option>Annat</option>
      </select></label>
      <label>Meddelande<textarea name="message" rows={5} required maxLength={3000} /></label>
      <p className="fine">Formuläret förbereder ett mejl i ditt mejlprogram. Inget skickas eller sparas av webbplatsen. Undvik känsliga personuppgifter.</p>
      <p className="fine legal-note">Läs hur Trafexa Nordic AB hanterar personuppgifter i <Link href="/integritet">integritetsinformationen för Gridex Laddning</Link>. En kontaktförfrågan är ingen beställning.</p>
      <button className="button primary" type="submit">Förbered mejl <span aria-hidden="true">↗</span></button>
      {draftUrl && <p className="form-status" role="status">Ditt mejlprogram har ombetts öppna ett utkast. Skicka det därifrån. Om inget öppnades kan du <a href={draftUrl} target="_blank" rel="noopener">öppna ett mejlutkast</a>.</p>}
    </form>
  );
}
