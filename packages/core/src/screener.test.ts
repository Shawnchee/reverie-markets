import { test } from "node:test";
import assert from "node:assert/strict";
import { screen, sessionVarianceRatio, calibrate, SCREEN_POLICY, type ScreenInput } from "./screener.ts";
import type { CoinConfig, DepthSummary } from "./coingecko/coins.ts";

const H = 3600;
const START = Date.UTC(2026, 0, 5) / 1000; // a Monday, 00:00 UTC

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hourly GBM path with annual vol `sigma`; `sessionBoost` multiplies the vol inside US equity hours. */
function path(hours: number, sigma: number, seed = 1, sessionBoost = 1) {
  const r = rng(seed);
  const t: number[] = [];
  const c: number[] = [];
  let p = 1;
  for (let i = 0; i < hours; i++) {
    const ts = START + i * H;
    const d = new Date(ts * 1000);
    const inSession = d.getUTCDay() >= 1 && d.getUTCDay() <= 5 && d.getUTCHours() >= 14 && d.getUTCHours() <= 21;
    const s = (sigma / Math.sqrt(8760)) * (inSession ? sessionBoost : 1);
    const z = Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());
    if (i > 0) p *= Math.exp(-0.5 * s * s + s * z);
    t.push(ts);
    c.push(p);
  }
  return { t, c };
}

const coin: CoinConfig = { symbol: "TST", coinId: "test", mint: "x", pythFeedId: "a".repeat(64) };
const depth = (down: number, up = down): DepthSummary => ({ venues: 3, costDown2PctUsd: down, costUp2PctUsd: up, volumeWithoutDepthUsd: 0, top: [], fetchedAt: "2026-12-03T00:00:00Z" });
const clean = { mint_authority: "no", freeze_authority: "no", is_honeypot: "unknown" };

function input(over: Partial<ScreenInput> = {}): ScreenInput {
  const p = path(200 * 24, 0.9);
  return { coin, t: p.t, c: p.c, filled: 0, depth: depth(2_000_000), info: clean, ...over };
}

test("a clean 24/7 token with enough depth passes; size = 5% of the relevant depth side", () => {
  const r = screen(input({ depth: depth(2_000_000, 1_000_000) }));
  assert.equal(r.verdict, "pass", r.failReasons.join("; "));
  assert.equal(r.maxNotionalPutUsd, 100_000);
  assert.equal(r.maxNotionalCallUsd, 50_000);
  // honeypot "unknown" is a warning, never shown as a pass
  assert.equal(r.checks.find((c) => c.id === "honeypot")?.status, "unknown");
  assert.ok(r.warnings.some((w) => w.startsWith("Honeypot")));
});

test("every failing reason is listed, not just the first", () => {
  const r = screen(input({ info: { mint_authority: "yes", freeze_authority: "yes" }, coin: { ...coin, pythFeedId: undefined }, depth: depth(100_000) }));
  assert.equal(r.verdict, "fail");
  const ids = r.checks.filter((c) => c.status === "fail").map((c) => c.id).sort();
  assert.deepEqual(ids, ["freezeAuthority", "mintAuthority", "pythFeed", "size"]);
  assert.equal(r.failReasons.length, 4);
  assert.equal(r.maxNotionalPutUsd, 0);
});

test("unknown authority blocks: we do not pass what we cannot check", () => {
  const r = screen(input({ info: { freeze_authority: "no" } }));
  assert.equal(r.verdict, "fail");
  assert.ok(r.failReasons[0].startsWith("Mint authority: unknown"));
});

test("short or gappy history fails", () => {
  const p = path(60 * 24, 0.9);
  const r = screen(input({ t: p.t, c: p.c, filled: 0 }));
  assert.ok(r.checks.find((c) => c.id === "history")?.status === "fail");
  const g = screen(input({ filled: Math.ceil(200 * 24 * 0.06) }));
  assert.ok(g.checks.find((c) => c.id === "coverage")?.status === "fail");
});

test("session variance ratio: ~1 for a 24/7 path, high when vol is concentrated in US equity hours", () => {
  const flat = path(200 * 24, 0.9, 7);
  const stock = path(200 * 24, 0.3, 7, 4); // 4× vol = 16× variance in session
  const rf = sessionVarianceRatio(flat.t, flat.c);
  const rs = sessionVarianceRatio(stock.t, stock.c);
  assert.ok(rf > 0.8 && rf < 1.25, `flat ${rf}`);
  assert.ok(rs > 10, `stock ${rs}`);
  const r = screen(input({ t: stock.t, c: stock.c }));
  assert.equal(r.checks.find((c) => c.id === "session")?.status, "fail");
  assert.ok(rs > SCREEN_POLICY.maxSessionVarianceRatio);
});

test("calibration: on a constant-vol path the model and the outcomes roughly agree", () => {
  // 2 years of 90% vol GBM. Model chance of a 10% weekly fall ≈ 24%; realised should be close.
  const p = path(730 * 24, 0.9, 11);
  const cal = calibrate(p.c);
  assert.ok(cal.windows > 600);
  assert.ok(Math.abs(cal.modelFall - cal.realisedFall) < 0.05, JSON.stringify(cal));
  assert.ok(Math.abs(cal.modelRise - cal.realisedRise) < 0.05, JSON.stringify(cal));
  assert.throws(() => calibrate(p.c.slice(0, 800)));
});

test("calibration warns when realised moves beat the model", () => {
  // 30% vol with a steady 12% weekly downtrend: the zero-drift model barely expects 10% falls.
  const p = path(400 * 24, 0.3, 3);
  for (let i = 0; i < p.c.length; i++) p.c[i] *= Math.exp((Math.log(0.88) / 168) * i);
  const r = screen(input({ t: p.t, c: p.c }));
  const fall = r.checks.find((c) => c.id === "calibration_fall");
  assert.equal(fall?.status, "warn", fall?.measured);
});
