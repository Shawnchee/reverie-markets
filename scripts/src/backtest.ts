// pnpm backtest [--pools bonk-usdc,...] [--no-grid]
// Runs the pre-registered backtest on cached CoinGecko data (keyless) and writes data/backtest/<slug>.json.
//   central estimate      = path of dust-filtered MINUTE closes (minute data is complete: empty minute = no trade)
//   conservative estimate = path of dust-filtered HOURLY closes (misses intra-hour bin passes)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  ATTRIBUTION, POOLS, PREREGISTERED, SENSITIVITY, aggregate, dropDust, readCompactSeries, rollStarts, runRoll, toCandles,
  type BacktestParams, type Candle, type PathPoint, type PoolConfig, type RollResult,
} from "@reverie/core";
import { ROOT } from "./lib.js";

const PREREG_COMMIT = "c90804d"; // commit that introduced packages/core/src/backtest/params.ts
const H = 3600;
const want = (() => { const i = process.argv.indexOf("--pools"); return i > 0 ? process.argv[i + 1].split(",") : undefined; })();
const grid = !process.argv.includes("--no-grid");

const toPath = (c: Candle[]): PathPoint[] => c.map((k) => ({ t: k.t, price: k.c, volumeUsd: k.v }));

function load(p: PoolConfig) {
  const dir = path.join(ROOT, "data/cache", p.slug);
  const hourS = readCompactSeries(path.join(dir, "ohlcv-hour.json"));
  const minS = readCompactSeries(path.join(dir, "ohlcv-minute.json.gz"));
  const hour = dropDust(toCandles(hourS), PREREGISTERED.dustUsd.hour);
  const minute = dropDust(toCandles(minS), PREREGISTERED.dustUsd.minute);
  return { hourS, minS, hour, minute };
}

function runAll(p: PoolConfig, d: ReturnType<typeof load>, params: BacktestParams, which: "central" | "conservative") {
  const fee = { binStep: p.binStep, baseFeeBps: p.baseFeeBps, protocolShareBps: p.protocolShareBps };
  const src = which === "central" ? d.minute.kept : d.hour.kept;
  const all = toPath(src);
  const first = Math.max(d.hour.kept[0].t + params.policy.volWindowHours * H, d.minute.kept[0].t);
  const last = Math.min(d.hour.kept.at(-1)!.t, d.minute.kept.at(-1)!.t);
  const rolls: RollResult[] = [];
  for (const t0 of rollStarts(first, last, params.rollHours)) {
    const t1 = t0 + params.rollHours * H;
    const pts = all.filter((x) => x.t >= t0 && x.t < t1);
    if (pts.length < 2) continue;
    rolls.push(runRoll({ path: pts, hourly: d.hour.kept, t0, fee }, params));
  }
  return { rolls, agg: aggregate(rolls) };
}

const money = (x: number) => (x >= 0 ? "+" : "−") + "$" + Math.abs(x).toFixed(0);

async function main() {
  const dirty = execFileSync("git", ["status", "--porcelain", "packages/core/src"], { cwd: ROOT }).toString().trim();
  const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
  fs.mkdirSync(path.join(ROOT, "data/backtest"), { recursive: true });
  for (const p of POOLS.filter((x) => (want ? want.includes(x.slug) : x.slug !== "tslax-usdc"))) {
    const d = load(p);
    const central = runAll(p, d, PREREGISTERED, "central");
    const conservative = runAll(p, d, PREREGISTERED, "conservative");
    const sensitivity: unknown[] = [];
    if (grid) {
      for (const zDeploy of SENSITIVITY.zDeploy) for (const z of SENSITIVITY.zones) for (const rent of SENSITIVITY.payBinArrayRent) {
        const prm: BacktestParams = {
          ...PREREGISTERED, zoneTopBelow: z.top, zoneBottomBelow: z.bottom,
          policy: { ...PREREGISTERED.policy, zDeploy, zPark: Math.max(zDeploy, PREREGISTERED.policy.zPark) },
          costs: { ...PREREGISTERED.costs, payBinArrayRent: rent },
        };
        const r = runAll(p, d, prm, "central");
        sensitivity.push({ zDeploy, zPark: prm.policy.zPark, zone: z, payBinArrayRent: rent, preregistered: zDeploy === 1 && z.top === 0.1 && z.bottom === 0.25 && !rent, ...r.agg });
      }
    }
    const out = {
      attribution: ATTRIBUTION,
      label: "Backtest on real mainnet price history (CoinGecko). Simulated fills; base fee only; see assumptions.",
      generatedAt: new Date().toISOString(),
      code: { head, coreDirty: dirty.length > 0, preregisteredParamsCommit: PREREG_COMMIT },
      pool: p,
      data: {
        hourFetched: [d.hourS.fetchedFrom, d.hourS.fetchedTo], minuteFetched: [d.minS.fetchedFrom, d.minS.fetchedTo],
        dust: { hourDropped: d.hour.dropped, hourKept: d.hour.kept.length, minuteDropped: d.minute.dropped, minuteKept: d.minute.kept.length, thresholdsUsd: PREREGISTERED.dustUsd },
      },
      params: PREREGISTERED,
      assumptions: [
        "Base fee only (variable fee ignored: it is never negative, so fees are understated).",
        "Lend APY held constant at the 2 Dec 2026 supply rate; rewards excluded.",
        "A bin pass counts only when price clears the bin edge by the fee rate; intra-candle round trips are missed.",
        "Our conversions per candle are capped at that candle's total USD volume.",
        "The historical path did not include our liquidity; a larger vault would slow price through our bins.",
        "Bin arrays assumed to exist (no rent); the sensitivity grid includes paying rent each roll.",
        "Each roll starts with fresh USDC and is marked at its last price; token held is valued, not sold.",
      ],
      central, conservative, sensitivity,
    };
    fs.writeFileSync(path.join(ROOT, "data/backtest", `${p.slug}.json`), JSON.stringify(out) + "\n");

    console.log(`\n== ${p.name}  (${central.agg.rolls} weekly rolls, zone touched in ${central.agg.touchedRolls}; dust dropped: ${d.minute.dropped} min / ${d.hour.dropped} h)`);
    console.log("strategy        central P&L  (wins vs Lend)  conservative P&L   fees(central)  worst roll   worst DD");
    for (const s of ["reverie", "setAndForget", "limitOrder", "lendOnly"] as const) {
      const c = central.agg.byStrategy[s], k = conservative.agg.byStrategy[s];
      console.log(`${s.padEnd(15)} ${money(c.totalPnl).padStart(11)}  (${String(c.winsVsLend).padStart(2)}/${central.agg.rolls})        ${money(k.totalPnl).padStart(11)}   ${("$" + c.feesUsd.toFixed(0)).padStart(12)}  ${money(c.worstRollPnl).padStart(10)}  ${c.worstDrawdownPct.toFixed(1).padStart(6)}%`);
    }
    console.log(`missed-fill rate (vs set-and-forget): ${central.agg.missedFillRatePct.toFixed(1)}%`);
  }
  console.log(`\n${ATTRIBUTION}. Pre-registered params: commit ${PREREG_COMMIT}. Code at ${head}${dirty ? " (core has uncommitted changes)" : ""}.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
