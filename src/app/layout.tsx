import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Header, Footer } from "@/components/site";
import { CookiePreferences } from "@/components/cookie-preferences";
import { ServiceWorkerRegistration } from "@/components/service-worker-registration";
import { siteBrand } from "@/lib/site-brand";
import "./globals.css";

const geist = localFont({
  src: "./fonts/geist.woff2",
  variable: "--gridex-font",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://flexexa.com"),
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
  title: { default: siteBrand.name, template: "%s | " + siteBrand.name },
  description: siteBrand.description,
  openGraph: {
    title: siteBrand.name,
    siteName: siteBrand.name,
    description: siteBrand.description,
    locale: "sv_SE",
    type: "website",
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = { themeColor: siteBrand.themeColor };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="sv" className={geist.variable}>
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
