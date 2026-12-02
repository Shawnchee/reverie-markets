// Backtest engine: four strategies on the same price path, in independent weekly rolls.
//
//   reverie         policy (§7): resting 25% always in range; main 75% in range when deployed, in Lend when parked
//   setAndForget    same range at roll open, 100% in range all roll, no Lend
//   limitOrder      all USDC at the zone midpoint; fills when price trades at/below it; earns nothing
//   lendOnly        never buys
//
// Every roll starts with params.vaultUsd of USDC and is marked at the roll's last price.
// Fills are capped by candle volume (shared between Reverie's two tranches: they are one LP).
import type { Candle } from "../coingecko/onchain.ts";
import { bidRangeForZone, binArrayIndex, type BinRange } from "../bins.ts";
import { newSim, step, initialActive, type FeeParams, type PathPoint, type SimState, type BinHolding } from "../binsim.ts";
import { decide, hourlyCloses, realisedVol, type Mode } from "../policy.ts";
import type { BacktestParams } from "./params.ts";

const H = 3600;
const YEAR_H = 8760;
const UI = { x: 0, y: 0 };
const MAX_BINS = 1400; // PositionV2 limit

export type StrategyId = "reverie" | "setAndForget" | "limitOrder" | "lendOnly";
export const STRATEGIES: StrategyId[] = ["reverie", "setAndForget", "limitOrder", "lendOnly"];

export interface StrategyResult {
  endValue: number;
  pnl: number;
  /** USDC spent, net, on the token still held at roll end (cost basis). */
  filledUsd: number;
  baseHeld: number;
  avgEntry: number | null;
  feesUsd: number;
  lendUsd: number;
  costsUsd: number;
  moves: number;
  maxDrawdownPct: number;
}

export interface RollResult {
  t0: number;
  t1: number;
  p0: number;
  pEnd: number;
  minPrice: number;
  zone: { lo: number; hi: number };
  bins: number;
  touched: boolean;
  fellThroughLo: boolean;
  points: number;
  decisions: { t: number; mode: Mode; z: number }[];
  cappedSteps: number;
  ourShareOfVolumePct: number;
  strategies: Record<StrategyId, StrategyResult>;
}

export interface RollInput {
  path: PathPoint[]; // points with t in [t0, t0 + rollHours·H), cleaned
  hourly: Candle[]; // cleaned hourly candles (σ source), any range
  t0: number;
  fee: FeeParams;
}

const lendGrowth = (apy: number, hours: number) => (1 + apy) ** (hours / YEAR_H) - 1;

function spread(quote: number, r: BinRange): Map<number, BinHolding> {
  const n = r.maxBinId - r.minBinId + 1;
  const m = new Map<number, BinHolding>();
  for (let b = r.minBinId; b <= r.maxBinId; b++) m.set(b, { quote: quote / n, base: 0 });
  return m;
}

function totals(s: SimState) {
  let quote = 0, base = 0;
  for (const h of s.bins.values()) { quote += h.quote; base += h.base; }
  return { quote, base };
}

/** Net USDC spent on token still held, from the sim's conversion events. */
function netSpent(s: SimState) {
  let x = 0;
  for (const e of s.events) x += e.dir === "down" ? e.notional : -e.notional;
  return x;
}

function sigmaAt(hourly: Candle[], t: number, windowH: number): number {
  const before = hourly.filter((k) => k.t < t);
  if (before.length < 2) return NaN;
  const g = hourlyCloses(before, t - windowH * H, t - H);
  return realisedVol(g.c);
}

