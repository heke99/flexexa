import { approvedPublication, formatOfferAmount, readPublicOffers } from "./publication.ts";
import { partnerCode } from "./code.ts";
import { chargingOfferNames } from "./presentation.ts";
import { publicChargingOfferUrl } from "../../lib/customer-portal-entry.ts";
import { campaignGuideRedirectFlag, campaignRedirectFlag, gridexCampaignGuideUrl, gridexCampaignUrl } from "../../lib/gridex-partner-transition.ts";

export const catalogVersion = approvedPublication.version;
export { partnerCode, partnerCodes, type PartnerCode } from "./code.ts";

export function partnerLinks(code: unknown) {
  const partner = partnerCode(code);
  if (!partner) return null;
  const attributed = (destination: string) => {
    const url = new URL(destination);
    url.searchParams.set("partner", partner);
    return url.href;
  };
  return {
    landing: process.env[campaignRedirectFlag] === "true" ? gridexCampaignUrl : `https://flexexa.com/partner/${partner}`,
    energyWizard: process.env[campaignGuideRedirectFlag] === "true" ? gridexCampaignGuideUrl : attributed("https://flexexa.com/energy-wizard"),
    orders: attributed(publicChargingOfferUrl("existingOrders")),
    standalone: attributed(publicChargingOfferUrl("standaloneOverview")),
    gridex: attributed(publicChargingOfferUrl("combined")),
  };
}

export function partnerCatalog(code: unknown, now = new Date()) {
  const partner = partnerCode(code);
  if (!partner) return null;
  const links = partnerLinks(partner)!;
  const release = readPublicOffers(now);
  if (!release) return null;
  const offer = {
    currency: release.currency,
    vat_included: release.vatIncluded,
    interval: release.interval,
    purchase_available: release.purchaseAvailable,
    availability_reason: release.availabilityReason,
    initial_binding_months: release.initialBindingMonths,
    notice_months: release.noticeMonths,
    renewal_months: release.renewalBindingMonths,
    renewal_binding_months: release.renewalBindingMonths,
    calendar_timezone: release.calendarTimezone,
    terms_version: release.termsVersion,
    terms_url: release.termsUrl,
  };
  return {
    version: release.version,
    partner_code: partner,
    integration_status: "public_handoff_only",
    customer_data_shared: false,
    attribution: "Public campaign source only; not verified identity, supply eligibility or a commission claim.",
    landing_url: links.landing,
    energy_wizard_url: links.energyWizard,
    offers: [
      { ...offer, id: "flexexa", name: chargingOfferNames.standalone, amount_minor: release.standardAmountMinor,
        price_condition: "Behåll ditt nuvarande elavtal.", url: links.standalone },
      { ...offer, id: "flexexa-gridex", name: chargingOfferNames.withElectricity, amount_minor: release.gridexAmountMinor,
        price_condition: `Rabattpriset gäller endast under bekräftad rabattgrundande elleverans från Gridex. Ordinarie pris ${formatOfferAmount(release.standardAmountMinor)} kr/månad. Gridex elavtal och avgifter faktureras separat.`,
        url: links.gridex },
    ],
  };
}
