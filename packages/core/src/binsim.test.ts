import { test } from "node:test";
import assert from "node:assert/strict";
import { newSim, step, initialActive, lpFeeFactor, holdingsTotal, type FeeParams } from "./binsim.ts";
import { dropDust } from "./candles.ts";

// bin step 80, base fee 0.2%, protocol share 10% (the real BONK-USDC values)
const P: FeeParams = { binStep: 80, baseFeeBps: 20, protocolShareBps: 1000 };
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);
const BIG = 1e12;
const oneBin = () => newSim(initialActive(1.009, 80), new Map([[0, { quote: 1000, base: 0 }]])); // active = 1

test("LP fee factor: 0.002/0.998 × 0.9 = 0.0018036072", () => close(lpFeeFactor(P), 0.0018036072, 1e-10));

test("down pass: $1,000 at price 1 -> 1,000 token + 1.803607 token fee", () => {
  const s = oneBin();
  assert.equal(s.activeId, 1);
  step(s, { t: 1, price: 0.99, volumeUsd: BIG }, P);
  close(s.bins.get(0)!.base, 1000);
  close(s.bins.get(0)!.quote, 0);
  close(s.feesBase, 1.803607);
  assert.equal(s.feesQuote, 0);
});

test("up pass after the fill: back to 1,000 USDC + 1.803607 USDC fee", () => {
  const s = oneBin();
  step(s, { t: 1, price: 0.99, volumeUsd: BIG }, P);
  step(s, { t: 2, price: 1.02, volumeUsd: BIG }, P);
  close(s.bins.get(0)!.quote, 1000);
  close(s.feesQuote, 1.803607);
  assert.equal(s.events.length, 2);
});

test("entering the bin without passing it earns nothing", () => {
  const s = oneBin();
  step(s, { t: 1, price: 1.0001, volumeUsd: BIG }, P); // active 1 -> 0 : bin 0 is now active, not passed
  assert.equal(s.activeId, 0);
  assert.deepEqual(holdingsTotal(s), { quote: 1000, base: 0 });
  assert.equal(s.feesBase + s.feesQuote, 0);
});

test("volume cap: $400 candle converts 40% only, fee 0.721443", () => {
  const s = oneBin();
  step(s, { t: 1, price: 0.99, volumeUsd: 400 }, P);
  close(s.bins.get(0)!.base, 400);
  close(s.bins.get(0)!.quote, 600);
  close(s.feesBase, 0.721443);
  assert.equal(s.cappedSteps, 1);
});

test("flicker at a bin edge smaller than the fee does not count as a pass", () => {
  const s = newSim(0, new Map([[-1, { quote: 100, base: 0 }]]));
  for (let i = 0; i < 50; i++) step(s, { t: i, price: i % 2 ? 0.9995 : 1.0005, volumeUsd: BIG }, P);
  assert.equal(s.events.length, 0);
});

test("dust filter drops low-volume candles, close included", () => {
  const k = (v: number, c: number) => ({ t: 0, o: 1, h: c, l: 1, c, v });
  const r = dropDust([k(1000, 1), k(0.0001, 10), k(60, 1.01)], 50);
  assert.equal(r.kept.length, 2);
  assert.equal(r.dropped, 1);
});
