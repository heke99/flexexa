import type { Metadata, Viewport } from "next";
import { CookiePreferences } from "@/components/cookie-preferences";
import { ServiceWorkerRegistration } from "@/components/service-worker-registration";
import { Footer, Header } from "@/components/site";
import { siteBrand } from "@/lib/site-brand";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://flexexa.com"),
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
  title: { default: siteBrand.name, template: `%s | ${siteBrand.name}` },
  description: siteBrand.description,
  applicationName: siteBrand.name,
  openGraph: {
    title: siteBrand.name,
    siteName: siteBrand.name,
    description: siteBrand.description,
    locale: "sv_SE",
    type: "website",
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = { themeColor: "#123c35" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="sv">
      <body>
        <a className="skip-link" href="#main">Hoppa till innehåll</a>
        <Header />
        {children}
        <Footer />
        <CookiePreferences />
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
