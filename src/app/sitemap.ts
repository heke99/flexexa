import type { MetadataRoute } from "next";
import { informationRedirects } from "@/lib/gridex-partner-transition";

export const dynamic = "force-dynamic";

const publicPaths = [
  "", "/energi", "/utvecklare", "/energy-wizard", "/ladda", "/elbilsabonnemang",
  "/elbilsabonnemang/integritet", "/kontakt", "/integritet", "/cookies", "/villkor",
];

export default function sitemap(): MetadataRoute.Sitemap {
  const movedPaths = new Set<string>(informationRedirects
    .filter(({ search, flag }) => search === "" && process.env[flag] === "true")
    .map(({ source }) => source));

  return publicPaths.filter(path => !movedPaths.has(path)).map(path => ({
    url: `https://flexexa.com${path}`,
    changeFrequency: "monthly",
    priority: path ? 0.7 : 1,
  }));
}
