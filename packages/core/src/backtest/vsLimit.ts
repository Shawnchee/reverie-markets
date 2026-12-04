// Put vault vs a rolling limit buy, hour by hour, on CoinGecko hourly candles.
//
// Each hour, at the candle close S0:
//   put vault    sells a 1-hour put at K = S0 × (1 − otm), priced like the keeper prices it (Black-Scholes at
//                max(RV7, RV30) of trailing hourly closes, raised to the ask floor). P&L per token at the next
//                close S1: premium × premiumShare − max(K − S1, 0). Cash-settled: it never holds the token.
//   rolling limit  places a limit buy for 1 token at the same K, re-placed every hour. It fills if the next
//                candle's LOW touches K, buys at K and is marked at S1: P&L (S1 − K) if filled, else 0.
//
// So per hour: vault − limit = premium × share − max(S1 − K, 0) × [low ≤ K]. The limit wins when the price
// dips to K and recovers within the hour; the vault wins every hour it does not. Both lose the same when the
// hour closes below K. Returns are per hour on K (the USDC each side sets aside), summed, not compounded.
//
// Not modelled (disclosed in the UI): real buyers (the premium is our model price; shown at 100/50/0%),
// moves inside a candle beyond its low, fees and slippage, Jupiter Lend yield (only the vault earns it),
// and that a filled limit order holds tokens after the hour while the vault holds none.
import { pricingSigma } from "../pricing/vol.ts";
import { quoteSeries } from "../pricing/series.ts";

export interface Candles { t: number[]; l: number[]; c: number[] }

export interface VsLimitParams {
  otmBps: number;
  askFloorBps: number;
  /** Trailing closes needed before the first hour (RV30 needs 721). */
  warmup: number;
  premiumShares: number[];
}

export const VS_LIMIT_DEFAULTS: VsLimitParams = { otmBps: 100, askFloorBps: 5, warmup: 721, premiumShares: [1, 0.5, 0] };

export interface HourResult {
  t: number;
  s0: number;
  k: number;
  low: number;
  s1: number;
  premium: number;
  sigma: number;
  touched: boolean;
  /** Per token, USD. */
  putLoss: number;
  limitPnl: number;
}

export interface VsLimitSummary {
  hours: number;
  from: number;
  to: number;
  /** Sum of hourly returns on K, in %, per premium share (same order as params.premiumShares). */
  vaultReturnPct: number[];
  limitReturnPct: number;
  /** Hours where each side came out ahead at 100% premium. */
  vaultBetterHours: number;
  limitBetterHours: number;
  /** Hours closing below K: both lose, by the same amount. */
  closedBelowK: number;
  /** Hours that touched K and closed above it: the limit's best case. */
  touchedAndRecovered: number;
  /** Worst single hour for the vault at 100% premium, % of K. */
  worstVaultHourPct: number;
  avgPremiumPct: number;
}

export function vsLimit(candles: Candles, p: VsLimitParams = VS_LIMIT_DEFAULTS): { hours: HourResult[]; summary: VsLimitSummary } {
  const { t, l, c } = candles;
  if (t.length !== c.length || t.length !== l.length) throw new Error("candle arrays differ in length");
  const hours: HourResult[] = [];
  for (let i = p.warmup - 1; i + 1 < c.length; i++) {
    if (t[i + 1] - t[i] > 3600 * 1.5) continue; // gap in the data: skip rather than span it
    const s0 = c[i], s1 = c[i + 1], low = l[i + 1];
    const k = s0 * (1 - p.otmBps / 10_000);
    const { sigma } = pricingSigma(c.slice(Math.max(0, i + 1 - p.warmup), i + 1));
    const model = quoteSeries({ kind: "put", strike: k }, { spot: s0, t: 1 / 8760, sigma }).premium;
    const premium = Math.max(model, (k * p.askFloorBps) / 10_000);
    const touched = low <= k;
    hours.push({ t: t[i], s0, k, low, s1, premium, sigma, touched, putLoss: Math.max(k - s1, 0), limitPnl: touched ? s1 - k : 0 });
  }
  return { hours, summary: summarize(hours, p) };
}

export function summarize(hours: HourResult[], p: VsLimitParams): VsLimitSummary {
  const pct = (x: number, h: HourResult) => (x / h.k) * 100;
  const vault = (h: HourResult, share: number) => h.premium * share - h.putLoss;
  return {
    hours: hours.length,
    from: hours[0]?.t ?? 0,
    to: hours.length ? hours[hours.length - 1].t + 3600 : 0,
    vaultReturnPct: p.premiumShares.map((sh) => hours.reduce((a, h) => a + pct(vault(h, sh), h), 0)),
    limitReturnPct: hours.reduce((a, h) => a + pct(h.limitPnl, h), 0),
    vaultBetterHours: hours.filter((h) => vault(h, 1) > h.limitPnl + 1e-15).length,
    limitBetterHours: hours.filter((h) => h.limitPnl > vault(h, 1) + 1e-15).length,
    closedBelowK: hours.filter((h) => h.s1 < h.k).length,
    touchedAndRecovered: hours.filter((h) => h.touched && h.s1 >= h.k).length,
    worstVaultHourPct: hours.reduce((m, h) => Math.min(m, pct(vault(h, 1), h)), 0),
    avgPremiumPct: hours.length ? hours.reduce((a, h) => a + pct(h.premium, h), 0) / hours.length : 0,
  };
}
