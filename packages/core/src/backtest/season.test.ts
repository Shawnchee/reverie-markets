import { test } from "node:test";
import assert from "node:assert/strict";
import { runSeason, cohortStarts } from "./season.ts";
import { PREREGISTERED_V2 } from "./params.ts";
import type { FeeParams, PathPoint } from "../binsim.ts";

const H = 3600;
const fee: FeeParams = { binStep: 80, baseFeeBps: 20, protocolShareBps: 1000 };
const t0 = 1000 * H;
const P = PREREGISTERED_V2;
const txUsd = P.costs.txSol * P.costs.solUsd;
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);
const hist = (f: (i: number) => number) => Array.from({ length: 200 }, (_, i) => { const c = f(i); return { t: t0 - (200 - i) * H, o: c, h: c, l: c, c, v: 1e6 }; });
const volatile = hist((i) => (i % 2 ? 1.02 : 1)); // σ ≈ 2.3%/√h -> z(P=1, top 0.9, H=24) ≈ 0.94 -> deploy
const pathOf = (f: (h: number) => number): PathPoint[] => Array.from({ length: 672 }, (_, h) => ({ t: t0 + h * H, price: f(h), volumeUsd: 1e9 }));

test("flat 4-week path above the zone: Reverie parks the 75%; Lend-only beats it by the resting tranche's carry", () => {
  const r = runSeason({ path: pathOf(() => 1), hourly: hist(() => 1), t0, fee }, P);
  const g = 1.0365 ** (672 / 8760) - 1; // ln 1.0365 = 0.035850; × 672/8760 = 0.0027501; e^x − 1 = 0.0027539
  close(7500 * g, 20.654, 1e-3);
  close(10_000 * g, 27.539, 1e-3);
  close(r.strategies.reverie.endValue, 2500 + 7500 * (1 + g) - 3 * 4 * txUsd);
  close(r.strategies.lendOnly.endValue, 10_000 * (1 + g) - 2 * txUsd);
  close(r.strategies.setAndForget.endValue, 10_000 - 3 * 4 * txUsd);
  assert.equal(r.hoursDeployed, 0);
  assert.equal(r.moves, 0);
});

test("dip into the zone and rebound inside week 1: fills reverse (no token left), fees earned both ways", () => {
  const r = runSeason({ path: pathOf((h) => (h >= 2 && h < 10 ? 0.85 : 1)), hourly: volatile, t0, fee }, P);
  for (const k of ["reverie", "setAndForget"] as const) {
    assert.ok(r.strategies[k].baseHeld < 1e-9, `${k} base ${r.strategies[k].baseHeld}`);
    assert.ok(r.strategies[k].feesUsd > 0);
  }
  // limit order at the midpoint 0.825 never fills (low 0.85)
  assert.equal(r.strategies.limitOrder.baseHeld, 0);
});

test("dip held across a roll is assigned: a later rebound does not sell it back", () => {
  const stay = runSeason({ path: pathOf((h) => (h >= 2 ? 0.85 : 1)), hourly: volatile, t0, fee }, P);
  const rebound = runSeason({ path: pathOf((h) => (h >= 2 && h < 200 ? 0.85 : 1)), hourly: volatile, t0, fee }, P);
  const a = stay.strategies.setAndForget.baseHeld, b = rebound.strategies.setAndForget.baseHeld;
  assert.ok(a > 0);
  close(b, a, 1e-6 * a); // same token held: assigned at the hour-168 roll
  assert.ok(rebound.strategies.setAndForget.endValue > stay.strategies.setAndForget.endValue); // marked higher
  assert.ok(stay.strategies.reverie.baseHeld > 0);
});

test("onFill (backtest-only) keeps the token on a rebound inside the week", () => {
  const r = runSeason({ path: pathOf((h) => (h >= 2 && h < 10 ? 0.85 : 1)), hourly: volatile, t0, fee }, { ...P, assignment: "onFill" });
  assert.ok(r.strategies.setAndForget.baseHeld > 0);
});

test("cohort starts: weekly launches of 4-week seasons in a 10-week span -> 7", () => {
  assert.equal(cohortStarts(0, 10 * 168 * H, P).length, 7);
});
