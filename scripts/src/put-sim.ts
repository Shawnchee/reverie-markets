// EXPLORATORY (not pre-registered): weekly cash-secured put on the real price path.
// Premium is MODELLED (Black-Scholes at trailing 7-day realised vol; no implied vol exists for these
// tokens), so it assumes a buyer pays exactly that. Collateral = $10,000 USDC in Lend at 3.65%.
// Cash-settled at the week's last dust-filtered hourly close. Not a result of the product.
import path from "node:path";
import { PREREGISTERED, POOLS, dropDust, hourlyCloses, readCompactSeries, realisedVol, rollStarts, toCandles } from "@reverie/core";
import { ROOT } from "./lib.js";

const H = 3600;
const N = (x: number) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const bsPut = (S: number, K: number, T: number, s: number) => { const d1 = (Math.log(S / K) + (s * s * T) / 2) / (s * Math.sqrt(T)); return K * N(-(d1 - s * Math.sqrt(T))) - S * N(-d1); };
const strikeBelow = Number(process.argv[2] ?? 0.1);

for (const p of POOLS.filter((x) => x.slug !== "tslax-usdc")) {
  const hour = dropDust(toCandles(readCompactSeries(path.join(ROOT, "data/cache", p.slug, "ohlcv-hour.json"))), PREREGISTERED.dustUsd.hour).kept;
  const first = hour[0].t + 168 * H, last = hour.at(-1)!.t;
  let premium = 0, payout = 0, weeks = 0, assigned = 0;
  for (const t0 of rollStarts(first, last, 168)) {
    const g0 = hourlyCloses(hour, t0 - 168 * H, t0 - H);
    const sigma = realisedVol(g0.c) * Math.sqrt(8760);
    const S0 = hourlyCloses(hour, t0, t0).c[0];
    const ST = hourlyCloses(hour, t0 + 167 * H, t0 + 167 * H).c[0];
    const K = S0 * (1 - strikeBelow);
    const qty = 10_000 / K; // fully cash-secured
    premium += qty * bsPut(S0, K, 7 / 365, sigma);
    const pay = qty * Math.max(0, K - ST);
    payout += pay;
    if (pay > 0) assigned++;
    weeks++;
  }
  const ann = (x: number) => (x / 10_000) * (52 / weeks) * 100;
  const lend = 3.65;
  console.log(JSON.stringify({ pool: p.name, weeks, assigned, premiumAnnPct: +ann(premium).toFixed(1), payoutAnnPct: +ann(payout).toFixed(1), netOptionAnnPct: +ann(premium - payout).toFixed(1), withLendAnnPct: +(ann(premium - payout) + lend).toFixed(1) }));
}
