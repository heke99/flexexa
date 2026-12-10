import Image from "next/image";
import Link from "next/link";
import { SiteNav } from "./site-nav";
import { CookieSettingsButton } from "@/components/cookie-preferences";
import { siteBrand } from "@/lib/site-brand";

export function Arrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M5 15 15 5M5 5h10v10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function BrandLink() {
  return (
    <Link className="logo" href="/">
      <Image src="/icon.svg" width={38} height={38} alt="" unoptimized />
      {siteBrand.name}
    </Link>
  );
}

export function Header() {
  return (
    <header className="site-header">
      <div className="wrap header-inner">
        <BrandLink />
        <SiteNav />
        <Link className="button small header-contact" href="/kontakt">Kontakta oss <Arrow /></Link>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="wrap footer-grid">
        <div>
          <BrandLink />
          <p>Trafexa Nordic AB är avtalspart för laddabonnemanget.</p>
        </div>
        <div>
          <Link href="/elbilsabonnemang">Laddabonnemang</Link>
          <Link href="/energy-wizard">Energiguide</Link>
          <Link href="/energi">För företag</Link>
          <a href="https://gridex.se/elavtal">Gridex elavtal</a>
        </div>
        <div>
          <Link href="/kontakt">Kontakt</Link>
          <a href={"mailto:" + siteBrand.contactEmail}>{siteBrand.contactEmail}</a>
          <Link href="/utvecklare">Partner-API</Link>
        </div>
      </div>
      <div className="wrap footer-bottom">
        <span>© {new Date().getFullYear()} {siteBrand.name}</span>
        <nav className="footer-legal" aria-label="Juridisk information">
          <Link href="/integritet">Integritet</Link>
          <Link href="/cookies">Cookies</Link>
          <CookieSettingsButton />
          <Link href="/villkor">Villkor</Link>
        </nav>
      </div>
    </footer>
  );
}

export function EnergyGraphic() {
  return (
    <div className="energy-graphic" role="img" aria-label="Laddning, solenergi, batteri och elnät kan samordnas">
      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <div className="orbit orbit-three" />
      <svg className="connections" viewBox="0 0 500 500" aria-hidden="true">
        <path d="M250 250 L120 150 M250 250 L390 130 M250 250 L390 350 M250 250 L120 380" stroke="currentColor" strokeDasharray="5 9" fill="none" />
      </svg>
      <div className="energy-core">
        <Image src="/icon.svg" width={48} height={48} alt="" unoptimized />
      </div>
      <div className="node node-car"><span aria-hidden="true">↯</span><small>Laddning</small></div>
      <div className="node node-solar"><span aria-hidden="true">☀</span><small>Solenergi</small></div>
      <div className="node node-battery"><span aria-hidden="true">▤</span><small>Batteri</small></div>
      <div className="node node-grid"><span aria-hidden="true">⌁</span><small>Elnät</small></div>
    </div>
  );
}
