import { test } from "node:test";
import assert from "node:assert/strict";
import { vsLimit, type VsLimitParams } from "./vsLimit.ts";

const P: VsLimitParams = { otmBps: 100, askFloorBps: 5, warmup: 721, premiumShares: [1, 0.5, 0] };
const H = 3600;
const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);

/** 721 warm-up hours wiggling around 1 (RV30 needs them), then the test hour's (low, close). */
function candles(low: number, s1: number) {
  const n = P.warmup;
  const c = Array.from({ length: n }, (_, i) => 1 + (i % 2 ? 0.002 : -0.002));
  c[n - 1] = 1;
  return { t: Array.from({ length: n + 1 }, (_, i) => i * H), c: [...c, s1], l: [...c, low] };
}

test("quiet hour above the strike: the vault keeps the premium, the limit never fills", () => {
  const { hours, summary } = vsLimit(candles(0.995, 1.001), P);
  assert.equal(hours.length, 1);
  const h = hours[0];
  close(h.k, 0.99);
  assert.equal(h.touched, false);
  assert.equal(h.limitPnl, 0);
  assert.equal(h.putLoss, 0);
  assert.ok(h.premium >= 0.99 * 0.0005);
  close(summary.vaultReturnPct[0], (h.premium / h.k) * 100);
  close(summary.vaultReturnPct[2], 0);
  assert.equal(summary.vaultBetterHours, 1);
});

test("dips to the strike and recovers: the limit wins by more than the premium", () => {
  const { hours, summary } = vsLimit(candles(0.98, 1.02), P);
  const h = hours[0];
  assert.equal(h.touched, true);
  close(h.limitPnl, 1.02 - 0.99);
  assert.equal(h.putLoss, 0);
  assert.equal(summary.limitBetterHours, 1);
  assert.equal(summary.touchedAndRecovered, 1);
});

test("closes below the strike: both lose the same; the vault is ahead by exactly the premium", () => {
  const { hours, summary } = vsLimit(candles(0.95, 0.96), P);
  const h = hours[0];
  close(h.putLoss, 0.99 - 0.96);
  close(h.limitPnl, 0.96 - 0.99);
  close(summary.vaultReturnPct[0] - summary.limitReturnPct, (h.premium / h.k) * 100);
  close(summary.vaultReturnPct[2], summary.limitReturnPct);
  assert.equal(summary.closedBelowK, 1);
  assert.ok(summary.worstVaultHourPct < 0);
});

test("a gap in the data is skipped, not spanned", () => {
  const x = candles(0.995, 1.001);
  x.t[P.warmup] += 5 * H;
  assert.equal(vsLimit(x, P).hours.length, 0);
});
