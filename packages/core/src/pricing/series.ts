// Model quote for one vault series (PRD §4): cash-secured put, put credit spread, call credit spread.
//
// The vault is short the series; the buyer is long. Greeks here are per unit for the buyer (long);
// negate them for the vault. All values are "model: Black-Scholes at realised vol, not a market price".

import { blackScholes, type BsResult, type Greeks } from "./blackScholes.ts";

export type Series =
  | { kind: "put"; strike: number }
  /** Sell the put at k1, buy the put at k2 < k1. */
  | { kind: "putSpread"; k1: number; k2: number }
  /** Sell the call at k1, buy the call at k2 > k1. */
  | { kind: "callSpread"; k1: number; k2: number };

export interface MarketInput {
  spot: number;
  t: number;
  sigma: number;
  r?: number;
}

export interface SeriesQuote extends Greeks {
  series: Series;
  /** Model premium per unit (what the buyer pays). */
  premium: number;
  /** Collateral the vault locks per unit. */
  collateral: number;
  /** Most the vault can lose per unit, net of premium. */
  maxLoss: number;
  /** Underlying price at expiry where the vault breaks even. */
  breakEven: number;
  /** premium / collateral for one epoch. */
  returnOnCollateral: number;
  /** Risk-neutral chance the short leg ends in the money (the vault pays something). */
  probPayout: number;
  /** Risk-neutral chance of the full payout (0 for the cash-secured put: needs a price of zero). */
  probMaxPayout: number;
  legs: BsResult[];
}

function checkSeries(s: Series) {
  if (s.kind === "put") {
    if (!(s.strike > 0)) throw new Error("strike must be > 0");
  } else if (s.kind === "putSpread") {
    if (!(s.k1 > s.k2 && s.k2 > 0)) throw new Error("put spread needs k1 > k2 > 0");
  } else if (!(s.k2 > s.k1 && s.k1 > 0)) {
    throw new Error("call spread needs k2 > k1 > 0");
  }
}

/** Payout per unit at expiry price S (what the buyer receives; the program's settle formula). */
export function payoutAtExpiry(s: Series, S: number): number {
  checkSeries(s);
  if (!(S >= 0)) throw new Error("S must be >= 0");
  switch (s.kind) {
    case "put":
      return Math.max(s.strike - S, 0);
    case "putSpread":
      return Math.min(Math.max(s.k1 - S, 0), s.k1 - s.k2);
    case "callSpread":
      return Math.min(Math.max(S - s.k1, 0), s.k2 - s.k1);
  }
}

const sub = (a: BsResult, b: BsResult): Greeks => ({
  delta: a.delta - b.delta,
  gamma: a.gamma - b.gamma,
  vega: a.vega - b.vega,
  theta: a.theta - b.theta,
  rho: a.rho - b.rho,
});

export function quoteSeries(s: Series, m: MarketInput): SeriesQuote {
  checkSeries(s);
  const at = (type: "call" | "put", strike: number) => blackScholes(type, { spot: m.spot, strike, t: m.t, sigma: m.sigma, r: m.r });

  if (s.kind === "put") {
    const p = at("put", s.strike);
    const { delta, gamma, vega, theta, rho } = p;
    return {
      series: s, delta, gamma, vega, theta, rho,
      premium: p.price,
      collateral: s.strike,
      maxLoss: s.strike - p.price,
      breakEven: s.strike - p.price,
      returnOnCollateral: p.price / s.strike,
      probPayout: p.probItm,
      probMaxPayout: 0,
      legs: [p],
    };
  }
  if (s.kind === "putSpread") {
    const short = at("put", s.k1);
    const long = at("put", s.k2);
    const premium = short.price - long.price;
    const width = s.k1 - s.k2;
    return {
      series: s, ...sub(short, long),
      premium,
      collateral: width,
      maxLoss: width - premium,
      breakEven: s.k1 - premium,
      returnOnCollateral: premium / width,
      probPayout: short.probItm,
      probMaxPayout: long.probItm,
      legs: [short, long],
    };
  }
  const short = at("call", s.k1);
  const long = at("call", s.k2);
  const premium = short.price - long.price;
  const width = s.k2 - s.k1;
  return {
    series: s, ...sub(short, long),
    premium,
    collateral: width,
    maxLoss: width - premium,
    breakEven: s.k1 + premium,
    returnOnCollateral: premium / width,
    probPayout: short.probItm,
    probMaxPayout: long.probItm,
    legs: [short, long],
  };
}
