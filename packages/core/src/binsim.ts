// Per-bin simulation of a one-sided DLMM bid range along a price path.
//
// Each bin we hold is in USDC (quote) or token (base), or partly both when a volume cap stopped a
// conversion. DLMM bins are constant-sum, so price cannot pass a bin without converting all of it,
// and every LP in that bin converts pro rata: our result does not depend on other LPs.
//
//   Down pass (price falls through bin k): our quote q becomes q / p_k base.
//     Swappers pay the fee on their gross input (base): LP fee = (q / p_k) · f / (1 − f) · (1 − protocolShare), in base.
//   Up pass (price rises through bin k): our base b becomes b · p_k quote; LP fee = b · p_k · f / (1 − f) · (1 − ps), in quote.
//   (collect_fee_mode = 0, fee on input: checked on-chain for every pool we use.)
//
// Honest limits (also shown in the app):
//   - Base fee only. The variable fee is never negative, so this is conservative on the rate.
//   - A pass is counted only when the active bin changes, and only when price clears the bin edge by
//     the fee rate (CoinGecko prices are execution prices incl. fee; this stops edge flicker).
//     Round trips inside one candle, and trading inside the active bin, are missed (undercount).
//   - Volume cap: in one candle we never convert more USD than the candle's whole volume.
//     A partly converted bin keeps its remainder until price passes it again.
//   - The historical path was made without our liquidity; our size would have slowed price moves.
//   - Bin grid in UI price space (bin 0 = price 1); the on-chain grid's phase differs by < 1 bin.

import { binOfPrice, priceOfBin } from "./bins.ts";

const UI = { x: 0, y: 0 };

export interface BinHolding {
  quote: number;
  base: number;
}

export interface PathPoint {
  t: number;
  price: number;
  /** USD volume of the candle that produced this point (for the cap). */
  volumeUsd: number;
}

export interface FeeParams {
  binStep: number;
  baseFeeBps: number;
  protocolShareBps: number;
}

export interface SimEvent {
  t: number;
  bin: number;
  dir: "down" | "up";
  /** USD notional converted (quote side). */
  notional: number;
  capped: boolean;
}

export interface SimState {
  activeId: number;
  bins: Map<number, BinHolding>;
  feesQuote: number;
  feesBase: number;
  convertedUsd: number;
  cappedSteps: number;
  events: SimEvent[];
}

export function lpFeeFactor(p: FeeParams): number {
  const f = p.baseFeeBps / 10_000;
  return (f / (1 - f)) * (1 - p.protocolShareBps / 10_000);
}

/** Active bin for the first price (no hysteresis yet). */
export function initialActive(price: number, binStep: number): number {
  return binOfPrice(price, binStep, UI, "floor");
}

/** Active bin after a new price, with a fee-sized dead band around the current bin's edges. */
export function nextActive(activeId: number, price: number, p: FeeParams): number {
  const f = p.baseFeeBps / 10_000;
  const down = binOfPrice(price * (1 + f), p.binStep, UI, "floor");
  if (down < activeId) return down;
  const up = binOfPrice(price * (1 - f), p.binStep, UI, "floor");
  if (up > activeId) return up;
  return activeId;
}

export function newSim(activeId: number, bins: Map<number, BinHolding>): SimState {
  return { activeId, bins, feesQuote: 0, feesBase: 0, convertedUsd: 0, cappedSteps: 0, events: [] };
}

/** Advance the simulation by one path point. Mutates and returns `s`. */
export function step(s: SimState, pt: PathPoint, p: FeeParams): SimState {
  const next = nextActive(s.activeId, pt.price, p);
  if (next === s.activeId) return s;
  const k = lpFeeFactor(p);
  let cap = Math.max(0, pt.volumeUsd);
  let capped = false;
  if (next < s.activeId) {
    // bins passed downward: from the old active bin down to next+1, nearest first
    for (let b = s.activeId; b > next; b--) {
      const h = s.bins.get(b);
      if (!h || h.quote <= 0) continue;
      const q = Math.min(h.quote, cap);
      if (q < h.quote) capped = true;
      if (q <= 0) continue;
      const px = priceOfBin(b, p.binStep, UI);
      h.quote -= q;
      h.base += q / px;
      s.feesBase += (q / px) * k;
      s.convertedUsd += q;
      cap -= q;
      s.events.push({ t: pt.t, bin: b, dir: "down", notional: q, capped: h.quote > 0 });
    }
  } else {
    // bins passed upward: from the old active bin up to next-1, nearest first
    for (let b = s.activeId; b < next; b++) {
      const h = s.bins.get(b);
      if (!h || h.base <= 0) continue;
      const px = priceOfBin(b, p.binStep, UI);
      const want = h.base * px;
      const q = Math.min(want, cap);
      if (q < want) capped = true;
      if (q <= 0) continue;
      h.base -= q / px;
      h.quote += q;
      s.feesQuote += q * k;
      s.convertedUsd += q;
      cap -= q;
      s.events.push({ t: pt.t, bin: b, dir: "up", notional: q, capped: h.base > 0 });
    }
  }
  if (capped) s.cappedSteps++;
  s.activeId = next;
  return s;
}

export function holdingsTotal(s: SimState): BinHolding {
  let quote = 0;
  let base = 0;
  for (const h of s.bins.values()) {
    quote += h.quote;
    base += h.base;
  }
  return { quote, base };
}
