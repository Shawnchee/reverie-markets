// v2 backtest: a vault "season" of N weekly rolls with a zone FIXED at launch (PRD §4).
//
// Reverie: resting 25% always in range (when any zone bin is below price); main 75% in range when the
//   policy says deploy (z < 1.0 with a 24 h look-ahead), in Jupiter Lend when it says park (z > 1.5).
//   Bins are fixed by the zone: the keeper never trails or re-ranges inside a roll.
// At each roll (assignment = atRoll): every position is pulled; token held is ASSIGNED (kept, never
//   re-offered) and the USDC is re-placed strictly below the active bin, inside the zone.
//   assignment = onFill (BACKTEST ONLY): filled token is pulled at every hourly check.
// Benchmarks run the same season: set-and-forget (same zone, 100% in range, same assignment rule,
//   no Lend), a limit order at the zone midpoint, and Lend only.
import type { Candle } from "../coingecko/onchain.ts";
import { bidRangeForZone, binArrayIndex, binOfPrice, type BinRange } from "../bins.ts";
import { newSim, step, type FeeParams, type PathPoint, type SimState, type BinHolding } from "../binsim.ts";
import { decide, hourlyCloses, realisedVol, type Mode } from "../policy.ts";
import type { SeasonParams } from "./params.ts";
import type { StrategyId, StrategyResult } from "./engine.ts";

const H = 3600;
const YEAR_H = 8760;
const UI = { x: 0, y: 0 };
const MAX_BINS = 1400;

const growth = (apy: number, hours: number) => (1 + apy) ** (hours / YEAR_H) - 1;

function spread(quote: number, r: BinRange): Map<number, BinHolding> {
  const n = r.maxBinId - r.minBinId + 1;
  const m = new Map<number, BinHolding>();
  for (let b = r.minBinId; b <= r.maxBinId; b++) m.set(b, { quote: quote / n, base: 0 });
  return m;
}

function sigmaAt(hourly: Candle[], t: number, windowH: number): number {
  const before = hourly.filter((k) => k.t < t);
  if (before.length < 2) return NaN;
  return realisedVol(hourlyCloses(before, t - windowH * H, t - H).c);
}

/**
 * A DLMM book: positions (sims) + assigned token + fees from closed positions.
 * Cost basis of assigned token = net USDC the positions spent on it.
 */
class Book {
  sims: SimState[] = [];
  assignedBase = 0;
  assignedSpent = 0;
  closedFeesQ = 0;
  closedFeesB = 0;
  idleQuote = 0;
  private attributed = new Map<SimState, number>();
  arrays = new Set<number>();

  place(activeId: number, quote: number, r: BinRange): SimState {
    const s = newSim(activeId, spread(quote, r));
    this.sims.push(s);
    for (let i = binArrayIndex(r.minBinId); i <= binArrayIndex(r.maxBinId); i++) this.arrays.add(i);
    return s;
  }

  private spentSinceAttributed(s: SimState) {
    let net = 0;
    for (const e of s.events) net += e.dir === "down" ? e.notional : -e.notional;
    const prev = this.attributed.get(s) ?? 0;
    this.attributed.set(s, net);
    return net - prev;
  }

  /** Pull a position: token -> assigned, USDC returned. */
  close(s: SimState): number {
    let quote = 0, base = 0;
    for (const h of s.bins.values()) { quote += h.quote; base += h.base; }
    this.assignedBase += base;
    this.assignedSpent += this.spentSinceAttributed(s);
    this.closedFeesQ += s.feesQuote;
    this.closedFeesB += s.feesBase;
    this.sims = this.sims.filter((x) => x !== s);
    return quote;
  }

  /** onFill: pull filled token out of every bin, leave USDC in place. */
  pullFilled() {
    for (const s of this.sims) {
      let base = 0;
      for (const h of s.bins.values()) { base += h.base; h.base = 0; }
      if (base > 0) {
        this.assignedBase += base;
        this.assignedSpent += this.spentSinceAttributed(s);
      }
    }
  }

