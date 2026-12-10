// Token screener: can Reverie run a weekly option vault on this token, and how big?
//
// Every threshold is in SCREEN_POLICY: a policy parameter, our choice, shown next to the measured
// value. Hard fails block a vault; warnings and info are shown, never hidden. A token is screened
// on every rule (all failing reasons are listed, not just the first).
import { normCdf } from "./pricing/normal.ts";
import { pricingSigma } from "./pricing/vol.ts";
import type { CoinConfig, DepthSummary, OnchainLiquidity } from "./coingecko/coins.ts";

export const SCREEN_POLICY = {
  /** Hourly history needed for the vol cone and calibration. */
  minHistoryDays: 90,
  /** Share of hours with a real CoinGecko price (not forward-filled). */
  minCoverage: 0.95,
  /**
   * Fail when variance per hour during the US equity session is this many times the variance per
   * hour outside it: the price is set by an external market that is closed most of the week, so
   * hourly realised vol and a Friday expiry are not meaningful. Crypto measured 1.7–1.9 on 3 Dec.
   */
  maxSessionVarianceRatio: 4,
  /**
   * Max underlying notional (units × spot) per epoch, as a share of the CEX ±2% depth on the side
   * that hurts the vault (down for puts, up for call spreads). Heuristic, linear-book assumption:
   * moving the price 2% against a book of depth D costs about 1% of D in slippage, while the vault's
   * payout moves by 2% of its notional; at 5% of D the push costs about 10× what it gains. Pyth
   * aggregates many venues, so the real cost is higher.
   */
  depthFraction: 0.05,
  /** Below this max notional a vault is not worth running. */
  minViableNotionalUsd: 25_000,
  /** Calibration: a weekly fall or rise of this size (a 10% OTM strike). */
  calibrationMove: 0.1,
  /** Warn when the realised frequency beats the model's average chance by more than this. */
  calibrationWarnPts: 0.03,
} as const;

export type CheckStatus = "pass" | "fail" | "warn" | "info" | "unknown";

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  measured: string;
  threshold?: string;
  note?: string;
}

export interface TokenInfoAttrs {
  mint_authority?: string | null;
  freeze_authority?: string | null;
  is_honeypot?: string | boolean | null;
  gt_score?: number | null;
  holders?: { distribution_percentage?: { top_10?: string } };
}

export interface ScreenInput {
  coin: CoinConfig;
  /** Hourly grid, unix seconds, ascending. */
  t: number[];
  c: number[];
  /** Hours forward-filled by the fetcher. */
  filled: number;
  depth: DepthSummary;
  onchain?: OnchainLiquidity;
  info?: TokenInfoAttrs;
}

export interface Calibration {
  /** Weekly windows tested (start every 24 h; windows overlap, so samples are not independent). */
  windows: number;
  /** Model's average chance of a ≥ move fall / rise, using only data known at each window start. */
  modelFall: number;
  realisedFall: number;
  modelRise: number;
  realisedRise: number;
}

export interface ScreenResult {
  symbol: string;
  coinId: string;
  verdict: "pass" | "fail";
  failReasons: string[];
  warnings: string[];
  checks: Check[];
  spotUsd: number;
  sigma: number;
  /** Max underlying notional per epoch (USD), 0 if failed. */
  maxNotionalPutUsd: number;
  maxNotionalCallUsd: number;
  calibration?: Calibration;
}

const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;
const usd = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;

/**
 * Variance per hour inside the US regular session vs outside it. The window is 14:00–21:59 UTC on
 * weekdays, which covers the session in both EST and EDT (and the opening gap). Holidays ignored.
 */
export function sessionVarianceRatio(t: number[], c: number[]): number {
  let inV = 0, inN = 0, outV = 0, outN = 0;
  for (let i = 1; i < c.length; i++) {
    const r = Math.log(c[i] / c[i - 1]) ** 2;
    const d = new Date(t[i] * 1000);
    const wd = d.getUTCDay();
    const h = d.getUTCHours();
    if (wd >= 1 && wd <= 5 && h >= 14 && h <= 21) { inV += r; inN++; } else { outV += r; outN++; }
  }
  if (!inN || !outN || outV === 0) return inV > 0 ? Infinity : 1;
  return inV / inN / (outV / outN);
}

