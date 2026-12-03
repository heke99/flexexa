const { createPublicKey, verify } = require("node:crypto");
const { isIP } = require("node:net");

const issuer = "https://oidc.vercel.com/div3rsa";
const audience = "https://vercel.com/div3rsa";
const subject = "owner:div3rsa:project:flexexa:environment:preview";
const part = /^[A-Za-z0-9_-]+$/;

async function checkSignature(keyId, segments, keySet) {
  const keys = await keySet();
  const matches = Array.isArray(keys?.keys) ? keys.keys.filter(key =>
    key.kid === keyId && key.kty === "RSA" && (!key.alg || key.alg === "RS256") && (!key.use || key.use === "sig")
  ) : [];
  if (matches.length !== 1) return false;
  const key = createPublicKey({ key: matches[0], format: "jwk" });
  return verify("RSA-SHA256", Buffer.from(segments.slice(0, 2).join(".")), key, Buffer.from(segments[2], "base64url"));
}

async function checkScope(token, keySet, now = Math.floor(Date.now() / 1000)) {
  if (typeof token !== "string" || token.length > 12_288) return false;
  const segments = token.split(".");
  if (segments.length !== 3 || !segments.every(value => part.test(value))) return false;
  const [header, claims] = segments.slice(0, 2).map(value => JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  if (header?.alg !== "RS256" || typeof header.kid !== "string" ||
      claims?.iss !== issuer || claims.aud !== audience || claims.sub !== subject ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
      (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now))) return false;
  return checkSignature(header.kid, segments, keySet);
}

async function fetchKeySet() {
  const response = await fetch(issuer + "/.well-known/jwks", { redirect: "error", signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw Error("JWKS unavailable");
  return response.json();
}

module.exports = async function probe(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  const forwardedIp = req.headers["x-vercel-forwarded-for"];
  const ingressSingleIp = typeof forwardedIp === "string" && isIP(forwardedIp.trim()) !== 0;
  let signedPreviewScope = false;
  try {
    signedPreviewScope = await checkScope(req.headers["x-vercel-oidc-token"], fetchKeySet);
  } catch {
    // Keep token contents and upstream errors out of the response and logs.
  }
  return res.status(signedPreviewScope ? 200 : 503).json({ signedPreviewScope, ingressSingleIp });
};
module.exports.checkScope = checkScope;
