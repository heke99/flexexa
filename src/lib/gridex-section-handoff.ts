import { createHash } from "node:crypto";
import { campaignRedirectHeaders, gridexDeveloperUrl, gridexSubscriptionsPath } from "./gridex-partner-transition.ts";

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

type SectionHandoff = {
  location: string;
  title: string;
  heading: string;
  linkText: string;
  sections: ReadonlyArray<{ anchor: string; title: string }>;
  fallback?: string;
};

function sectionHandoff({ location, title, heading, linkText, sections, fallback }: SectionHandoff) {
  const allowedSections = sections.map(({ anchor }) => anchor);
  const script = `const section = window.location.hash;
const allowed = ${JSON.stringify(allowedSections)};
window.location.replace(${JSON.stringify(location)} + (allowed.includes(section) ? section : "#"));`;
  const headers = {
    ...campaignRedirectHeaders,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": [
      "default-src 'none'", `script-src ${cspHash(script)}`, `style-src ${cspHash(style)}`,
      "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, follow",
  };
  const links = sections.map(({ anchor, title }) => `<li><a href="${location}${anchor}" rel="noreferrer">${title}</a></li>`).join("\n");
  const html = `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>${title}</title>
  <style>${style}</style>
</head>
<body>
  <main>
    <h1>${heading}</h1>
    <a href="${location}" rel="noreferrer">${linkText}</a>
    <ul>${links}</ul>
    ${fallback ? `<noscript>${fallback}</noscript>` : ""}
  </main>
  <script>${script}</script>
</body>
</html>`;
  return { headers, respond: (head: boolean) => new Response(head ? null : html, { headers }) };
}

const subscription = sectionHandoff({
  location: gridexSubscriptionsPath, title: "Gridex Laddning",
  heading: "Laddabonnemang på Gridex", linkText: "Till Gridex Laddning",
  sections: [
    { anchor: "#erbjudanden", title: "Erbjudanden" },
    { anchor: "#fragor", title: "Vanliga frågor" },
  ],
  fallback: '<p>Gridex laddsida använder JavaScript. <a href="/elbilsabonnemang?visa=webb">Läs om laddabonnemanget</a>.</p>',
});

const developer = sectionHandoff({
  location: gridexDeveloperUrl, title: "Gridex utvecklarsida",
  heading: "Partner-API på Gridex", linkText: "Till Gridex utvecklarsida",
  sections: [{ anchor: "#planering", title: "Energiplanering för företag" }],
  fallback: '<p><a href="/utvecklare?visa=webb">Läs dokumentationen här</a>.</p>',
});

export function gridexSectionHandoff(page: string) {
  if (page === "laddabonnemang") return subscription;
  if (page === "utvecklare") return developer;
}