  value(price: number) {
    let v = this.idleQuote + this.assignedBase * price + this.closedFeesQ + this.closedFeesB * price;
    for (const s of this.sims) {
      for (const h of s.bins.values()) v += h.quote + h.base * price;
      v += s.feesQuote + s.feesBase * price;
    }
    return v;
  }

  fees(price: number) {
    let f = this.closedFeesQ + this.closedFeesB * price;
    for (const s of this.sims) f += s.feesQuote + s.feesBase * price;
    return f;
  }

  /** Token held anywhere (assigned + in bins) and its net cost. */
  inventory() {
    let base = this.assignedBase, spent = this.assignedSpent;
    for (const s of this.sims) {
      for (const h of s.bins.values()) base += h.base;
      let net = 0;
      for (const e of s.events) net += e.dir === "down" ? e.notional : -e.notional;
      spent += net - (this.attributed.get(s) ?? 0);
    }
    return { base, spent };
  }

  /** Step all positions on one point; positions share the candle's volume (one LP). */
  step(pt: PathPoint, fee: FeeParams, volumeLeft: number): number {
    let used = 0;
    for (const s of this.sims) {
      const before = s.convertedUsd;
      step(s, { ...pt, volumeUsd: Math.max(0, volumeLeft - used) }, fee);
      used += s.convertedUsd - before;
    }
    return used;
  }

  activeId(fallbackPrice: number, binStep: number): number {
    return this.sims[0]?.activeId ?? binOfPrice(fallbackPrice, binStep, UI, "floor");
  }
}

export interface Decomposition {
  /** Reverie end value minus set-and-forget end value. */
  diff: number;
  lendCarry: number;
  /** Reverie fees minus set-and-forget fees (negative = fees missed while parked). */
  feesDiff: number;
  /** Set-and-forget costs minus Reverie costs (negative = Reverie paid more). */
  costsDiff: number;
  /** Everything else: different fills and token marked at the end price. */
  inventoryDiff: number;
}

export interface SeasonResult {
  t0: number;
  t1: number;
  p0: number;
  pEnd: number;
  minPrice: number;
  zone: { lo: number; hi: number };
  touched: boolean;
  fellThroughLo: boolean;
  moves: number;
  hoursDeployed: number;
  hoursParked: number;
  decisions: { t: number; mode: Mode; z: number }[];
  rentIfPaidUsd: { reverie: number; setAndForget: number };
  strategies: Record<StrategyId, StrategyResult>;
  vsSetAndForget: Decomposition;
}

export interface SeasonInput {
  path: PathPoint[]; // cleaned points, t in [t0, t0 + seasonRolls·rollHours)
  hourly: Candle[];
  t0: number;
  fee: FeeParams;
}

