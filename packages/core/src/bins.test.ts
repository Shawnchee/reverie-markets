import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rawPriceOfBin, priceOfBin, binOfPrice, binArrayIndex, binArrayIndexesFor, bidRangeForZone, spotSplit, baseFromFilledBin, binCount,
} from "./bins.ts";

const close = (a: number, b: number, rel = 1e-9) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${a} !≈ ${b}`);
const BONK = { x: 5, y: 6 };

test("bin 0 is price 1 per raw unit; decimals shift UI price", () => {
  assert.equal(rawPriceOfBin(0, 80), 1);
  close(priceOfBin(0, 80, BONK), 0.1); // 10^(5-6)
});

test("hand-computed: 1.008^100 = 2.218468", () => {
  // ln(1.008) = 0.00796817, ×100 = 0.796817; e^0.796817 = e^0.8 × e^-0.003183 = 2.225541 × 0.996822 = 2.218468
  close(rawPriceOfBin(100, 80), 2.218468, 1e-6);
  close(rawPriceOfBin(-100, 80), 1 / 2.218468, 1e-6);
});

test("matches the live devnet pool: active bin -1066, bin step 80 -> 0.00020467875718780 per raw unit", () => {
  // Value read from the devnet mBONK/USDC pool via the Meteora SDK on 2 Dec 2026.
  close(rawPriceOfBin(-1066, 80), 0.00020467875718780298697, 1e-9);
});

test("binOfPrice inverts priceOfBin and rounds as asked", () => {
  for (const id of [-1066, -1, 0, 1, 437]) assert.equal(binOfPrice(priceOfBin(id, 80, BONK), 80, BONK, "floor"), id);
  const mid = Math.sqrt(priceOfBin(10, 50, BONK) * priceOfBin(11, 50, BONK));
  assert.equal(binOfPrice(mid, 50, BONK, "floor"), 10);
  assert.equal(binOfPrice(mid, 50, BONK, "ceil"), 11);
  // setup script case: 0.00002 USDC per mBONK -> raw 0.0002 -> exact id -1068.9 -> floor -1069, ceil -1068
  assert.equal(binOfPrice(0.00002, 80, BONK, "floor"), -1069);
  assert.equal(binOfPrice(0.00002, 80, BONK, "ceil"), -1068);
  assert.throws(() => binOfPrice(0, 80, BONK));
});

test("bin array index floors toward -inf (70 bins per array)", () => {
  assert.equal(binArrayIndex(0), 0);
  assert.equal(binArrayIndex(69), 0);
  assert.equal(binArrayIndex(70), 1);
  assert.equal(binArrayIndex(-1), -1);
  assert.equal(binArrayIndex(-70), -1);
  assert.equal(binArrayIndex(-71), -2);
  assert.equal(binArrayIndex(-1076), -16); // spike range -1076..-1069 sat in array -16
  assert.deepEqual(binArrayIndexesFor(-1076, -1069), [-16]);
  assert.deepEqual(binArrayIndexesFor(-71, 70), [-2, -1, 0, 1]);
});

test("bid range: zone fully below price, capped at maxBins from the top", () => {
  const dec = { x: 0, y: 0 }; // raw = UI for easy numbers
  // active bin 0 (price 1). Zone 10%-25% below: [0.75, 0.90], bin step 80.
  // floor(ln 0.9 / ln 1.008) = floor(-13.22) = -14 ; ceil(ln 0.75 / ln 1.008) = ceil(-36.10) = -36
  const r = bidRangeForZone({ lo: 0.75, hi: 0.9 }, 0, 80, dec, 100)!;
  assert.deepEqual(r, { minBinId: -36, maxBinId: -14 });
  assert.equal(binCount(r), 23);
  assert.ok(priceOfBin(r.maxBinId, 80, dec) <= 0.9 && priceOfBin(r.minBinId, 80, dec) >= 0.75);
  // cap keeps bins nearest the price
  assert.deepEqual(bidRangeForZone({ lo: 0.75, hi: 0.9 }, 0, 80, dec, 5), { minBinId: -18, maxBinId: -14 });
});

test("bid range never touches the active bin; null when zone is above price", () => {
  const dec = { x: 0, y: 0 };
  // price already inside the zone: active bin -20 is in [-36, -14] -> top clipped to -21
  assert.deepEqual(bidRangeForZone({ lo: 0.75, hi: 0.9 }, -20, 80, dec, 100), { minBinId: -36, maxBinId: -21 });
  // price below the whole zone -> nothing below active inside the zone
  assert.equal(bidRangeForZone({ lo: 0.75, hi: 0.9 }, -40, 80, dec, 100), null);
});

test("spot split is exact; remainder goes to the top bins", () => {
  const m = spotSplit(10n, { minBinId: -3, maxBinId: -1 });
  assert.deepEqual([...m.entries()], [[-1, 4n], [-2, 3n], [-3, 3n]]);
  const big = spotSplit(2_000_000n, { minBinId: -1076, maxBinId: -1069 });
  assert.equal([...big.values()].reduce((a, b) => a + b, 0n), 2_000_000n);
  assert.equal(big.get(-1076), 250_000n);
});

test("filled bin converts quote to base at the bin price", () => {
  const dec = { x: 0, y: 0 };
  close(baseFromFilledBin(100, 0, 80, dec), 100);
  close(baseFromFilledBin(100, -100, 80, dec), 100 * 2.218468, 1e-6);
});
