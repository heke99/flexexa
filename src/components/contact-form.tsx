"use client";

import Link from "next/link";
import { useState } from "react";
import { siteBrand } from "@/lib/site-brand";

export function ContactForm({ interest }: { interest: "Partnerskap" | "Smart energistyrning" }) {
  const [prepared, setPrepared] = useState(false);
  const contactLink = `mailto:${siteBrand.contactEmail}`;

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
      data.get("message"),
    ].join("\n");
    window.location.href = `mailto:${siteBrand.contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setPrepared(true);
  }

  return (
    <form className="contact-form" onSubmit={submit}>
      <h2>Skriv till oss</h2>
      <div className="form-grid">
        <label>Namn<input name="name" autoComplete="name" required maxLength={100} /></label>
        <label>Företag<input name="company" autoComplete="organization" maxLength={150} /></label>
      </div>
      <label>E-post<input name="email" type="email" autoComplete="email" required maxLength={200} /></label>
      <label>
        Jag vill fråga om
        <select name="interest" defaultValue={interest}>
          <option>Partnerskap</option>
          <option>Smart energistyrning</option>
          <option>Laddabonnemang</option>
          <option>Bilhandel &amp; distribution</option>
          <option>Annat</option>
        </select>
      </label>
      <label>Meddelande<textarea name="message" rows={5} required maxLength={3000} /></label>
      <p className="fine">Formuläret förbereder ett utkast i ditt mejlprogram. Undvik att skriva känsliga personuppgifter.</p>
      <p className="fine legal-note">Trafexa Nordic hanterar din förfrågan. Läs <Link href="/integritet">integritetsinformationen</Link>.</p>
      <button className="button primary" type="submit">Förbered mejl <span aria-hidden="true">↗</span></button>
      {prepared && (
        <p className="form-status" role="status">Skicka utkastet från ditt mejlprogram. Du kan också mejla direkt till <a href={contactLink}>{siteBrand.contactEmail}</a>.</p>
      )}
    </form>
  );
}
