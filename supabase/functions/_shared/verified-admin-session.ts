// Decode claims only after Supabase Auth has accepted this exact access token.
export function verifiedAdminSession(token: string, actor: string, origin: string) {
 try {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 16384) return null;
  const claims = JSON.parse(atob(parts[1]!.replaceAll("-", "+").replaceAll("_", "/")));
  const now = Math.floor(Date.now() / 1000);
  if (claims?.sub !== actor || claims.iss !== new URL(origin).origin + "/auth/v1" ||
   !(claims.aud === "authenticated" || (Array.isArray(claims.aud) && claims.aud.includes("authenticated"))) ||
   claims.role !== "authenticated" || (claims.aal !== "aal1" && claims.aal !== "aal2") || claims.is_anonymous === true ||
   Object.hasOwn(claims, "client_id") || (Array.isArray(claims.amr) && claims.amr.some((entry:unknown) => entry && typeof entry === "object" && "method" in entry && entry.method === "recovery")) ||
   !Number.isInteger(claims.exp) || claims.exp <= now || !Number.isInteger(claims.iat) || claims.iat > now + 30 ||
   (claims.nbf !== undefined && (!Number.isInteger(claims.nbf) || claims.nbf > now)) ||
   typeof claims.session_id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(claims.session_id)) return null;
  return { actor, session: claims.session_id as string, assurance: claims.aal as "aal1" | "aal2", expires: claims.exp as number };
 } catch {
  return null;
 }
}
