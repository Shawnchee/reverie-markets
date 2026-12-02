import { test } from "node:test";
import assert from "node:assert/strict";
import { hourlyCloses, realisedVol, zScore, decide, DEFAULT_POLICY } from "./policy.ts";

const H = 3600;
const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);

test("hourly grid forward-fills hours with no candle", () => {
  const k = (t: number, c: number) => ({ t, o: c, h: c, l: c, c, v: 1 });
  const g = hourlyCloses([k(0, 1), k(3 * H, 2)], 0, 4 * H);
  assert.deepEqual(g.t, [0, H, 2 * H, 3 * H, 4 * H]);
  assert.deepEqual(g.c, [1, 1, 1, 2, 2]);
  // seeds from the last close before `from`
  assert.deepEqual(hourlyCloses([k(0, 5)], 2 * H, 3 * H).c, [5, 5]);
});

test("realised vol: alternating ±10% path", () => {
  // closes 100, 110, 100, 110: log returns +a, -a, +a with a = ln 1.1 = 0.0953102
  // mean = a/3, deviations (2a/3, -4a/3, 2a/3), sum sq = 24a²/9, /(n-1=2) = 4a²/3, sd = 2a/√3 = 0.1100548
  close(realisedVol([100, 110, 100, 110]), (2 * Math.log(1.1)) / Math.sqrt(3));
  assert.equal(realisedVol([1, 1, 1]), 0);
  assert.ok(Number.isNaN(realisedVol([1, 2])));
});

test("z: 10% above zone, σ 1%/√h, 100 h -> ln(1.1)/0.1 = 0.953", () => {
  close(zScore(1.1, 1.0, 0.01, 100), Math.log(1.1) / 0.1);
  assert.equal(zScore(0.9, 1.0, 0.01, 100), -Infinity);
  assert.equal(zScore(1.1, 1.0, 0, 100), Infinity);
});

test("decide: deploy below 1.0, park above 1.5, hold in between (hysteresis)", () => {
  const base = { zoneHi: 1, sigma: 0.01, hoursToRoll: 100 }; // σ√H = 0.1
  const at = (z: number) => ({ ...base, price: Math.exp(z * 0.1) });
  assert.equal(decide("parked", at(0.9)).mode, "deployed");
  assert.equal(decide("deployed", at(1.6)).mode, "parked");
  assert.equal(decide("parked", at(1.2)).mode, "parked");
  assert.equal(decide("deployed", at(1.2)).mode, "deployed");
  assert.equal(decide("parked", at(1.6)).deployedFraction, DEFAULT_POLICY.restingFraction);
  assert.equal(decide("parked", { ...base, price: 0.95 }).mode, "deployed"); // inside the zone
  assert.throws(() => decide("parked", at(1), { ...DEFAULT_POLICY, zPark: 0.5 }));
});

test("v2 look-ahead H = 24 h (σ 0.01, zone top 90): P 100 park, 94.5 deploy, 96 hold", () => {
  const p = { ...DEFAULT_POLICY, lookaheadHours: 24 };
  const at = (price: number, prev: "parked" | "deployed", hoursToRoll = 160) => decide(prev, { price, zoneHi: 90, sigma: 0.01, hoursToRoll }, p);
  // ln(100/90) / (0.01·√24) = 0.1053605 / 0.0489898 = 2.1507
  close(at(100, "deployed").z, Math.log(100 / 90) / (0.01 * Math.sqrt(24)));
  assert.equal(at(100, "deployed").mode, "parked");
  assert.ok(Math.abs(at(94.5, "parked").z - 0.996) < 1e-3);
  assert.equal(at(94.5, "parked").mode, "deployed");
  assert.ok(Math.abs(at(96, "parked").z - 1.317) < 1e-3);
  assert.equal(at(96, "parked").mode, "parked");
  assert.equal(at(96, "deployed").mode, "deployed");
  // H no longer depends on time to roll
  assert.equal(at(100, "parked", 160).z, at(100, "parked", 5).z);
});