export function runSeason(inp: SeasonInput, p: SeasonParams): SeasonResult {
  const { path, fee, t0 } = inp;
  const rollS = p.rollHours * H;
  const t1 = t0 + p.seasonRolls * rollS;
  const p0 = path[0].price;
  const zone = { hi: p0 * (1 - p.zoneTopBelow), lo: p0 * (1 - p.zoneBottomBelow) };
  const txUsd = p.costs.txSol * p.costs.solUsd;
  const rangeAt = (activeId: number) => bidRangeForZone(zone, activeId, fee.binStep, UI, MAX_BINS);

  // ---------- Reverie
  const rev = new Book();
  let resting: SimState | null = null as SimState | null;
  let main: SimState | null = null as SimState | null;
  let restingIdle = 0; // resting USDC with no zone bin below price: held in Lend until the next roll
  let lend = p.vaultUsd * (1 - p.policy.restingFraction);
  let lendInterest = 0;
  let lastLendT = t0;
  const accrue = (t: number) => {
    const i = lend * growth(p.lendApy, (t - lastLendT) / H);
    lend += i;
    lendInterest += i;
    lastLendT = t;
  };
  let mode = "parked" as Mode; // cast: mutated inside closures
  let moves = 0;
  const decisions: SeasonResult["decisions"] = [];
  const active0 = binOfPrice(p0, fee.binStep, UI, "floor");
  const r0 = rangeAt(active0);
  if (r0) resting = rev.place(active0, p.vaultUsd * p.policy.restingFraction, r0);
  else { lend += p.vaultUsd * p.policy.restingFraction; restingIdle = p.vaultUsd * p.policy.restingFraction; }

  const tick = (t: number, price: number) => {
    const sigma = sigmaAt(inp.hourly, t, p.policy.volWindowHours);
    const d = decide(mode, { price, zoneHi: zone.hi, sigma, hoursToRoll: (t1 - t) / H }, p.policy);
    const before = mode;
    if (d.mode === "deployed" && mode === "parked") {
      const a = rev.activeId(price, fee.binStep);
      const r = rangeAt(a);
      if (r) {
        accrue(t);
        const q = lend - restingIdle;
        lend = restingIdle;
        main = rev.place(a, q, r);
        mode = "deployed";
        moves++;
      }
    } else if (d.mode === "parked" && mode === "deployed" && main) {
      accrue(t);
      lend += rev.close(main);
      main = null;
      mode = "parked";
      moves++;
    }
    if (mode !== before || decisions.length === 0) decisions.push({ t, mode, z: d.z });
  };

  const rollReverie = (t: number, price: number) => {
    accrue(t);
    const a = rev.activeId(price, fee.binStep);
    const restQ = (resting ? rev.close(resting) : 0) + restingIdle;
    const mainQ = main ? rev.close(main) : 0;
    lend -= restingIdle;
    restingIdle = 0;
    resting = null;
    main = null;
    const r = rangeAt(a);
    if (r) {
      resting = rev.place(a, restQ, r);
      if (mode === "deployed") main = rev.place(a, mainQ, r);
    } else {
      // price below the whole zone: nothing to place; park all USDC until a bin is below price again
      lend += restQ + mainQ;
      restingIdle = restQ;
      if (mode === "deployed") { mode = "parked"; decisions.push({ t, mode, z: -Infinity }); }
    }
  };

  // ---------- Set-and-forget (same zone, same assignment, no Lend)
  const sf = new Book();
  if (r0) sf.place(active0, p.vaultUsd, r0);
  else sf.idleQuote = p.vaultUsd;
  const rollSf = (price: number) => {
    const a = sf.activeId(price, fee.binStep);
    let q = sf.idleQuote;
    for (const s of [...sf.sims]) q += sf.close(s);
    sf.idleQuote = 0;
    const r = rangeAt(a);
    if (r) sf.place(a, q, r);
    else sf.idleQuote = q;
  };

  // ---------- Limit order at the zone midpoint
  const mid = (zone.lo + zone.hi) / 2;
  let loQuote = p.vaultUsd, loBase = 0;

  // ---------- walk
  tick(t0, p0);
  let nextTick = t0 + p.decisionEveryHours * H;
  let nextRoll = t0 + rollS;
  let lastPrice = p0, minPrice = p0;
  let lastT = t0;
  let hoursDeployed = 0, hoursParked = 0;
  const dd = { reverie: { pk: p.vaultUsd, m: 0 }, setAndForget: { pk: p.vaultUsd, m: 0 }, limitOrder: { pk: p.vaultUsd, m: 0 } };
  const mark = (k: keyof typeof dd, v: number) => { const x = dd[k]; x.pk = Math.max(x.pk, v); x.m = Math.max(x.m, (x.pk - v) / x.pk); };

  const advanceClock = (t: number) => {
    // process rolls and hourly ticks due before t, in time order
    while (true) {
      const due = Math.min(nextRoll, nextTick);
      if (due > t || due >= t1) break;
      const span = (due - lastT) / H;
      if (mode === "deployed") hoursDeployed += span; else hoursParked += span;
      lastT = due;
      if (due === nextRoll) {
        rollReverie(due, lastPrice);
        rollSf(lastPrice);
        nextRoll += rollS;
      }
      if (due === nextTick) {
        if (p.assignment === "onFill") { rev.pullFilled(); sf.pullFilled(); }
        tick(due, lastPrice);
        nextTick += p.decisionEveryHours * H;
      }
    }
  };

  for (const pt of path) {
    if (pt.t >= t1) break;
    advanceClock(pt.t);
    rev.step(pt, fee, pt.volumeUsd);
    sf.step(pt, fee, pt.volumeUsd);
    if (pt.price <= mid && loQuote > 0) {
      const q = Math.min(loQuote, pt.volumeUsd);
      loQuote -= q;
      loBase += q / mid;
    }
    lastPrice = pt.price;
    minPrice = Math.min(minPrice, pt.price);
    mark("reverie", rev.value(pt.price) + lend);
    mark("setAndForget", sf.value(pt.price));
    mark("limitOrder", loQuote + loBase * pt.price);
  }
  advanceClock(t1);
  const span = (t1 - lastT) / H;
  if (mode === "deployed") hoursDeployed += span; else hoursParked += span;
  accrue(t1);
  const pEnd = lastPrice;

  // ---------- results
  const rent = (b: Book) => b.arrays.size * p.costs.binArrayRentSol * p.costs.solUsd;
  const rentIfPaidUsd = { reverie: rent(rev), setAndForget: rent(sf) };
  const revCosts = (p.costs.txPerRoll * p.seasonRolls + p.costs.txPerMove * moves) * txUsd + (p.costs.payBinArrayRent ? rentIfPaidUsd.reverie : 0);
  const sfCosts = p.costs.txPerRoll * p.seasonRolls * txUsd + (p.costs.payBinArrayRent ? rentIfPaidUsd.setAndForget : 0);
  const revFees = rev.fees(pEnd), sfFees = sf.fees(pEnd);
  const revEnd = rev.value(pEnd) + lend - revCosts;
  const sfEnd = sf.value(pEnd) - sfCosts;
  const loCosts = 2 * txUsd;
  const loEnd = loQuote + loBase * pEnd - loCosts;
  const lendOnlyInterest = p.vaultUsd * growth(p.lendApy, p.seasonRolls * p.rollHours);
  const lendEnd = p.vaultUsd + lendOnlyInterest - 2 * txUsd;

  const res = (endValue: number, inv: { base: number; spent: number }, feesUsd: number, lendUsd: number, costsUsd: number, mv: number, maxDd: number): StrategyResult => ({
    endValue, pnl: endValue - p.vaultUsd, filledUsd: Math.max(0, inv.spent), baseHeld: inv.base,
    avgEntry: inv.base > 1e-12 ? Math.max(0, inv.spent) / inv.base : null, feesUsd, lendUsd, costsUsd, moves: mv, maxDrawdownPct: maxDd * 100,
  });
  const diff = revEnd - sfEnd;
  const feesDiff = revFees - sfFees;
  const costsDiff = sfCosts - revCosts;

  return {
    t0, t1, p0, pEnd, minPrice, zone, touched: minPrice <= zone.hi, fellThroughLo: minPrice < zone.lo,
    moves, hoursDeployed, hoursParked, decisions, rentIfPaidUsd,
    strategies: {
      reverie: res(revEnd, rev.inventory(), revFees, lendInterest, revCosts, moves, dd.reverie.m),
      setAndForget: res(sfEnd, sf.inventory(), sfFees, 0, sfCosts, 0, dd.setAndForget.m),
      limitOrder: res(loEnd, { base: loBase, spent: p.vaultUsd - loQuote }, 0, 0, loCosts, 0, dd.limitOrder.m),
      lendOnly: res(lendEnd, { base: 0, spent: 0 }, 0, lendOnlyInterest, 2 * txUsd, 0, 0),
    },
    vsSetAndForget: { diff, lendCarry: lendInterest, feesDiff, costsDiff, inventoryDiff: diff - lendInterest - feesDiff - costsDiff },
  };
}

