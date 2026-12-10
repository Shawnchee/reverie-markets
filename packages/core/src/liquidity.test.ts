import { test } from "node:test";
import assert from "node:assert/strict";
import { summarisePools, type PoolsResponse } from "./coingecko/coins.ts";
import { checkEligibility, poolCapQty, poolMaxNotionalUsd, ELIGIBILITY_POLICY } from "./vaults.ts";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const pool = (address: string, base: string, quote: string, reserve: string) => ({
  attributes: { name: address, address, reserve_in_usd: reserve, volume_usd: { h24: "0" } },
  relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } },
});

test("summarisePools counts only USDC/USDT/SOL pairs of the mint, once per pool address", () => {
  const r: PoolsResponse = { data: [
    pool("A", MINT, SOL, "1000"),
    pool("B", USDC, MINT, "500"),                                     // mint as quote still counts
    pool("A", MINT, SOL, "1000"),                                     // duplicate address
    pool("C", MINT, "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", "9999"), // JitoSOL: not a counted quote
    pool("D", "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL", SOL, "7777"),    // other token's pool
    pool("E", MINT, USDC, "not a number"),
  ] };
  assert.deepEqual(summarisePools(r, MINT), { countedReserveUsd: 1500, countedPools: 3 });
});

test("liquidity check: absent = not checked, null = fails as unknown, threshold applies", () => {
  const base = { coinId: "x", marketCapUsd: 50e6, volume24hUsd: 5e6, historyDays: 40 };
  assert.equal(checkEligibility(base).checks.length, 3);
  const unknown = checkEligibility({ ...base, poolReserveUsd: null });
  assert.equal(unknown.eligible, false);
  assert.match(unknown.failReasons[0], /DEX pool liquidity .*both sides\) unknown/);
  assert.equal(checkEligibility({ ...base, poolReserveUsd: ELIGIBILITY_POLICY.minPoolReserveUsd - 1 }).eligible, false);
  assert.equal(checkEligibility({ ...base, poolReserveUsd: ELIGIBILITY_POLICY.minPoolReserveUsd }).eligible, true);
});

test("pool cap rounds down and is 0 with no reserves", () => {
  // $2,930,675 reserves × 0.025% = $732.67 notional; contract worth $0.199 -> 3681 contracts
  assert.equal(poolCapQty(2_930_675, 0.199), 3681);
  assert.ok(Math.abs(poolMaxNotionalUsd(2_930_675) - 732.66875) < 1e-9);
  assert.equal(poolCapQty(0, 0.199), 0);
  assert.equal(poolCapQty(1e6, 0), 0);
});
