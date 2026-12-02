// Deploy / park policy (PRD §7). One module, used by both the keeper and the backtester.
//
//   z = ln(P / hi) / (σ · √H)
//   P  = current price (on-chain active bin price live; candle close in backtests)
//   hi = top of the buy zone, σ = realised volatility per √hour,
//   H = fixed look-ahead (v2, 24 h) or hours to the next roll (v1)
// Deploy the main tranche when z < zDeploy; park it when z > zPark; in between keep the current
// state (hysteresis). The resting tranche is always deployed.
//
// σ is from hourly closes. Hours with no trade have no CoinGecko candle; they are forward-filled
// (price unchanged = zero return), which is what a no-trade hour means for a DLMM price.

import type { Candle } from "./coingecko/onchain.ts";

export interface PolicyParams {
  zDeploy: number;
  zPark: number;
  /** Fraction of vault USDC that always stays in the range (0..1). */
  restingFraction: number;
  /** Look-back for realised volatility, in hours. */
  volWindowHours: number;
  /** v2: fixed look-ahead H in hours ("can price reach the zone before the keeper acts again?").
   * When unset, H = hours left to the roll (v1 behaviour, kept so v1 can be reproduced). */
  lookaheadHours?: number;
}

/** Pre-registered defaults from the PRD (2 Dec 2026). Do not tune these to the backtest silently. */
export const DEFAULT_POLICY: PolicyParams = { zDeploy: 1.0, zPark: 1.5, restingFraction: 0.25, volWindowHours: 168 };

export type Mode = "parked" | "deployed";

/** Hourly closes on a regular grid from `from` to `to` (unix s, hour-aligned), forward-filling gaps. */
export function hourlyCloses(candles: Candle[], from: number, to: number): { t: number[]; c: number[] } {
  const H = 3600;
  const byT = new Map(candles.map((k) => [k.t, k.c]));
  const sorted = candles.filter((k) => k.t <= to).sort((a, b) => a.t - b.t);
  // seed with the last close at or before `from`
  let last: number | undefined;
  for (const k of sorted) if (k.t <= from) last = k.c;
  const t: number[] = [];
  const c: number[] = [];
  for (let x = Math.floor(from / H) * H; x <= to; x += H) {
    const v = byT.get(x);
    if (v !== undefined) last = v;
    if (last !== undefined) {
      t.push(x);
      c.push(last);
    }
  }
  return { t, c };
}

/** Sample standard deviation of log returns of a close series (per step). NaN if < 2 returns. */
export function realisedVol(closes: number[]): number {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 2) return NaN;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v);
}

/** Touch distance: standard moves between price and the top of the zone over the horizon. */
export function zScore(price: number, zoneHi: number, sigmaPerSqrtHour: number, hoursToRoll: number): number {
  if (!(price > 0 && zoneHi > 0)) throw new Error("price and zone must be > 0");
  if (price <= zoneHi) return -Infinity; // already at or inside the zone
  if (!(sigmaPerSqrtHour > 0) || !(hoursToRoll > 0)) return Infinity; // no move expected -> cannot touch
  return Math.log(price / zoneHi) / (sigmaPerSqrtHour * Math.sqrt(hoursToRoll));
}

export interface Decision {
  mode: Mode;
  z: number;
  /** Fraction of vault USDC that should be in the DLMM range after this decision. */
  deployedFraction: number;
  reason: string;
}

export function decide(
  prev: Mode,
  input: { price: number; zoneHi: number; sigma: number; hoursToRoll: number },
  p: PolicyParams = DEFAULT_POLICY,
): Decision {
  if (p.zPark < p.zDeploy) throw new Error("zPark must be >= zDeploy");
  const hours = p.lookaheadHours ?? input.hoursToRoll;
  const z = zScore(input.price, input.zoneHi, input.sigma, hours);
  let mode: Mode = prev;
  let reason: string;
  if (z < p.zDeploy) {
    mode = "deployed";
    reason = `z ${fmt(z)} < ${p.zDeploy}: deploy`;
  } else if (z > p.zPark) {
    mode = "parked";
    reason = `z ${fmt(z)} > ${p.zPark}: park`;
  } else {
    reason = `z ${fmt(z)} within [${p.zDeploy}, ${p.zPark}]: hold ${prev}`;
  }
  return { mode, z, deployedFraction: mode === "deployed" ? 1 : p.restingFraction, reason };
}

const fmt = (z: number) => (Number.isFinite(z) ? z.toFixed(2) : String(z));