export function runRoll(inp: RollInput, p: BacktestParams): RollResult {
  const { path, fee, t0 } = inp;
  const t1 = t0 + p.rollHours * H;
  const p0 = path.length ? path[0].price : NaN;
  const zone = { hi: p0 * (1 - p.zoneTopBelow), lo: p0 * (1 - p.zoneBottomBelow) };
  const active0 = initialActive(p0, fee.binStep);
  const range0 = bidRangeForZone(zone, active0, fee.binStep, UI, MAX_BINS);
  if (!range0) throw new Error("zone produced no bins below price");
  const txUsd = p.costs.txSol * p.costs.solUsd;
  const arrays = new Set<number>();
  const noteArrays = (r: BinRange) => { for (let i = binArrayIndex(r.minBinId); i <= binArrayIndex(r.maxBinId); i++) arrays.add(i); };
  noteArrays(range0);

  // ---------- Reverie
  const restingQuote = p.vaultUsd * p.policy.restingFraction;
  const mainQuote0 = p.vaultUsd - restingQuote;
  const resting = newSim(active0, spread(restingQuote, range0));
  let main: SimState | null = null as SimState | null; // cast: mutated inside closures
  let lend = 0;
  let lendInterest = 0;
  let parkedBase = 0;
  let parkedSpent = 0;
  const mainFees = { q: 0, b: 0 };
  let moves = 0;
  let lastLendT = t0;
  const accrue = (t: number) => {
    const i = lend * lendGrowth(p.lendApy, (t - lastLendT) / H);
    lend += i;
    lendInterest += i;
    lastLendT = t;
  };
  const decisions: RollResult["decisions"] = [];
  let mode: Mode = "parked";
  const applyDecision = (t: number, price: number, activeId: number) => {
    const sigma = sigmaAt(inp.hourly, t, p.policy.volWindowHours);
    const hoursLeft = (t1 - t) / H;
    const d = decide(mode, { price, zoneHi: zone.hi, sigma, hoursToRoll: hoursLeft }, p.policy);
    const before = mode;
    const record = () => { if (mode !== before || decisions.length === 0) decisions.push({ t, mode, z: d.z }); };
    if (d.mode === mode) return record();
    accrue(t);
    if (d.mode === "deployed") {
      const r = bidRangeForZone(zone, activeId, fee.binStep, UI, MAX_BINS);
      if (!r) return record(); // price already below the whole zone: nothing to place (stay parked)
      const q = lend;
      lend = 0;
      main = newSim(activeId, spread(q, r));
      noteArrays(r);
      moves++;
      mode = "deployed";
    } else if (main) {
      const tt = totals(main);
      lend += tt.quote;
      parkedBase += tt.base;
      parkedSpent += netSpent(main);
      mainFees.q += main.feesQuote;
      mainFees.b += main.feesBase;
      main = null;
      moves++;
      mode = "parked";
    }
    record();
  };
  // open: the main tranche starts in Lend; decide at t0
  lend = mainQuote0;
  applyDecision(t0, p0, active0);

  // ---------- Set-and-forget
  const sf = newSim(active0, spread(p.vaultUsd, range0));

  // ---------- Limit order at the zone midpoint
  const mid = (zone.lo + zone.hi) / 2;
  let loQuote = p.vaultUsd;
  let loBase = 0;

  // ---------- walk the path
  let nextDecision = t0 + p.decisionEveryHours * H;
  let minPrice = p0;
  let cappedSteps = 0;
  let convertedAll = 0;
  let volumeAll = 0;
  const dd: Record<"reverie" | "setAndForget" | "limitOrder", { peak: number; maxDd: number }> = {
    reverie: { peak: p.vaultUsd, maxDd: 0 }, setAndForget: { peak: p.vaultUsd, maxDd: 0 }, limitOrder: { peak: p.vaultUsd, maxDd: 0 },
  };
  const mark = (k: keyof typeof dd, v: number) => { const x = dd[k]; x.peak = Math.max(x.peak, v); x.maxDd = Math.max(x.maxDd, (x.peak - v) / x.peak); };
  let lastPrice = p0;

  for (const pt of path) {
    if (pt.t >= t1) break;
    while (pt.t >= nextDecision && nextDecision < t1) {
      applyDecision(nextDecision, lastPrice, (main ?? resting).activeId);
      nextDecision += p.decisionEveryHours * H;
    }
    volumeAll += pt.volumeUsd;
    // Reverie: main and resting share the candle's volume
    let used = 0;
    if (main) {
      const m = main as SimState;
      const before = m.convertedUsd;
      step(m, pt, fee);
      used = m.convertedUsd - before;
    }
    const rb = resting.convertedUsd;
    step(resting, { ...pt, volumeUsd: Math.max(0, pt.volumeUsd - used) }, fee);
    convertedAll += used + (resting.convertedUsd - rb);
    step(sf, pt, fee);
    if (pt.price <= mid && loQuote > 0) {
      const q = Math.min(loQuote, pt.volumeUsd);
      loQuote -= q;
      loBase += q / mid;
    }
    lastPrice = pt.price;
    minPrice = Math.min(minPrice, pt.price);
    // mark-to-market (fees in base marked at current price)
    const rt = totals(resting), mt = main ? totals(main) : { quote: 0, base: 0 };
    const revV = rt.quote + mt.quote + lend + (rt.base + mt.base + parkedBase) * pt.price
      + resting.feesQuote + (main?.feesQuote ?? 0) + mainFees.q + (resting.feesBase + (main?.feesBase ?? 0) + mainFees.b) * pt.price;
    mark("reverie", revV);
    const st = totals(sf);
    mark("setAndForget", st.quote + st.base * pt.price + sf.feesQuote + sf.feesBase * pt.price);
    mark("limitOrder", loQuote + loBase * pt.price);
  }
  cappedSteps = resting.cappedSteps + sf.cappedSteps + (main?.cappedSteps ?? 0);
  const pEnd = lastPrice;
  accrue(t1);

  // ---------- results
  const rt = totals(resting);
  const mt = main ? totals(main) : { quote: 0, base: 0 };
  const revBase = rt.base + mt.base + parkedBase;
  const revFeesUsd = resting.feesQuote + (main?.feesQuote ?? 0) + mainFees.q + (resting.feesBase + (main?.feesBase ?? 0) + mainFees.b) * pEnd;
  const revSpent = netSpent(resting) + (main ? netSpent(main) : 0) + parkedSpent;
  const rentUsd = p.costs.payBinArrayRent ? arrays.size * p.costs.binArrayRentSol * p.costs.solUsd : 0;
  const revCosts = (p.costs.txPerRoll + p.costs.txPerMove * moves) * txUsd + rentUsd;
  const revEnd = rt.quote + mt.quote + lend + revBase * pEnd + revFeesUsd - revCosts;

  const st = totals(sf);
  const sfFees = sf.feesQuote + sf.feesBase * pEnd;
  const sfCosts = p.costs.txPerRoll * txUsd + (p.costs.payBinArrayRent ? new Set([binArrayIndex(range0.minBinId), binArrayIndex(range0.maxBinId)]).size * p.costs.binArrayRentSol * p.costs.solUsd : 0);
  const sfEnd = st.quote + st.base * pEnd + sfFees - sfCosts;
  const sfSpent = netSpent(sf);

  const loCosts = 2 * txUsd;
  const loEnd = loQuote + loBase * pEnd - loCosts;
  const lendOnlyInterest = p.vaultUsd * lendGrowth(p.lendApy, p.rollHours);
  const lendOnlyEnd = p.vaultUsd + lendOnlyInterest - 2 * txUsd;

  const res = (endValue: number, filledUsd: number, baseHeld: number, feesUsd: number, lendUsd: number, costsUsd: number, mv: number, maxDd: number): StrategyResult => ({
    endValue, pnl: endValue - p.vaultUsd, filledUsd: Math.max(0, filledUsd), baseHeld, avgEntry: baseHeld > 1e-12 ? Math.max(0, filledUsd) / baseHeld : null,
    feesUsd, lendUsd, costsUsd, moves: mv, maxDrawdownPct: maxDd * 100,
  });

  return {
    t0, t1, p0, pEnd, minPrice, zone, bins: range0.maxBinId - range0.minBinId + 1,
    touched: minPrice <= zone.hi, fellThroughLo: minPrice < zone.lo, points: path.filter((x) => x.t < t1).length,
    decisions, cappedSteps,
    ourShareOfVolumePct: volumeAll > 0 ? (convertedAll / volumeAll) * 100 : 0,
    strategies: {
      reverie: res(revEnd, revSpent, revBase, revFeesUsd, lendInterest, revCosts, moves, dd.reverie.maxDd),
      setAndForget: res(sfEnd, sfSpent, st.base, sfFees, 0, sfCosts, 0, dd.setAndForget.maxDd),
      limitOrder: res(loEnd, p.vaultUsd - loQuote, loBase, 0, 0, loCosts, 0, dd.limitOrder.maxDd),
      lendOnly: res(lendOnlyEnd, 0, 0, 0, lendOnlyInterest, 2 * txUsd, 0, 0),
    },
  };
}

