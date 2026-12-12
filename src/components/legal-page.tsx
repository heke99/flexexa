import Link from "next/link";
import type { ReactNode } from "react";
import { siteBrand } from "@/lib/site-brand";

export function LegalPage({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <main id="main" className="wrap legal-layout">
      <aside>
        <span className="eyebrow">Information &amp; villkor</span>
        <nav aria-label="Policyer">
          <Link href="/integritet">Integritetsinformation</Link>
          <Link href="/elbilsabonnemang/integritet">Tidigare intresseanmälningar</Link>
          <Link href="/cookies">Cookies &amp; lokal lagring</Link>
          <Link href="/villkor">Webbplatsens villkor</Link>
          <Link href="/kontakt">Kontakta oss</Link>
        </nav>
        <p className="fine">Version 1.1<br />Uppdaterad 2 november 2026</p>
      </aside>
      <article>
        <span className="eyebrow">{siteBrand.name}</span>
        <h1>{title}</h1>
        <p className="lead">{intro}</p>
        {children}
      </article>
    </main>
  );
}
