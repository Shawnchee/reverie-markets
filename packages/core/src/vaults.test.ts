import { test } from "node:test";
import assert from "node:assert/strict";
import { capacity, checkEligibility, lotExpFor, seriesStrikes, VAULT_PRESETS } from "./vaults.ts";

test("eligibility lists every failing rule", () => {
  const ok = checkEligibility({ coinId: "meteora", marketCapUsd: 91_624_444, volume24hUsd: 12_719_261, historyDays: 400 });
  assert.equal(ok.eligible, true);
  const bad = checkEligibility({ coinId: "x", marketCapUsd: 2_000_000, volume24hUsd: null, historyDays: 12 });
  assert.equal(bad.eligible, false);
  assert.equal(bad.failReasons.length, 3);
  assert.match(bad.failReasons[1], /unknown/);
});

test("lot size keeps a contract worth at least $0.10", () => {
  assert.equal(lotExpFor(0.22), 0); // JUP
  assert.equal(lotExpFor(150), 0); // SOL
  assert.equal(lotExpFor(0.05), 1);
  assert.equal(lotExpFor(0.00002), 4); // 10,000 tokens = $0.20
  assert.throws(() => lotExpFor(0));
});

test("strikes pass the program's distance rule (hand-computed)", () => {
  // spot $0.226212, 1% OTM put: floor(226212 × 0.99) = 223949 (the devnet epoch-1 strike)
  assert.deepEqual(seriesStrikes("put", 226_212, 100, 200), { k1: 223_949, k2: 0 });
  // put spread 2% wide: width floor(226212 × 0.02) = 4524
  assert.deepEqual(seriesStrikes("putSpread", 226_212, 100, 200), { k1: 223_949, k2: 219_425 });
  // call spread: ceil(226212 × 1.01) = ceil(228474.12) = 228475
  assert.deepEqual(seriesStrikes("callSpread", 226_212, 100, 200), { k1: 228_475, k2: 232_999 });
  for (const [k, otm] of [["put", 100], ["putSpread", 300], ["callSpread", 300]] as const) {
    const { k1 } = seriesStrikes(k, 1_000_003, otm, 200);
    if (k === "callSpread") assert.ok(k1 * 10_000 >= 1_000_003 * (10_000 + otm));
    else assert.ok(k1 * 10_000 <= 1_000_003 * (10_000 - otm));
  }
});

test("capacity matches the program's rounding", () => {
  // $7.000123 vault, put at $0.223949: floor(7000123 / 223949) = 31
  assert.equal(capacity("put", 7_000_123, 223_949, 0, 2_500), 31);
  // spread: 25% at risk = floor(1750030.75) = 1750030; / 4524 = 386
  assert.equal(capacity("putSpread", 7_000_123, 223_949, 219_425, 2_500), 386);
});

test("presets respect the program bounds", () => {
  for (const p of Object.values(VAULT_PRESETS)) {
    assert.ok(p.minOtmBps >= 100 && p.askFloorBps >= 5 && p.saleWindow >= 300 && p.saleWindow <= 3_600 && p.maxEpoch <= 8 * 86_400);
  }
});
