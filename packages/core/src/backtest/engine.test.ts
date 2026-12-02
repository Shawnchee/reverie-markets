import { test } from "node:test";
import assert from "node:assert/strict";
import { runRoll, aggregate } from "./engine.ts";
import { PREREGISTERED } from "./params.ts";
import type { FeeParams, PathPoint } from "../binsim.ts";

const H = 3600;
const fee: FeeParams = { binStep: 80, baseFeeBps: 20, protocolShareBps: 1000 };
const t0 = 1000 * H;
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);
const txUsd = PREREGISTERED.costs.txSol * PREREGISTERED.costs.solUsd;
const hist = (f: (i: number) => number) => Array.from({ length: 200 }, (_, i) => { const c = f(i); return { t: t0 - (200 - i) * H, o: c, h: c, l: c, c, v: 1e6 }; });
const flatPath = (price: number): PathPoint[] => Array.from({ length: 168 }, (_, i) => ({ t: t0 + i * H, price, volumeUsd: 1e9 }));

test("flat price above the zone: Reverie parks, others earn nothing, Lend-only wins", () => {
  const r = runRoll({ path: flatPath(1), hourly: hist(() => 1), t0, fee }, PREREGISTERED);
  assert.equal(r.touched, false);
  assert.deepEqual(r.decisions.map((d) => d.mode), ["parked"]);
  const g = 1.0365 ** (168 / 8760) - 1;
  const s = r.strategies;
  close(s.reverie.endValue, 2500 + 7500 * (1 + g) - 3 * txUsd);
  close(s.setAndForget.endValue, 10_000 - 3 * txUsd);
  close(s.limitOrder.endValue, 10_000 - 2 * txUsd);
  close(s.lendOnly.endValue, 10_000 * (1 + g) - 2 * txUsd);
  assert.equal(s.reverie.feesUsd, 0);
  assert.ok(s.lendOnly.endValue > s.reverie.endValue);
  assert.equal(aggregate([r]).byStrategy.reverie.winsVsLend, 0);
});

test("crash through the whole zone: deployed at open, fully filled, marked at a loss", () => {
  // volatile history (±2% alternating) so z at open is small -> deploy
  const hourly = hist((i) => (i % 2 ? 1.02 : 1));
  const path: PathPoint[] = [{ t: t0, price: 1, volumeUsd: 1e9 }, ...Array.from({ length: 167 }, (_, i) => ({ t: t0 + (i + 1) * H, price: 0.5, volumeUsd: 1e9 }))];
  const r = runRoll({ path, hourly, t0, fee }, PREREGISTERED);
  assert.equal(r.decisions[0].mode, "deployed");
  assert.equal(r.fellThroughLo, true);
  const s = r.strategies;
  close(s.reverie.filledUsd, 10_000, 1e-6);
  close(s.setAndForget.filledUsd, 10_000, 1e-6);
  close(s.limitOrder.filledUsd, 10_000, 1e-6);
  // average entry inside the zone [0.75, 0.90]
  assert.ok(s.reverie.avgEntry! > 0.75 && s.reverie.avgEntry! < 0.9);
  // all lose vs Lend: bought 10-25% below and price ended 50% below
  for (const k of ["reverie", "setAndForget", "limitOrder"] as const) assert.ok(s[k].pnl < -3000, `${k} ${s[k].pnl}`);
  // fees earned on the down pass, ~0.18% of fills, paid in token and marked at 0.5
  assert.ok(s.reverie.feesUsd > 0 && s.reverie.feesUsd < 20);
});
