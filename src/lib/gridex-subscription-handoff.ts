import { createHash } from "node:crypto";
import { campaignRedirectHeaders, gridexSubscriptionsPath } from "./gridex-partner-transition.ts";

const sections = [
  { anchor: "#erbjudanden", title: "Erbjudanden" },
  { anchor: "#fragor", title: "Vanliga frågor" },
] as const;

const style = `
  :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #0c0f13; color: #f3f5f7; }
  body { margin: 0; }
  main { max-width: 34rem; margin: 0 auto; padding: 3rem 1.5rem; }
  h1 { margin-top: 0; }
  ul { padding-left: 1.25rem; }
  li + li { margin-top: .75rem; }
  a { color: #58e0e0; }
  a:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
`;

function cspHash(source: string) {
  return `'sha256-${createHash("sha256").update(source).digest("base64")}'`;
}

const allowedSections = sections.map(({ anchor }) => anchor);
const script = `const section = window.location.hash;
const allowed = ${JSON.stringify(allowedSections)};
window.location.replace(${JSON.stringify(gridexSubscriptionsPath)} + (allowed.includes(section) ? section : "#"));`;

export const gridexSubscriptionHandoffHeaders = {
  ...campaignRedirectHeaders,
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": [
    "default-src 'none'", `script-src ${cspHash(script)}`, `style-src ${cspHash(style)}`,
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, follow",
};

export function gridexSubscriptionHandoff(head: boolean) {
  const headers = gridexSubscriptionHandoffHeaders;
  if (head) return new Response(null, { headers });
  const links = sections.map(({ anchor, title }) => `<li><a href="${gridexSubscriptionsPath}${anchor}" rel="noreferrer">${title}</a></li>`).join("\n");
  return new Response(`<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Gridex Laddning</title>
  <style>${style}</style>
</head>
<body>
  <main>
    <h1>Laddabonnemang på Gridex</h1>
    <a href="${gridexSubscriptionsPath}" rel="noreferrer">Till Gridex Laddning</a>
    <ul>${links}</ul>
    <noscript>
      <p>Gridex laddsida använder JavaScript. <a href="/elbilsabonnemang?visa=flexexa">Läs laddinformationen på Flexexa</a>.</p>
    </noscript>
  </main>
  <script>${script}</script>
</body>
</html>`, { headers });
}