/** Cohort launch times: one every `launchEveryHours` while a full season fits before `end`. */
export function cohortStarts(start: number, end: number, p: Pick<SeasonParams, "launchEveryHours" | "seasonRolls" | "rollHours">): number[] {
  const out: number[] = [];
  const len = p.seasonRolls * p.rollHours * H;
  for (let t = Math.ceil(start / H) * H; t + len <= end; t += p.launchEveryHours * H) out.push(t);
  return out;
}

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface SeasonAggregate {
  cohorts: number;
  /** Non-overlapping seasons in the span: the honest sample size. */
  independentSeasons: number;
  touched: number;
  byStrategy: Record<StrategyId, { medianPnl: number; meanPnl: number; winsVsLend: number; totalFees: number; worstPnl: number; worstDrawdownPct: number }>;
  vsSetAndForget: { medianDiff: number; meanDiff: number; positive: number; meanLendCarry: number; meanFeesDiff: number; meanCostsDiff: number; meanInventoryDiff: number };
  meanShareParked: number;
  meanRentIfPaidUsd: { reverie: number; setAndForget: number };
}

export function aggregateSeasons(rs: SeasonResult[], p: SeasonParams): SeasonAggregate {
  const ids: StrategyId[] = ["reverie", "setAndForget", "limitOrder", "lendOnly"];
  const by = {} as SeasonAggregate["byStrategy"];
  for (const id of ids) {
    const x = rs.map((r) => r.strategies[id]);
    by[id] = {
      medianPnl: median(x.map((s) => s.pnl)),
      meanPnl: x.reduce((a, s) => a + s.pnl, 0) / Math.max(1, x.length),
      winsVsLend: rs.filter((r) => r.strategies[id].endValue > r.strategies.lendOnly.endValue).length,
      totalFees: x.reduce((a, s) => a + s.feesUsd, 0),
      worstPnl: Math.min(...x.map((s) => s.pnl)),
      worstDrawdownPct: Math.max(...x.map((s) => s.maxDrawdownPct)),
    };
  }
  const mean = (f: (r: SeasonResult) => number) => rs.reduce((a, r) => a + f(r), 0) / Math.max(1, rs.length);
  const span = rs.length ? rs[rs.length - 1].t1 - rs[0].t0 : 0;
  return {
    cohorts: rs.length,
    independentSeasons: Math.floor(span / (p.seasonRolls * p.rollHours * H)),
    touched: rs.filter((r) => r.touched).length,
    byStrategy: by,
    vsSetAndForget: {
      medianDiff: median(rs.map((r) => r.vsSetAndForget.diff)),
      meanDiff: mean((r) => r.vsSetAndForget.diff),
      positive: rs.filter((r) => r.vsSetAndForget.diff > 0).length,
      meanLendCarry: mean((r) => r.vsSetAndForget.lendCarry),
      meanFeesDiff: mean((r) => r.vsSetAndForget.feesDiff),
      meanCostsDiff: mean((r) => r.vsSetAndForget.costsDiff),
      meanInventoryDiff: mean((r) => r.vsSetAndForget.inventoryDiff),
    },
    meanShareParked: mean((r) => r.hoursParked / Math.max(1e-9, r.hoursParked + r.hoursDeployed)),
    meanRentIfPaidUsd: { reverie: mean((r) => r.rentIfPaidUsd.reverie), setAndForget: mean((r) => r.rentIfPaidUsd.setAndForget) },
  };
}
