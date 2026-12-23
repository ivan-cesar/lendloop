// Writes n8n/.local (gitignored): workflows with your Convex URL, plus the two
// credentials to import. Delete n8n/.local/credentials.json after the import.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const { CONVEX_SITE_URL, CONVEX_TO_N8N_SECRET, N8N_TO_CONVEX_SECRET } = process.env;
if (!/^https?:\/\/[^/]+$/.test(CONVEX_SITE_URL ?? "")) throw new Error("Set CONVEX_SITE_URL, without a trailing slash");
for (const secret of [CONVEX_TO_N8N_SECRET, N8N_TO_CONVEX_SECRET]) {
  if ((secret ?? "").length < 32) throw new Error("Both shared secrets must be at least 32 characters");
}
if (CONVEX_TO_N8N_SECRET === N8N_TO_CONVEX_SECRET) throw new Error("Use a different secret for each direction");

const root = new URL("../n8n/", import.meta.url);
mkdirSync(new URL(".local/workflows/", root), { recursive: true });
for (const file of readdirSync(new URL("workflows/", root))) {
  const source = readFileSync(new URL(`workflows/${file}`, root), "utf8");
  writeFileSync(new URL(`.local/workflows/${file}`, root), source.replaceAll("https://YOUR-DEPLOYMENT.convex.site", CONVEX_SITE_URL));
}
const credential = (id, name, secret) => ({ id, name, type: "jwtAuth", data: { keyType: "passphrase", secret, algorithm: "HS256" } });
writeFileSync(new URL(".local/credentials.json", root), JSON.stringify([
  credential("lendloopFromConv", "LendLoop Convex to n8n", CONVEX_TO_N8N_SECRET),
  credential("lendloopToConvex", "LendLoop n8n to Convex", N8N_TO_CONVEX_SECRET),
]), { mode: 0o644 });
console.log("Rendered to n8n/.local");
