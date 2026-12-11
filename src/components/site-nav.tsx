"use client";

import Link from "next/link";
import {usePathname} from "next/navigation";
import { customerPortalEntry } from "@/lib/customer-portal-entry";

const links = [
  ["/ladda", "Laddning"],
  ["/elbilsabonnemang", "Laddabonnemang"],
  ["/energy-wizard", "Energiguide"],
  ["/energi", "För företag"],
] as const;

export function SiteNav() {
  const pathname = usePathname();
  return <nav aria-label="Huvudnavigation">
    {links.map(([href, label]) => {
      const current = pathname === href || pathname.startsWith(href + "/") ? "page" : undefined;
      // A document navigation lets the domain transition respond with its HTTP redirect.
      return href === "/ladda"
        ? <a key={href} href={href} aria-current={current}>{label}</a>
        : <Link key={href} href={href} aria-current={current}>{label}</Link>;
    })}
    <a href={customerPortalEntry("konto")} className="nav-account">Mina sidor</a>
  </nav>;
}
