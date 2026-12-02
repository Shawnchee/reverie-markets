// pnpm tsx src/put-vs-limit.ts
// ILLUSTRATIVE historical calculation (not a pre-registered backtest). The proposition: a user who would
// place a buy-limit 10% below price instead sells a weekly cash-secured put at that strike.
//   Limit order: $10,000 USDC idle. If the week's low touches K, it buys at K; marked at the week's close.
//   Put vault:   $10,000 USDC in Lend. Sells qty = 10,000/K puts at strike K for premium m × Black-Scholes
//                at trailing 30-day realised vol (CoinGecko). Pays max(K − S_T, 0) per unit at expiry.
// Weeks are independent and non-overlapping. Premium is MODELLED: no implied vol exists; m ∈ {0.5, 0.75, 1.0}
// says how much of the model price a buyer pays. Data by CoinGecko API (coin-level hourly OHLC).
import path from "node:path";
import { ATTRIBUTION, CoinGeckoClient } from "@reverie/core";
import { ROOT } from "./lib.js";

const H = 3600, D = 86400, W = 7 * D;
const COINS = [
  { id: "solana", name: "SOL" },
  { id: "jupiter-exchange-solana", name: "JUP" },
  { id: "bonk", name: "BONK" },
  { id: "pump-fun", name: "PUMP" },
];
const FROM = Date.UTC(2024, 1, 1) / 1000; // 1 Feb 2024
const SPREAD_LONG_BELOW = 0.2, SPREAD_CAP = 0.25, STRIKE_BELOW = 0.1, LEND_APY = 0.0365, VOL_DAYS = 30, MULTS = [0.5, 0.75, 1.0];

