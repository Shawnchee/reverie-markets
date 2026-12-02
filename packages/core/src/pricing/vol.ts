// Realised volatility from CoinGecko price history.
//
// All inputs are regular series (one value per period, oldest first). Hourly series are
// annualised with 8,760 periods a year: crypto trades every hour of the year.
//
// Pricing rule (PRD §6): sigma = max(RV7, RV30) from hourly closes.

export const HOURS_PER_YEAR = 8760;
export const RV7_HOURS = 7 * 24;
export const RV30_HOURS = 30 * 24;

export function logReturns(closes: number[]): number[] {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const a = closes[i - 1];
    const b = closes[i];
    if (!(a > 0 && b > 0)) throw new Error(`closes must be > 0 (index ${i - 1} or ${i})`);
    r.push(Math.log(b / a));
  }
  return r;
}

/** Annualised close-to-close vol: sample standard deviation (n − 1) of log returns × √periodsPerYear. */
export function closeToCloseVol(closes: number[], periodsPerYear = HOURS_PER_YEAR): number {
  const r = logReturns(closes);
  if (r.length < 2) throw new Error("need at least 3 closes (2 returns)");
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  const v = r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * periodsPerYear);
}

/** Close-to-close vol over the last `periods` returns (needs periods + 1 closes). */
export function trailingVol(closes: number[], periods: number, periodsPerYear = HOURS_PER_YEAR): number {
  if (closes.length < periods + 1) throw new Error(`need ${periods + 1} closes, have ${closes.length}`);
  return closeToCloseVol(closes.slice(closes.length - periods - 1), periodsPerYear);
}

/**
 * Parkinson (1980) high/low vol, annualised: sqrt( Σ ln(H/L)² / (4 n ln 2) × periodsPerYear ).
 * Uses the whole range of each bar, so it reacts to intrabar swings that closes miss. It assumes
 * no drift and continuous trading; CoinGecko OHLC bars can carry wicks from thin trades.
 */
export function parkinsonVol(highs: number[], lows: number[], periodsPerYear = HOURS_PER_YEAR): number {
  if (highs.length !== lows.length) throw new Error("highs and lows differ in length");
  if (highs.length < 1) throw new Error("need at least one bar");
  let s = 0;
  for (let i = 0; i < highs.length; i++) {
    const h = highs[i];
    const l = lows[i];
    if (!(l > 0 && h >= l)) throw new Error(`bad bar at ${i}: high ${h}, low ${l}`);
    s += Math.log(h / l) ** 2;
  }
  return Math.sqrt((s / (4 * highs.length * Math.LN2)) * periodsPerYear);
}

export interface PricingSigma {
  rv7: number;
  rv30: number;
  /** max(rv7, rv30): the sigma the pricing engine uses. */
  sigma: number;
  source: "rv7" | "rv30";
}

/** PRD pricing sigma from hourly closes. Needs at least 721 closes (30 days + 1). */
export function pricingSigma(hourlyCloses: number[]): PricingSigma {
  const rv7 = trailingVol(hourlyCloses, RV7_HOURS);
  const rv30 = trailingVol(hourlyCloses, RV30_HOURS);
  return rv7 >= rv30 ? { rv7, rv30, sigma: rv7, source: "rv7" } : { rv7, rv30, sigma: rv30, source: "rv30" };
}

/** Linear-interpolated quantile of a sorted array, q in [0, 1]. */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) throw new Error("empty");
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface ConeRow {
  /** Window length in periods (e.g. 168 for 7 days of hours). */
  window: number;
  /** Number of historical windows sampled. */
  samples: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  /** Vol of the most recent window. */
  current: number;
  /** Share of historical windows with vol ≤ current, in [0, 1]. */
  percentile: number;
}

/**
 * Vol cone: for each window length, the distribution of rolling close-to-close vol over the
 * history, and where the latest window sits in it. Windows end every `step` periods, counted back
 * from the last close so the latest window is always included. Windows overlap, so samples are not
 * independent; the cone describes the history, it does not forecast.
 */
export function volCone(
  closes: number[],
  windows: number[] = [24, RV7_HOURS, RV30_HOURS],
  step = 24,
  periodsPerYear = HOURS_PER_YEAR,
): ConeRow[] {
  if (!(step >= 1 && Number.isInteger(step))) throw new Error("step must be a positive integer");
  return windows.map((w) => {
    if (closes.length < w + 1) throw new Error(`window ${w} needs ${w + 1} closes, have ${closes.length}`);
    const vols: number[] = [];
    for (let end = closes.length; end - w - 1 >= 0; end -= step) {
      vols.push(closeToCloseVol(closes.slice(end - w - 1, end), periodsPerYear));
    }
    const current = vols[0];
    const sorted = [...vols].sort((a, b) => a - b);
    return {
      window: w,
      samples: vols.length,
      min: sorted[0],
      p25: quantile(sorted, 0.25),
      median: quantile(sorted, 0.5),
      p75: quantile(sorted, 0.75),
      max: sorted[sorted.length - 1],
      current,
      percentile: vols.filter((v) => v <= current).length / vols.length,
    };
  });
}

export interface JumpStats {
  /** Returns counted. */
  periods: number;
  /** Periods whose simple return was at least +threshold or at most −threshold. */
  up: number;
  down: number;
  /** Largest single-period fall and rise (simple returns, e.g. −0.18). */
  worst: number;
  best: number;
}

/** How often the token moved by `threshold` (e.g. 0.1 = 10%) or more in one period. */
export function jumpStats(closes: number[], threshold = 0.1): JumpStats {
  if (!(threshold > 0)) throw new Error("threshold must be > 0");
  let up = 0, down = 0, worst = 0, best = 0;
  for (let i = 1; i < closes.length; i++) {
    if (!(closes[i - 1] > 0 && closes[i] > 0)) throw new Error(`closes must be > 0 (index ${i})`);
    const r = closes[i] / closes[i - 1] - 1;
    // 1e-12 tolerance: 99 / 110 − 1 is −0.0999…98 in floating point but is a 10% fall.
    if (r >= threshold - 1e-12) up++;
    if (r <= -threshold + 1e-12) down++;
    worst = Math.min(worst, r);
    best = Math.max(best, r);
  }
  return { periods: Math.max(closes.length - 1, 0), up, down, worst, best };
}
