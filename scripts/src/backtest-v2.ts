// pnpm backtest:v2 [--pools bonk-usdc,...]
// v2 (disclosed second iteration, pre-registered in commit 86c0116): 4-week seasons, zone fixed at
// launch, 24 h look-ahead, assignment at roll. One cohort launched every week. Cohorts OVERLAP; the
// honest sample size is the number of non-overlapping seasons, reported as independentSeasons.
// Writes data/backtest/v2/<slug>.json. Keyless: reads data/cache.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  ATTRIBUTION, POOLS, PREREGISTERED_V2, SENSITIVITY_V2, SUCCESS_CRITERION_V2, aggregateSeasons, cohortStarts, dropDust,
  readCompactSeries, runSeason, toCandles, type Candle, type PathPoint, type PoolConfig, type SeasonParams, type SeasonResult,
} from "@reverie/core";
import { ROOT } from "./lib.js";

const PREREG_V2_COMMIT = "86c0116";
const H = 3600;
const want = (() => { const i = process.argv.indexOf("--pools"); return i > 0 ? process.argv[i + 1].split(",") : undefined; })();
const toPath = (c: Candle[]): PathPoint[] => c.map((k) => ({ t: k.t, price: k.c, volumeUsd: k.v }));

function load(p: PoolConfig) {
  const dir = path.join(ROOT, "data/cache", p.slug);
  const hourS = readCompactSeries(path.join(dir, "ohlcv-hour.json"));
  const minS = readCompactSeries(path.join(dir, "ohlcv-minute.json.gz"));
  return { hourS, minS, hour: dropDust(toCandles(hourS), PREREGISTERED_V2.dustUsd.hour), minute: dropDust(toCandles(minS), PREREGISTERED_V2.dustUsd.minute) };
}

function run(p: PoolConfig, d: ReturnType<typeof load>, prm: SeasonParams, which: "central" | "conservative") {
  const fee = { binStep: p.binStep, baseFeeBps: p.baseFeeBps, protocolShareBps: p.protocolShareBps };
  const all = toPath(which === "central" ? d.minute.kept : d.hour.kept);
  const first = Math.max(d.hour.kept[0].t + prm.policy.volWindowHours * H, d.minute.kept[0].t);
  const last = Math.min(d.hour.kept.at(-1)!.t, d.minute.kept.at(-1)!.t);
  const seasons: SeasonResult[] = [];
  for (const t0 of cohortStarts(first, last, prm)) {
    const t1 = t0 + prm.seasonRolls * prm.rollHours * H;
    const pts = all.filter((x) => x.t >= t0 && x.t < t1);
    if (pts.length < 2) continue;
    seasons.push(runSeason({ path: pts, hourly: d.hour.kept, t0, fee }, prm));
  }
  return { seasons, agg: aggregateSeasons(seasons, prm) };
}

const m = (x: number) => (x >= 0 ? "+" : "−") + "$" + Math.abs(x).toFixed(2);

async function main() {
  const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
  const dirty = execFileSync("git", ["status", "--porcelain", "packages/core/src"], { cwd: ROOT }).toString().trim();
  const outDir = path.join(ROOT, "data/backtest/v2");
  fs.mkdirSync(outDir, { recursive: true });
  const verdicts: { pool: string; medianDiff: number }[] = [];
  for (const p of POOLS.filter((x) => (want ? want.includes(x.slug) : x.slug !== "tslax-usdc"))) {
    const d = load(p);
    const central = run(p, d, PREREGISTERED_V2, "central");
    const conservative = run(p, d, PREREGISTERED_V2, "conservative");
    const sensitivity = [];
    for (const z of SENSITIVITY_V2.zones) for (const a of SENSITIVITY_V2.assignment) {
      const prm: SeasonParams = { ...PREREGISTERED_V2, zoneTopBelow: z.top, zoneBottomBelow: z.bottom, assignment: a };
      sensitivity.push({ zone: z, assignment: a, onFillNotOnChain: a === "onFill", preregistered: a === "atRoll" && z.top === 0.1, ...run(p, d, prm, "central").agg });
    }
    verdicts.push({ pool: p.name, medianDiff: central.agg.vsSetAndForget.medianDiff });
    fs.writeFileSync(path.join(outDir, `${p.slug}.json`), JSON.stringify({
      attribution: ATTRIBUTION,
      label: "v2 (disclosed second iteration). Backtest on real mainnet price history (CoinGecko). Simulated fills; base fee only.",
      generatedAt: new Date().toISOString(),
      code: { head, coreDirty: dirty.length > 0, preregisteredV2Commit: PREREG_V2_COMMIT, v1ParamsCommit: "c90804d", v1ResultsCommit: "170f2bc" },
      pool: p,
      data: { hourFetched: [d.hourS.fetchedFrom, d.hourS.fetchedTo], minuteFetched: [d.minS.fetchedFrom, d.minS.fetchedTo], dust: { hourDropped: d.hour.dropped, minuteDropped: d.minute.dropped } },
      params: PREREGISTERED_V2, successCriterion: SUCCESS_CRITERION_V2,
      central, conservative, sensitivity,
    }) + "\n");

    const c = central.agg, k = conservative.agg;
    console.log(`\n== ${p.name}  ${c.cohorts} weekly cohorts of 4-week seasons (overlapping; ${c.independentSeasons} independent). Zone touched in ${c.touched}. Main tranche parked ${(c.meanShareParked * 100).toFixed(0)}% of the time.`);
    console.log("strategy        median P&L (central)  mean P&L   wins vs Lend   median P&L (conservative)");
    for (const s of ["reverie", "setAndForget", "limitOrder", "lendOnly"] as const)
      console.log(`${s.padEnd(15)} ${m(c.byStrategy[s].medianPnl).padStart(12)}        ${m(c.byStrategy[s].meanPnl).padStart(9)}   ${String(c.byStrategy[s].winsVsLend).padStart(3)}/${c.cohorts}        ${m(k.byStrategy[s].medianPnl).padStart(10)}`);
    const v = c.vsSetAndForget;
    console.log(`Reverie − set-and-forget per cohort: median ${m(v.medianDiff)}, mean ${m(v.meanDiff)} = Lend carry ${m(v.meanLendCarry)} + fees ${m(v.meanFeesDiff)} + costs ${m(v.meanCostsDiff)} + inventory ${m(v.meanInventoryDiff)}; positive in ${v.positive}/${c.cohorts}`);
  }
  const pass = verdicts.filter((x) => x.medianDiff > SUCCESS_CRITERION_V2.threshold).length;
  console.log(`\nPre-registered success criterion (median Reverie − set-and-forget > 0 in ≥ ${SUCCESS_CRITERION_V2.minPools} of ${SUCCESS_CRITERION_V2.ofPools} pools): ${pass}/${verdicts.length} -> ${pass >= SUCCESS_CRITERION_V2.minPools ? "MET" : "NOT MET"}`);
  console.log(`${ATTRIBUTION}. v2 params: commit ${PREREG_V2_COMMIT}. Code at ${head}${dirty ? " (core has uncommitted changes)" : ""}.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