const N = (x: number) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp((-x * x) / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const bsPut = (S: number, K: number, T: number, s: number) => { const d1 = (Math.log(S / K) + (s * s * T) / 2) / (s * Math.sqrt(T)); return K * N(-(d1 - s * Math.sqrt(T))) - S * N(-d1); };

type Bar = { t: number; h: number; l: number; c: number };

async function hourly(cg: CoinGeckoClient, id: string, from: number, to: number): Promise<Bar[]> {
  const out = new Map<number, Bar>();
  for (let a = from; a < to; a += 30 * D) {
    const b = Math.min(a + 30 * D, to);
    const closed = b < Date.now() / 1000 - 2 * D; // CoinGecko may revise the last 2 days
    const r = await cg.get<number[][]>(`/coins/${id}/ohlc/range`, { vs_currency: "usd", from: a, to: b, interval: "hourly" }, { ttlMs: closed ? Infinity : 0 });
    for (const [ms, , h, l, c] of r.data) out.set(ms / 1000, { t: ms / 1000, h, l, c }); // ms = candle close time
  }
  return [...out.values()].sort((x, y) => x.t - y.t);
}

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const pct = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}%`;

async function main() {
  const cg = new CoinGeckoClient({ cacheDir: path.join(ROOT, "data/cache/raw") });
  if (!cg.hasKey) throw new Error("needs COINGECKO_API_KEY (coin-level ohlc/range is Analyst+)");
  const now = Math.floor(Date.now() / 1000);
  const lendWeek = 10_000 * ((1 + LEND_APY) ** (7 / 365) - 1);
  const rows: string[] = [];
  const split: string[] = [];
  const cmp: string[] = [];
  for (const coin of COINS) {
    const bars = await hourly(cg, coin.id, FROM, now);
    const closeAt = (t: number) => { let lo = 0, hi = bars.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bars[m].t <= t) lo = m; else hi = m - 1; } return bars[lo]; };
    const weeks: { lim: number; put: Record<number, number>; filled: boolean; assigned: boolean; fair: number; lendWeek: number; crash: number; rebound: number; spr: Record<number, number> }[] = [];
    for (let t0 = bars[0].t + VOL_DAYS * D; t0 + W <= bars.at(-1)!.t; t0 += W) {
      const hist = bars.filter((b) => b.t > t0 - VOL_DAYS * D && b.t <= t0);
      if (hist.length < VOL_DAYS * 24 * 0.9) continue; // skip sparse windows
      const r = hist.slice(1).map((b, i) => Math.log(b.c / hist[i].c));
      const mu = r.reduce((a, b) => a + b, 0) / r.length;
      const sigma = Math.sqrt(r.reduce((a, b) => a + (b - mu) ** 2, 0) / (r.length - 1)) * Math.sqrt(8760);
      const S0 = closeAt(t0).c, ST = closeAt(t0 + W).c, K = S0 * (1 - STRIKE_BELOW), qty = 10_000 / K;
      const low = Math.min(...bars.filter((b) => b.t > t0 && b.t <= t0 + W).map((b) => b.l));
      const filled = low <= K;
      const fair = qty * bsPut(S0, K, 7 / 365, sigma);
      const pay = qty * Math.max(K - ST, 0);
      // Put credit spread: sell K, buy K2 = 80% of S0. Max loss per unit = K − K2. At most SPREAD_CAP of the
      // vault at risk per week; the whole $10,000 still sits in Lend.
      const K2 = S0 * (1 - SPREAD_LONG_BELOW), qs = (SPREAD_CAP * 10_000) / (K - K2);
      const sFair = qs * (bsPut(S0, K, 7 / 365, sigma) - bsPut(S0, K2, 7 / 365, sigma));
      const sPay = qs * Math.min(Math.max(K - ST, 0), K - K2);
      const spr: Record<number, number> = {};
      for (const m of MULTS) spr[m] = m * sFair + lendWeek - sPay;
      const put: Record<number, number> = {};
      for (const m of MULTS) put[m] = m * fair + lendWeek - pay;
      weeks.push({ lim: filled ? qty * (ST - K) : 0, put, filled, assigned: pay > 0, fair, lendWeek, crash: -pay, rebound: filled && ST >= K ? qty * (ST - K) : 0, spr });
    }
    const ann = (xs: number[]) => (xs.reduce((a, b) => a + b, 0) / xs.length / 10_000) * 52 * 100;
    const lim = weeks.map((w) => w.lim);
    const first = new Date((bars[0].t + VOL_DAYS * D) * 1000).toISOString().slice(0, 10);
    const p075 = weeks.map((w) => w.put[0.75]);
    rows.push(`| ${coin.name} | ${first} → now, ${weeks.length} wk | ${pct(ann(lim))} | ${MULTS.map((m) => pct(ann(weeks.map((w) => w.put[m])))).join(" / ")} | ${pct(ann(weeks.map((w) => w.put[0.75] - w.lim)))} | ${weeks.filter((w) => w.filled).length} / ${weeks.filter((w) => w.assigned).length} | ${pct((Math.min(...lim) / 10_000) * 100)} / ${pct((Math.min(...p075) / 10_000) * 100)} | ${weeks.filter((w) => w.put[0.75] > w.lim).length}/${weeks.length} | ${pct((median(p075) / 10_000) * 52 * 100)} |`);
    console.error(`${coin.name}: ${bars.length} hourly bars, ${weeks.length} weeks`);
    const worst = (xs: number[]) => pct((Math.min(...xs) / 10_000) * 100);
    const beat = (f: (w: (typeof weeks)[number]) => number) => `${weeks.filter((w) => f(w) > w.lim).length}/${weeks.length}`;
    cmp.push(`| ${coin.name} | 0% / ${pct(ann(lim))} / ${worst(lim)} | ${pct(ann(weeks.map((w) => w.put[1.0])))} / ${pct(ann(weeks.map((w) => w.put[0.75])))} / ${worst(weeks.map((w) => w.put[1.0]))} / ${beat((w) => w.put[1.0])} | ${pct(ann(weeks.map((w) => w.spr[1.0])))} / ${pct(ann(weeks.map((w) => w.spr[0.75])))} / ${worst(weeks.map((w) => w.spr[1.0]))} / ${beat((w) => w.spr[1.0])} |`);
    split.push(`| ${coin.name} | 0% | ${pct(ann(weeks.map((w) => 0.75 * w.fair + w.lendWeek)))} / ${pct(ann(weeks.map((w) => w.fair + w.lendWeek)))} | ${pct(ann(weeks.map((w) => w.crash)))} (both) | ${pct(ann(weeks.map((w) => w.rebound)))} | ${pct(ann(weeks.map((w) => w.put[0.75] - w.lim)))} / ${pct(ann(weeks.map((w) => w.put[1.0] - w.lim)))} |`);
  }
  console.log(`| Token | Window | Limit order (annualised) | Put vault @ 0.5× / 0.75× / 1.0× fair premium | Put (0.75×) minus limit | Weeks limit filled / put assigned | Worst week: limit / put (0.75×) | Weeks put beat limit | Put median week, annualised |`);
  console.log(`|---|---|---|---|---|---|---|---|---|`);
  for (const r of rows) console.log(r);
  console.log(`\n| Token | Limit income while waiting | Put income (premium + Lend) @ 0.75× / 1.0× | Loss when price ends below K | Rebound gain only the limit keeps | Put − limit @ 0.75× / 1.0× |`);
  console.log(`|---|---|---|---|---|---|`);
  for (const r of split) console.log(r);
  console.log(`\n| Token | Limit order: income / total / worst week | Put (10% below): total @1.0× / @0.75× / worst week / weeks beat limit | Put spread (10%/20% below, 25% at risk): total @1.0× / @0.75× / worst week / weeks beat limit |`);
  console.log(`|---|---|---|---|`);
  for (const r of cmp) console.log(r);
  console.log(`\nLend-only: ${pct(LEND_APY * 100)}. ${ATTRIBUTION}. CoinGecko calls this run: ${cg.calls}.`);
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
