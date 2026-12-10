import type { MetadataRoute } from "next";
import { siteBrand } from "@/lib/site-brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: siteBrand.name,
    short_name: siteBrand.name,
    description: "Laddabonnemang och smart energistyrning.",
    lang: "sv",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: siteBrand.themeColor,
    theme_color: siteBrand.themeColor,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