export interface Aggregate {
  rolls: number;
  touchedRolls: number;
  byStrategy: Record<StrategyId, { totalPnl: number; meanPnl: number; winsVsLend: number; feesUsd: number; filledUsd: number; costsUsd: number; worstRollPnl: number; worstDrawdownPct: number }>;
  /** Share of set-and-forget's fills (USD) that Reverie did not get. */
  missedFillRatePct: number;
}

export function aggregate(rolls: RollResult[]): Aggregate {
  const by = {} as Aggregate["byStrategy"];
  for (const s of STRATEGIES) {
    const r = rolls.map((x) => x.strategies[s]);
    by[s] = {
      totalPnl: r.reduce((a, b) => a + b.pnl, 0),
      meanPnl: r.length ? r.reduce((a, b) => a + b.pnl, 0) / r.length : 0,
      winsVsLend: rolls.filter((x) => x.strategies[s].endValue > x.strategies.lendOnly.endValue).length,
      feesUsd: r.reduce((a, b) => a + b.feesUsd, 0),
      filledUsd: r.reduce((a, b) => a + b.filledUsd, 0),
      costsUsd: r.reduce((a, b) => a + b.costsUsd, 0),
      worstRollPnl: Math.min(0, ...r.map((x) => x.pnl)),
      worstDrawdownPct: Math.max(0, ...r.map((x) => x.maxDrawdownPct)),
    };
  }
  const sfFill = rolls.reduce((a, x) => a + x.strategies.setAndForget.filledUsd, 0);
  const missed = rolls.reduce((a, x) => a + Math.max(0, x.strategies.setAndForget.filledUsd - x.strategies.reverie.filledUsd), 0);
  return { rolls: rolls.length, touchedRolls: rolls.filter((x) => x.touched).length, byStrategy: by, missedFillRatePct: sfFill > 0 ? (missed / sfFill) * 100 : 0 };
}

/** Split a path into back-to-back rolls starting at `start` (needs `warmupHours` of hourly history before). */
export function rollStarts(start: number, end: number, rollHours: number): number[] {
  const out: number[] = [];
  for (let t = Math.ceil(start / H) * H; t + rollHours * H <= end; t += rollHours * H) out.push(t);
  return out;
}