/**
 * Rolling, out-of-sample model check. At each window start the model sigma is max(RV7, RV30) from
 * the 30 days before it; Black-Scholes (r = 0) gives the chance of ending a week ≥ `move` lower
 * (N(−d2) at K = S(1 − move)) or higher (N(d2) at K = S(1 + move)). Compared with what happened.
 */
export function calibrate(c: number[], move = SCREEN_POLICY.calibrationMove, step = 24): Calibration {
  const week = 168;
  const T = 7 / 365;
  let n = 0, mF = 0, rF = 0, mR = 0, rR = 0;
  for (let e = 720; e + week < c.length; e += step) {
    const { sigma } = pricingSigma(c.slice(e - 720, e + 1));
    const sd = sigma * Math.sqrt(T);
    const d2 = (k: number) => (Math.log(1 / k) - 0.5 * sd * sd) / sd;
    mF += normCdf(-d2(1 - move));
    mR += normCdf(d2(1 + move));
    const r = c[e + week] / c[e];
    if (r <= 1 - move) rF++;
    if (r >= 1 + move) rR++;
    n++;
  }
  if (n === 0) throw new Error("not enough history to calibrate (need 30 days + 1 week)");
  return { windows: n, modelFall: mF / n, realisedFall: rF / n, modelRise: mR / n, realisedRise: rR / n };
}

