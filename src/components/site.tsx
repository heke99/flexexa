import Image from "next/image";
import Link from "next/link";
import { CookieSettingsButton } from "@/components/cookie-preferences";
import { siteBrand } from "@/lib/site-brand";
import { SiteNav } from "./site-nav";

export function Arrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M5 15 15 5M5 5h10v10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function BrandLink() {
  return (
    <Link className="logo" href="/" aria-label={`${siteBrand.name} startsida`}>
      <span className="logo-icon" aria-hidden="true">
        <Image
          src="/icon.svg"
          alt=""
          width={30}
          height={30}
          unoptimized
          style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: "inherit" }}
        />
      </span>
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
        <Link className="button small" href="/kontakt">Kontakt <Arrow /></Link>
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
          <p>En del av Trafexa Nordic.</p>
        </div>
        <div>
          <span className="eyebrow">UTFORSKA</span>
          <a href="/energi">För företag</a>
          <Link href="/ladda">För bilförare</Link>
          <Link href="/elbilsabonnemang">Elbilsabonnemang</Link>
          <Link href="/energioptimering">Energioptimering</Link>
          <Link href="/app">Ladddemo</Link>
        </div>
        <div>
          <span className="eyebrow">KONTAKT</span>
          <a href={siteBrand.chargingSupportUrl}>Gridex kundservice</a>
          <Link href="/kontakt">Partnerdialog</Link>
          <Link href="/utvecklare">Partner-API</Link>
        </div>
      </div>
      <div className="wrap footer-bottom">
        <span>© {new Date().getFullYear()} {siteBrand.name} / Trafexa Nordic</span>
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
    <div className="energy-graphic" aria-label="Illustration av hur laddning, batteri och energiresurser kan samordnas">
      <div className="graphic-top">
        <span>ENERGISYSTEM</span>
        <span className="graphic-status"><i /> SAMORDNAD ENERGI</span>
      </div>
      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <div className="orbit orbit-three" />
      <svg className="connections" viewBox="0 0 500 500" aria-hidden="true">
        <path d="M250 250 L120 150 M250 250 L390 130 M250 250 L390 350 M250 250 L120 380" stroke="currentColor" strokeDasharray="5 9" fill="none" />
      </svg>
      <div className="energy-core">
        <Image src="/icon.svg" alt="" width={40} height={40} unoptimized />
        <small>{siteBrand.name}</small>
      </div>
      <div className="node node-car"><span>↯</span><small>LADDNING</small></div>
      <div className="node node-solar"><span>☀</span><small>SOLENERGI</small></div>
      <div className="node node-battery"><span>▤</span><small>BATTERI</small></div>
      <div className="node node-grid"><span>⌁</span><small>ELNÄT</small></div>
      <div className="graphic-bottom">
        <span>ANSLUT. SAMORDNA. OPTIMERA.</span>
      </div>
    </div>
  );
}
