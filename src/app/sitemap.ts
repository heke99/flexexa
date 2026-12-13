import type { MetadataRoute } from "next";

export const dynamic = "force-dynamic";

const publicPaths = [
  "", "/energi", "/utvecklare", "/energy-wizard", "/ladda", "/elbilsabonnemang",
  "/elbilsabonnemang/integritet", "/kontakt", "/integritet", "/cookies", "/villkor",
];

export default function sitemap(): MetadataRoute.Sitemap {
  const fleetMoved = process.env.FLEXEXA_GRIDEX_FLEET_INFO_REDIRECT === "true";
  return publicPaths.filter(path => !fleetMoved || path !== "/energi").map(path => ({
    url: `https://flexexa.com${path}`,
    changeFrequency: "monthly",
    priority: path ? 0.7 : 1,
  }));
}
