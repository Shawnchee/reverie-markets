// Refresh the keyless fallback in data/snapshots/ from a running app that has a CoinGecko key.
//   pnpm app            (in another terminal, with COINGECKO_API_KEY in .env)
//   pnpm snapshot [http://localhost:3000] [--tokens-only]
// Writes token checks for the create page's example mints, the price chart for every vault with series,
// and the vault-vs-limit comparison for every put vault. The files hold CoinGecko-derived data only (no keys); the app labels them as cached.
import fs from "node:fs";
import path from "node:path";

const ARGS = process.argv.slice(2).filter((a) => a !== "--");
const TOKENS_ONLY = ARGS.includes("--tokens-only"); // leave chart-* and compare-* (the video quotes them) untouched
const BASE = ARGS.find((a) => !a.startsWith("--")) ?? "http://localhost:3000";
const OUT = path.resolve(import.meta.dirname, "../../data/snapshots");
const MINTS = [
  "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL", // MET
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", // BONK
  "A8C3xuqscfmyLrte3VmTqrAq8kgMASius9AFNANwpump", // FWOG (refused: too small)
];

async function get(p: string) {
  const r = await fetch(BASE + p);
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${r.status} ${j.error}`);
  if (j.cached) throw new Error(`${p}: the app served a snapshot; start it with COINGECKO_API_KEY set`);
  return j;
}

fs.mkdirSync(OUT, { recursive: true });
const write = (name: string, v: unknown) => {
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(v) + "\n");
  console.log("wrote", name);
};
for (const m of MINTS) write(`token-${m}`, await get(`/api/token?mint=${m}`));
if (TOKENS_ONLY) process.exit(0);
const { vaults } = await get("/api/vaults");
const seen = new Set<string>();
for (const v of vaults as { address: string; coinId: string; kind: string; minOtmBps: number; series: unknown[] }[]) {
  if (v.series.length) write(`chart-${v.address}`, await get(`/api/chart?vault=${v.address}`));
  const k = `${v.coinId}-${v.minOtmBps}`;
  if (v.kind !== "put" || seen.has(k)) continue;
  seen.add(k);
  write(`compare-${k}`, await get(`/api/compare?coin=${v.coinId}&otm=${v.minOtmBps}`));
}
