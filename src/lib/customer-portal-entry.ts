import { isCustomerResourceId } from "./customer-accounts.ts";

const portalOrigin = "https://ladda.flexexa.com";
const gridexPortalOrigin = "https://ladda.gridex.se";
const destinations = {
  konto: "/",
  produkter: "/produkter",
  bestallningar: "/bestallningar",
  foretagsbestallningar: "/foretag/order",
  laddhistorik: "/historik",
} as const;
const publicOfferDestinations = {
  standalone: { legacy: "/elbilsabonnemang/flexexa", gridex: "/elbilsabonnemang/laddabonnemang" },
  standaloneOverview: { legacy: "/elbilsabonnemang/flexexa/orderoversikt", gridex: "/elbilsabonnemang/laddabonnemang/orderoversikt" },
  combined: { legacy: "/elbilsabonnemang/flexexa-gridex", gridex: "/elbilsabonnemang/el-och-laddning" },
  orders: { legacy: "/elbilsabonnemang", gridex: destinations.bestallningar },
  existingOrders: { legacy: destinations.bestallningar, gridex: destinations.bestallningar },
} as const;

type PortalEntry = keyof typeof destinations;

export function customerPortalEntry(entry: PortalEntry) {
  return `/app/${entry}`;
}

export function customerPortalUrl(entry: PortalEntry) {
  return new URL(destinations[entry], portalOrigin).href;
}

export function publicChargingOfferUrl(entry: keyof typeof publicOfferDestinations) {
  const configured = process.env.GRIDEX_PUBLIC_CHARGING_PORTAL_ORIGIN;
  const useGridex = configured === gridexPortalOrigin || configured === `${gridexPortalOrigin}/`;
  const paths = publicOfferDestinations[entry];
  return new URL(useGridex ? paths.gridex : paths.legacy, useGridex ? gridexPortalOrigin : portalOrigin).href;
}

export function customerPortalOrderUrl(orderId: string) {
  if (!isCustomerResourceId(orderId)) return null;
  const url = new URL(customerPortalUrl("bestallningar"));
  url.searchParams.set("order", orderId.toLowerCase());
  return url.href;
}

export function redirectToCustomerPortal(entry: PortalEntry) {
  // The portal owns its existing Auth and payment returns. Forward only the
  // fixed destination without reading incoming parameters.
  return new Response(null, {
    status: 307,
    headers: {
      Location: customerPortalUrl(entry),
      "Cache-Control": "no-store",
    },
  });
}
