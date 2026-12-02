// Black-Scholes for European options, with Greeks.
//
// Every number this produces is a model value: "model: Black-Scholes at realised vol, not a
// market price". Inputs: spot S, strike K, time to expiry T in years, sigma annualised, rate r
// (continuously compounded; the PRD prices with r = 0).

import { normCdf, normPdf } from "./normal.ts";

export type OptionType = "call" | "put";

export interface BsInput {
  spot: number;
  strike: number;
  /** Years to expiry. 7 days = 7 / 365. */
  t: number;
  /** Annualised volatility, e.g. 0.8 for 80%. */
  sigma: number;
  /** Continuously compounded risk-free rate. Default 0. */
  r?: number;
}

export interface Greeks {
  /** dV/dS. */
  delta: number;
  /** d²V/dS². */
  gamma: number;
  /** dV/dσ for a 1.00 change in sigma. Divide by 100 for one vol point. */
  vega: number;
  /** dV/dt per year (negative = decay). Divide by 365 for per day. */
  theta: number;
  /** dV/dr for a 1.00 change in r. */
  rho: number;
}

export interface BsResult extends Greeks {
  type: OptionType;
  price: number;
  d1: number;
  d2: number;
  /** Risk-neutral chance of expiring in the money: N(d2) for a call, N(−d2) for a put. */
  probItm: number;
}

function validate(i: BsInput) {
  if (!(i.spot > 0)) throw new Error("spot must be > 0");
  if (!(i.strike > 0)) throw new Error("strike must be > 0");
  if (!(i.t >= 0)) throw new Error("t must be >= 0");
  if (!(i.sigma >= 0)) throw new Error("sigma must be >= 0");
  if (!Number.isFinite(i.r ?? 0)) throw new Error("r must be finite");
}

/** Price and Greeks. At t = 0 or sigma = 0 the option is worth its (discounted) intrinsic value. */
export function blackScholes(type: OptionType, input: BsInput): BsResult {
  validate(input);
  const { spot: S, strike: K, t: T, sigma } = input;
  const r = input.r ?? 0;
  const df = Math.exp(-r * T);
  const sqrtT = Math.sqrt(T);
  const sd = sigma * sqrtT;

  if (sd === 0) {
    // Deterministic limit: the forward S·e^{rT} against K.
    const fwd = S * Math.exp(r * T);
    const itm = type === "call" ? fwd > K : fwd < K;
    const sign = type === "call" ? 1 : -1;
    const price = Math.max(sign * (S - K * df), 0);
    const d = fwd > K ? Infinity : fwd < K ? -Infinity : 0;
    return {
      type, price, d1: d, d2: d, probItm: itm ? 1 : 0,
      delta: itm ? sign : 0, gamma: 0, vega: 0,
      theta: itm ? -sign * r * K * df : 0,
      rho: itm ? sign * K * T * df : 0,
    };
  }

  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / sd;
  const d2 = d1 - sd;
  const pdf1 = normPdf(d1);
  const gamma = pdf1 / (S * sd);
  const vega = S * pdf1 * sqrtT;
  const decay = (-S * pdf1 * sigma) / (2 * sqrtT);

  if (type === "call") {
    const Nd2 = normCdf(d2);
    return {
      type, d1, d2, gamma, vega,
      price: S * normCdf(d1) - K * df * Nd2,
      delta: normCdf(d1),
      theta: decay - r * K * df * Nd2,
      rho: K * T * df * Nd2,
      probItm: Nd2,
    };
  }
  const Nmd2 = normCdf(-d2);
  return {
    type, d1, d2, gamma, vega,
    price: K * df * Nmd2 - S * normCdf(-d1),
    delta: normCdf(d1) - 1,
    theta: decay + r * K * df * Nmd2,
    rho: -K * T * df * Nmd2,
    probItm: Nmd2,
  };
}

export const bsCall = (i: BsInput) => blackScholes("call", i);
export const bsPut = (i: BsInput) => blackScholes("put", i);
