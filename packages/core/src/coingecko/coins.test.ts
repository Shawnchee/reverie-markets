import { test } from "node:test";
import assert from "node:assert/strict";
import { toHourlyGrid, summariseDepth, COINS, coinBySymbol } from "./coins.ts";
import { jumpStats } from "../pricing/vol.ts";

const H = 3600;

test("toHourlyGrid snaps to the hour, keeps the last point per hour, forward-fills gaps", () => {
  const ms = (s: number) => s * 1000;
  const g = toHourlyGrid([
    [ms(10 * H + 5), 1.0],
    [ms(10 * H + 1800), 1.1], // same hour, later: wins
    [ms(13 * H), 1.3], // hours 11, 12 missing
    [ms(12 * H + 10), 0], // non-positive prices are dropped
  ]);
  assert.deepEqual(g.t, [10 * H, 11 * H, 12 * H, 13 * H]);
  assert.deepEqual(g.c, [1.1, 1.1, 1.1, 1.3]);
  assert.equal(g.filled, 2);
  assert.deepEqual(toHourlyGrid([]), { t: [], c: [], filled: 0 });
});

test("summariseDepth ignores stale, anomalous and zero-depth tickers", () => {
  const t = (name: string, down: number | null, up: number | null, extra: object = {}) => ({
    base: "JUP", target: "USDT", market: { name }, converted_volume: { usd: 1000 },
    cost_to_move_down_usd: down, cost_to_move_up_usd: up, ...extra,
  });
  const d = summariseDepth([
    t("A", 100, 120), t("B", 300, 250), t("NoDepth", 0, 0), t("Null", null, null),
    t("Stale", 9e9, 9e9, { is_stale: true }), t("Anomaly", 9e9, 9e9, { is_anomaly: true }),
  ], "2026-12-03T00:00:00Z");
  assert.equal(d.venues, 2);
  assert.equal(d.costDown2PctUsd, 400);
  assert.equal(d.costUp2PctUsd, 370);
  assert.equal(d.volumeWithoutDepthUsd, 2000);
  assert.equal(d.top[0].market, "B");
});

test("coin config: unique symbols and ids, SOL uses the coin id, not wrapped SOL", () => {
  assert.equal(new Set(COINS.map((c) => c.symbol)).size, COINS.length);
  assert.equal(new Set(COINS.map((c) => c.coinId)).size, COINS.length);
  assert.equal(coinBySymbol("sol")?.coinId, "solana");
  for (const c of COINS) if (c.pythFeedId) assert.match(c.pythFeedId, /^[0-9a-f]{64}$/);
});

test("jumpStats counts moves at or beyond the threshold", () => {
  const j = jumpStats([100, 110, 99, 99, 120], 0.1);
  assert.equal(j.periods, 4);
  assert.equal(j.up, 2); // +10%, +21.2%
  assert.equal(j.down, 1); // −10%
  assert.ok(Math.abs(j.worst - -0.1) < 1e-12);
  assert.ok(Math.abs(j.best - (120 / 99 - 1)) < 1e-12);
  assert.throws(() => jumpStats([1, 2], 0));
});
