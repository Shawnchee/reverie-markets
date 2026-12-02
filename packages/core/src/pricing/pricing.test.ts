// Expected values are hand-computed or taken from Hull, "Options, Futures, and Other Derivatives"
// (Example 15.6: S 42, K 40, r 10%, σ 20%, T 0.5; Example 19.1: S 49, K 50, r 5%, σ 20%, T 20 weeks),
// cross-checked with an independent Python implementation using math.erfc.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normCdf, normPdf, blackScholes, bsCall, bsPut, closeToCloseVol, trailingVol, parkinsonVol, pricingSigma,
  volCone, quantile, quoteSeries, payoutAtExpiry, logReturns, type BsInput,
} from "./index.ts";

const close = (a: number, b: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} got ${a}, want ${b} (±${tol})`);

test("normCdf matches reference values to 1e-14", () => {
  const ref: [number, number][] = [
    [0, 0.5], [1, 0.8413447460685429], [-1.96, 0.02499789514822043], [2, 0.9772498680518208],
    [-3, 0.0013498980316300957], [0.5, 0.691462461274013], [-6, 9.865876450377014e-10], [8, 0.9999999999999993],
  ];
  for (const [x, p] of ref) close(normCdf(x), p, 1e-14, `N(${x})`);
  for (const x of [-5, -1.3, 0.2, 2.7]) close(normCdf(x) + normCdf(-x), 1, 1e-15, "symmetry");
  assert.equal(normCdf(-40), 0);
  assert.equal(normCdf(40), 1);
  close(normPdf(0), 0.3989422804014327, 1e-16);
});

test("ATM, r = 0, σ 20%, T 1: call = put = 100(N(0.1) − N(−0.1)) and Greeks", () => {
  const i: BsInput = { spot: 100, strike: 100, t: 1, sigma: 0.2 };
  const c = bsCall(i);
  const p = bsPut(i);
  close(c.d1, 0.1, 1e-15);
  close(c.d2, -0.1, 1e-15);
  close(c.price, 7.965567455405804, 1e-11);
  close(p.price, 7.965567455405804, 1e-11);
  close(c.delta, 0.539827837277029, 1e-13);
  close(p.delta, -0.460172162722971, 1e-13);
  close(c.gamma, 0.01984762737385059, 1e-15); // φ(0.1) / (S σ √T)
  close(c.vega, 39.69525474770118, 1e-11); // S φ(0.1) √T
  close(c.theta, -3.969525474770118, 1e-11); // −S φ(0.1) σ / (2 √T), per year
  close(p.theta, c.theta, 1e-12); // r = 0: same decay
  close(c.probItm, 0.460172162722971, 1e-13); // N(d2)
  close(p.probItm, 0.539827837277029, 1e-13); // N(−d2)
});

test("Hull Example 15.6: call 4.76, put 0.81", () => {
  const i: BsInput = { spot: 42, strike: 40, t: 0.5, sigma: 0.2, r: 0.1 };
  close(bsCall(i).price, 4.759422392871535, 1e-10);
  close(bsPut(i).price, 0.8085993729000958, 1e-10);
});

test("Hull Example 19.1 Greeks: Δ 0.522, Γ 0.066, vega 12.1, Θ −4.31/yr", () => {
  const c = bsCall({ spot: 49, strike: 50, t: 0.3846, sigma: 0.2, r: 0.05 });
  close(c.price, 2.4004610869656666, 1e-10);
  close(c.delta, 0.5216016339715761, 1e-12);
  close(c.gamma, 0.06554537725247868, 1e-12);
  close(c.vega, 12.105242754243843, 1e-10);
  close(c.theta, -4.305389964546104, 1e-10);
});

test("put-call parity: C − P = S − K e^{−rT}", () => {
  for (const [S, K, t, sigma, r] of [[0.4, 0.36, 7 / 365, 0.9, 0], [150, 170, 0.1, 0.6, 0.04], [1, 2, 2, 1.5, 0.01]]) {
    const i = { spot: S, strike: K, t, sigma, r };
    close(bsCall(i).price - bsPut(i).price, S - K * Math.exp(-r * t), 1e-12 * Math.max(S, K));
  }
});

test("Greeks match finite differences", () => {
  const base: BsInput = { spot: 0.4, strike: 0.38, t: 7 / 365, sigma: 0.85, r: 0.02 };
  for (const type of ["call", "put"] as const) {
    const g = blackScholes(type, base);
    const px = (o: Partial<BsInput>) => blackScholes(type, { ...base, ...o }).price;
    const h = 1e-5;
    close(g.delta, (px({ spot: 0.4 + h }) - px({ spot: 0.4 - h })) / (2 * h), 1e-6, `${type} delta`);
    close(g.gamma, (px({ spot: 0.4 + h }) - 2 * g.price + px({ spot: 0.4 - h })) / (h * h), 1e-2, `${type} gamma`);
    close(g.vega, (px({ sigma: 0.85 + h }) - px({ sigma: 0.85 - h })) / (2 * h), 1e-6, `${type} vega`);
    // theta = dV/dt (calendar), i.e. minus the derivative in time to expiry
    close(g.theta, -(px({ t: base.t + h }) - px({ t: base.t - h })) / (2 * h), 1e-5, `${type} theta`);
    close(g.rho, (px({ r: 0.02 + h }) - px({ r: 0.02 - h })) / (2 * h), 1e-7, `${type} rho`);
  }
});

test("expiry and zero-vol limits are intrinsic", () => {
  assert.equal(bsPut({ spot: 0.3, strike: 0.36, t: 0, sigma: 0.9 }).price, 0.36 - 0.3);
  assert.equal(bsPut({ spot: 0.4, strike: 0.36, t: 0, sigma: 0.9 }).price, 0);
  const c = bsCall({ spot: 0.4, strike: 0.36, t: 0.1, sigma: 0 });
  close(c.price, 0.04, 1e-15);
  assert.equal(c.delta, 1);
  assert.equal(c.probItm, 1);
  assert.throws(() => bsCall({ spot: 0, strike: 1, t: 1, sigma: 0.5 }));
  assert.throws(() => bsCall({ spot: 1, strike: 1, t: -1, sigma: 0.5 }));
  assert.throws(() => bsCall({ spot: 1, strike: 1, t: 1, sigma: NaN }));
});

test("realised vol: three hourly returns ±10%, annualised by √8760", () => {
  const closes = [100, 110, 99, 108.9];
  close(closeToCloseVol(closes), 10.843647255900997, 1e-12);
  // per-period vol is the sample stdev of [ln 1.1, ln 0.9, ln 1.1]
  close(closeToCloseVol(closes, 1), 10.843647255900997 / Math.sqrt(8760), 1e-14);
  assert.throws(() => closeToCloseVol([1, 2]));
  assert.throws(() => logReturns([1, 0, 2]));
  assert.equal(closeToCloseVol([5, 5, 5, 5]), 0);
});

test("trailing vol uses only the last n returns", () => {
  const closes = [1, 100, 100, 110, 99, 108.9]; // the 1 → 100 jump is outside a 3-return window
  close(trailingVol(closes, 3), 10.843647255900997, 1e-12);
  assert.throws(() => trailingVol(closes, 6));
});

test("Parkinson vol", () => {
  close(parkinsonVol([101, 112, 105], [99, 108, 98]), 2.612912926972875, 1e-12);
  assert.equal(parkinsonVol([2, 2], [2, 2]), 0);
  assert.throws(() => parkinsonVol([1], [2]));
});

test("pricing sigma = max(RV7, RV30)", () => {
  // 30 calm days of ±0.1% steps, then a jumpy final week of ±2%: RV7 wins.
  const calm = Array.from({ length: 720 - 168 + 1 }, (_, i) => 1 + (i % 2) * 0.001);
  const jumpy: number[] = [];
  let last = calm[calm.length - 1];
  for (let i = 0; i < 168; i++) jumpy.push((last *= i % 2 ? 1.02 : 1 / 1.02));
  const closes = [...calm, ...jumpy];
  assert.equal(closes.length, 721);
  const s = pricingSigma(closes);
  assert.equal(s.source, "rv7");
  assert.equal(s.sigma, s.rv7);
  assert.ok(s.rv7 > s.rv30);
  // reversed (jumpy first, calm last): RV30 wins.
  const r = pricingSigma([...jumpy.slice().reverse(), ...calm]);
  assert.equal(r.source, "rv30");
  assert.throws(() => pricingSigma(closes.slice(1)));
});

test("quantile interpolates linearly", () => {
  assert.equal(quantile([1, 2, 3, 4], 0), 1);
  assert.equal(quantile([1, 2, 3, 4], 1), 4);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile([10], 0.3), 10);
});

test("vol cone: latest window, ordering and percentile", () => {
  // Regime that steps up: older windows calm, latest window wild, so current = max, percentile 1.
  const closes: number[] = [1];
  for (let i = 1; i <= 24 * 10; i++) {
    const amp = i > 24 * 9 ? 0.05 : 0.005;
    closes.push(closes[i - 1] * (i % 2 ? 1 + amp : 1 / (1 + amp)));
  }
  const [row] = volCone(closes, [24], 24);
  assert.equal(row.samples, 10);
  assert.equal(row.current, row.max);
  assert.equal(row.percentile, 1);
  assert.ok(row.min <= row.p25 && row.p25 <= row.median && row.median <= row.p75 && row.p75 <= row.max);
  close(row.current, trailingVol(closes, 24), 1e-15);
  assert.throws(() => volCone(closes, [24 * 10 + 1]));
});

// JUP-like weekly series: spot $0.40, σ 90%, 7 days, r = 0.
const JUP = { spot: 0.4, t: 7 / 365, sigma: 0.9 };

test("cash-secured put 10% OTM: premium, collateral, break-even, N(−d2)", () => {
  const q = quoteSeries({ kind: "put", strike: 0.36 }, JUP);
  close(q.premium, 0.0052388150190485205, 1e-14);
  assert.equal(q.collateral, 0.36);
  close(q.maxLoss, 0.36 - q.premium, 1e-15);
  close(q.breakEven, 0.36 - q.premium, 1e-15);
  close(q.returnOnCollateral, q.premium / 0.36, 1e-15);
  close(q.probPayout, 0.21680638031967925, 1e-13);
  assert.equal(q.probMaxPayout, 0);
  assert.ok(q.delta < 0 && q.gamma > 0 && q.vega > 0 && q.theta < 0);
});

test("put credit spread 0.36/0.32", () => {
  const q = quoteSeries({ kind: "putSpread", k1: 0.36, k2: 0.32 }, JUP);
  close(q.premium, 0.004587595764553684, 1e-14);
  close(q.collateral, 0.04, 1e-15);
  close(q.maxLoss, 0.04 - q.premium, 1e-15);
  close(q.breakEven, 0.36 - q.premium, 1e-15);
  close(q.probPayout, 0.21680638031967925, 1e-13);
  close(q.probMaxPayout, 0.04199078283764631, 1e-13);
  assert.equal(q.legs.length, 2);
  // a spread is cheaper than the naked put and has smaller vega
  const naked = quoteSeries({ kind: "put", strike: 0.36 }, JUP);
  assert.ok(q.premium < naked.premium && q.vega < naked.vega);
});

test("call credit spread 0.44/0.48", () => {
  const q = quoteSeries({ kind: "callSpread", k1: 0.44, k2: 0.48 }, JUP);
  close(q.premium, 0.004939628594507247, 1e-14);
  close(q.collateral, 0.04, 1e-15);
  close(q.breakEven, 0.44 + q.premium, 1e-15);
  close(q.probPayout, 0.20411181715690999, 1e-13);
  close(q.probMaxPayout, 0.06361145775550464, 1e-13);
  assert.ok(q.delta > 0);
});

test("bad series are rejected", () => {
  assert.throws(() => quoteSeries({ kind: "putSpread", k1: 0.32, k2: 0.36 }, JUP));
  assert.throws(() => quoteSeries({ kind: "callSpread", k1: 0.48, k2: 0.44 }, JUP));
  assert.throws(() => quoteSeries({ kind: "put", strike: 0 }, JUP));
});

test("payout at expiry matches the PRD §8 settle formulas, including full loss", () => {
  const put = { kind: "put", strike: 0.36 } as const;
  const ps = { kind: "putSpread", k1: 0.36, k2: 0.32 } as const;
  const cs = { kind: "callSpread", k1: 0.44, k2: 0.48 } as const;
  assert.equal(payoutAtExpiry(put, 0.5), 0);
  close(payoutAtExpiry(put, 0.3), 0.06, 1e-15);
  assert.equal(payoutAtExpiry(put, 0), 0.36); // full loss: token goes to zero
  close(payoutAtExpiry(ps, 0.34), 0.02, 1e-15);
  close(payoutAtExpiry(ps, 0.1), 0.04, 1e-15); // capped at the width
  assert.equal(payoutAtExpiry(ps, 0.36), 0);
  close(payoutAtExpiry(cs, 0.46), 0.02, 1e-15);
  close(payoutAtExpiry(cs, 5), 0.04, 1e-15);
  assert.equal(payoutAtExpiry(cs, 0.44), 0);
});

test("model premium equals discounted expected payout (Monte Carlo sanity, seeded)", () => {
  // Lognormal terminal prices under the model; checks quoteSeries and payoutAtExpiry agree.
  let seed = 42; // mulberry32
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
  const n = 200_000;
  const { spot, t, sigma } = JUP;
  const ps = { kind: "putSpread", k1: 0.36, k2: 0.32 } as const;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += payoutAtExpiry(ps, spot * Math.exp(-0.5 * sigma * sigma * t + sigma * Math.sqrt(t) * gauss()));
  close(sum / n, quoteSeries(ps, JUP).premium, 1e-4); // ~4 standard errors
});
