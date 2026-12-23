/**
 * Minimal HS256 (HMAC-SHA256) JWTs on Web Crypto. n8n signs and verifies the same
 * format natively, so neither side needs custom crypto code inside a workflow.
 */
const encoder = new TextEncoder();
const LIFETIME_SECONDS = 300;

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const decode = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part)));

const importKey = (secret: string, usage: "sign" | "verify") => {
  if (secret.length < 32) throw new Error("Shared secrets must be at least 32 characters.");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
};

export async function signJwt(secret: string, audience: string, payload: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  const body = [{ alg: "HS256", typ: "JWT" }, { ...payload, aud: audience, iat: now, exp: now + LIFETIME_SECONDS }]
    .map((part) => toBase64Url(encoder.encode(JSON.stringify(part)))).join(".");
  const signature = await crypto.subtle.sign("HMAC", await importKey(secret, "sign"), encoder.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Returns the claims, or null for anything that is not a fresh token meant for `audience`. */
export async function verifyJwt(secret: string, audience: string, token: string): Promise<Record<string, unknown> | null> {
  const key = await importKey(secret, "verify");
  try {
    const [header, body, signature, extra] = token.split(".");
    if (!header || !body || !signature || extra !== undefined || decode(header).alg !== "HS256") return null;
    // crypto.subtle.verify compares in constant time.
    if (!(await crypto.subtle.verify("HMAC", key, fromBase64Url(signature), encoder.encode(`${header}.${body}`)))) return null;
    const claims = decode(body);
    const now = Math.floor(Date.now() / 1000);
    const fresh = typeof claims.exp === "number" && claims.exp > now && claims.exp <= now + LIFETIME_SECONDS + 60;
    return claims.aud === audience && fresh ? claims : null;
  } catch {
    return null;
  }
}
