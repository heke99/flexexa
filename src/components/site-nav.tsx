"use client";

import Link from "next/link";
import {usePathname} from "next/navigation";
import { customerPortalEntry } from "@/lib/customer-portal-entry";

const links = [
  ["/energi", "För företag"],
  ["/ladda", "För bilförare"],
  ["/elbilsabonnemang", "Elbilsabonnemang"],
  ["/energy-wizard", "Energioptimering"],
] as const;

export function SiteNav() {
  const pathname = usePathname();
  return <nav aria-label="Huvudnavigation">
    {links.map(([href, label]) => {
      const current = pathname === href || pathname.startsWith(href + "/") ? "page" : undefined;
      // A document navigation can follow the opt-in redirect to Gridex.
      return href === "/energi" || href === "/ladda" || href === "/elbilsabonnemang"
        ? <a key={href} href={href} aria-current={current}>{label}</a>
        : <Link key={href} href={href} aria-current={current}>{label}</Link>;
    })}
    <a href={customerPortalEntry("konto")} className="nav-account">Mitt konto</a>
  </nav>;
}