export function screen(input: ScreenInput, policy = SCREEN_POLICY): ScreenResult {
  const { coin, t, c, depth, info } = input;
  const checks: Check[] = [];
  const add = (x: Check) => checks.push(x);

  // ---- hard fails
  const auth = (v: string | null | undefined) => (v === "no" ? "no" : v === "yes" ? "yes" : "unknown");
  for (const [id, label, v] of [["mint", "Mint authority", info?.mint_authority], ["freeze", "Freeze authority", info?.freeze_authority]] as const) {
    const a = auth(v);
    add({
      id: `${id}Authority`, label, measured: a, threshold: "must be revoked",
      status: a === "no" ? "pass" : a === "yes" ? "fail" : "unknown",
      note: a === "yes" ? "the issuer can unilaterally mint or freeze, so it can move or halt the price the vault settles on" : undefined,
    });
  }

  add({
    id: "pythFeed", label: "Pyth feed (settlement)",
    measured: coin.pythFeedId ? `${coin.pythFeedId.slice(0, 8)}…` : "not configured",
    threshold: "a Pyth price feed",
    status: coin.pythFeedId ? "pass" : "fail",
    note: coin.pythFeedId ? undefined : "no feed id in our config: the vault cannot settle until one is added",
  });

  const days = t.length > 1 ? (t[t.length - 1] - t[0]) / 86_400 : 0;
  add({ id: "history", label: "Hourly history", measured: `${Math.floor(days)} days`, threshold: `≥ ${policy.minHistoryDays} days`, status: days >= policy.minHistoryDays ? "pass" : "fail" });

  const coverage = c.length ? 1 - input.filled / c.length : 0;
  add({ id: "coverage", label: "Hourly coverage", measured: pct(coverage, 1), threshold: `≥ ${pct(policy.minCoverage)}`, status: coverage >= policy.minCoverage ? "pass" : "fail" });

  const ratio = sessionVarianceRatio(t, c);
  add({
    id: "session", label: "Trades as a 24/7 asset", measured: `${ratio.toFixed(1)}× variance per hour in US equity hours`,
    threshold: `≤ ${policy.maxSessionVarianceRatio}×`, status: ratio <= policy.maxSessionVarianceRatio ? "pass" : "fail",
    note: ratio > policy.maxSessionVarianceRatio ? "price discovery happens in an external market session; hourly vol and a Friday expiry misprice it" : undefined,
  });

  const spotUsd = c[c.length - 1];
  const maxPut = policy.depthFraction * depth.costDown2PctUsd;
  const maxCall = policy.depthFraction * depth.costUp2PctUsd;
  add({
    id: "size", label: "Max vault size (underlying notional per epoch)",
    measured: `puts ${usd(maxPut)}, call spreads ${usd(maxCall)}`,
    threshold: `≥ ${usd(policy.minViableNotionalUsd)} (= ${pct(policy.depthFraction)} of CEX ±2% depth)`,
    status: Math.min(maxPut, maxCall) >= policy.minViableNotionalUsd ? "pass" : "fail",
    note: `depth from ${depth.venues} venues with non-zero depth, one snapshot (${depth.fetchedAt.slice(0, 10)}); CoinGecko gives no trust score on these tickers, so venues are not filtered by trust`,
  });

  // ---- warnings and info
  let calibration: Calibration | undefined;
  let sigma = NaN;
  try {
    sigma = pricingSigma(c).sigma;
    calibration = calibrate(c, policy.calibrationMove);
    const m = policy.calibrationMove;
    for (const [side, model, real] of [["fall", calibration.modelFall, calibration.realisedFall], ["rise", calibration.modelRise, calibration.realisedRise]] as const) {
      const under = real - model > policy.calibrationWarnPts;
      add({
        id: `calibration_${side}`, label: `Model vs history: weekly ${side} ≥ ${pct(m)}`,
        measured: `model ${pct(model, 1)}, happened ${pct(real, 1)} of ${calibration.windows} weeks`,
        threshold: `warn if happened − model > ${pct(policy.calibrationWarnPts)} pts`,
        status: under ? "warn" : "info",
        note: under ? `the model under-priced ${side === "fall" ? "puts" : "calls"} here: a seller was paid too little for this risk` : undefined,
      });
    }
  } catch (e) {
    add({ id: "calibration", label: "Model vs history", measured: (e as Error).message, status: "unknown" });
  }

  const hp = info?.is_honeypot;
  add({ id: "honeypot", label: "Honeypot flag", measured: String(hp ?? "missing"), status: hp === "no" || hp === false ? "pass" : hp === "yes" || hp === true ? "fail" : "unknown" });
  if (info?.gt_score != null) add({ id: "gtScore", label: "GeckoTerminal score", measured: info.gt_score.toFixed(0), status: "info", note: "CoinGecko's composite; shown, not used to gate" });
  const top10 = info?.holders?.distribution_percentage?.top_10;
  if (top10) add({ id: "holders", label: "Top 10 holders", measured: `${Number(top10).toFixed(1)}%`, status: "info", note: "includes exchanges and treasuries; shown, not used to gate" });
  if (depth.volumeWithoutDepthUsd > 0) add({ id: "noDepthVolume", label: "24h volume on venues with no depth", measured: usd(depth.volumeWithoutDepthUsd), status: "info", note: "not counted in depth" });
  if (input.onchain) add({ id: "onchain", label: "On-chain pool reserves (top 20 pools)", measured: usd(input.onchain.reserveUsd), status: "info", note: "sums both sides of every pool, including pairs with other tokens; the vault liquidity rule (vaults.ts) counts only USDC/USDT/SOL pairs" });

  // A hard-rule "unknown" (authority, honeypot) blocks too: we do not pass what we cannot check.
  const hard = new Set(["mintAuthority", "freezeAuthority", "pythFeed", "history", "coverage", "session", "size", "honeypot"]);
  const blocking = checks.filter((x) => hard.has(x.id) && (x.status === "fail" || (x.status === "unknown" && x.id !== "honeypot")));
  const failReasons = blocking.map((x) => `${x.label}: ${x.measured}${x.note ? ` (${x.note})` : ""}`);
  const warnings = checks.filter((x) => x.status === "warn" || (x.id === "honeypot" && x.status === "unknown")).map((x) => `${x.label}: ${x.measured}${x.note ? ` (${x.note})` : ""}`);
  const verdict = failReasons.length ? "fail" : "pass";
  return {
    symbol: coin.symbol, coinId: coin.coinId, verdict, failReasons, warnings, checks, spotUsd, sigma,
    maxNotionalPutUsd: verdict === "pass" ? maxPut : 0,
    maxNotionalCallUsd: verdict === "pass" ? maxCall : 0,
    calibration,
  };
}
