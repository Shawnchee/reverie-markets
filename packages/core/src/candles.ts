// Candle loading and cleaning for the backtester.
//
// Dust filter (pre-registered, 2 Dec 2026): a candle whose USD volume is below the threshold is
// dropped from the path entirely, close included. Tiny trades through empty bins print wicks (and
// closes) far from the real price; a volume rule is simple to state and to audit. The dropped count
// is reported per pool. Gaps are not interpolated: no candle means no trade.
import fs from "node:fs";
import zlib from "node:zlib";
import type { Candle } from "./coingecko/onchain.ts";

export const DUST_USD = { hour: 50, minute: 5 } as const;

export interface CleanResult {
  kept: Candle[];
  dropped: number;
  droppedVolumeUsd: number;
}

export function dropDust(candles: Candle[], minVolumeUsd: number): CleanResult {
  const kept: Candle[] = [];
  let dropped = 0;
  let droppedVolumeUsd = 0;
  for (const c of candles) {
    if (c.v >= minVolumeUsd && c.c > 0) kept.push(c);
    else {
      dropped++;
      droppedVolumeUsd += c.v;
    }
  }
  return { kept, dropped, droppedVolumeUsd };
}

/** Compact column file written by `pnpm fetch:cg` (ohlcv-*.json or .json.gz). */
export interface CompactSeries {
  attribution: string;
  pool: string;
  timeframe: string;
  fetchedFrom: string;
  fetchedTo: string;
  count: number;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
}

export function readCompactSeries(file: string): CompactSeries {
  const raw = fs.readFileSync(file);
  return JSON.parse((file.endsWith(".gz") ? zlib.gunzipSync(raw) : raw).toString("utf8"));
}

export function toCandles(s: CompactSeries): Candle[] {
  return s.t.map((t, i) => ({ t, o: s.o[i], h: s.h[i], l: s.l[i], c: s.c[i], v: s.v[i] }));
}
