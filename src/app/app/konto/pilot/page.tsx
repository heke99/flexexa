import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { customerPilotConfig } from "@/lib/customer-account-config";
import { customerPortalUrl } from "@/lib/customer-portal-entry";
import { CustomerAccounts } from "../oversikt/customer-accounts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kundpilot", robots: { index: false, follow: false } };

export default function CustomerPilotPage() {
  const config = customerPilotConfig();
  const portal = customerPortalUrl("konto");
  if (!config) redirect(portal);

  return <main id="main" className="wrap section">
    <h1>Kundpilot</h1>
    <CustomerAccounts {...config} emailOtpEnabled={false} startEmailCode={false} sandboxGlobalLogout={false} readOnly />
    <p><a className="text-link" href={portal}>Öppna ordinarie kundportal</a></p>
  </main>;
}
