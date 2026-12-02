// pnpm --filter @reverie/scripts fetch:pools [--pools bonk-usdc,jup-usdc] [--hour-days 183] [--minute-days 210] [--offline]
// DLMM history (kept from the v1 product). The options product uses fetch-coins.ts (pnpm fetch:cg).
// Pulls CoinGecko on-chain data for the pool universe and writes compact, timestamped files under
// data/cache/<slug>/ for keyless judging. Raw API pages go to data/cache/raw/ (gitignored).
// Uses COINGECKO_API_KEY from .env if set (Pro API); otherwise the public GeckoTerminal API.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { CoinGeckoClient, ATTRIBUTION, fetchOhlcvHistory, fetchPool, fetchRecentTrades, fetchTokenInfo, POOLS, type OhlcvSeries } from "@reverie/core";
import { ROOT } from "./lib.js";

const arg = (name: string, def?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const CACHE = path.join(ROOT, "data/cache");
const DAY = 86_400;

function write(slug: string, file: string, body: unknown) {
  const dir = path.join(CACHE, slug);
  fs.mkdirSync(dir, { recursive: true });
  const json = JSON.stringify({ attribution: ATTRIBUTION, ...(body as object) });
  if (file.endsWith(".gz")) fs.writeFileSync(path.join(dir, file), zlib.gzipSync(json, { level: 9 }));
  else fs.writeFileSync(path.join(dir, file), json + "\n");
}

/** Candles as compact column arrays: smaller on disk than an array of objects. */
function compact(s: OhlcvSeries) {
  const c = s.candles;
  return {
    pool: s.pool, timeframe: s.timeframe, aggregate: s.aggregate, currency: s.currency,
    priceUnit: "quote token per base token", volumeUnit: "USD",
    fetchedFrom: s.fetchedFrom, fetchedTo: s.fetchedTo, pages: s.pages, count: c.length,
    t: c.map((x) => x.t), o: c.map((x) => x.o), h: c.map((x) => x.h), l: c.map((x) => x.l), c: c.map((x) => x.c), v: c.map((x) => x.v),
  };
}

async function main() {
  const offline = flag("offline");
  const cg = new CoinGeckoClient({ cacheDir: path.join(CACHE, "raw"), offline, log: (m) => console.log(m) });
  console.log(`CoinGecko mode: ${offline ? "offline (cache only)" : cg.hasKey ? "Pro API (key from env)" : "public GeckoTerminal (no key)"}`);
  const want = arg("pools")?.split(",");
  const hourDays = Number(arg("hour-days", "183"));
  const minuteDays = Number(arg("minute-days", "210"));
  const now = Math.floor(Date.now() / 1000);
  const summary: Record<string, unknown>[] = [];

  for (const p of POOLS.filter((x) => !want || want.includes(x.slug))) {
    console.log(`\n== ${p.name} ${p.address}`);
    const info = await fetchPool(cg, p.address);
    console.log(`  ${info.name} dex=${info.dex} created=${info.createdAt} tvl=$${Math.round(info.reserveUsd)} vol24h=$${Math.round(info.volumeUsd24h)}`);
    write(p.slug, "pool.json", { config: p, info });

    const token = await fetchTokenInfo(cg, info.baseToken);
    write(p.slug, "token-info.json", { token: info.baseToken, fetchedAt: token.fetchedAt, data: token.data });

    const created = Math.floor(Date.parse(info.createdAt) / 1000);
    const hour = await fetchOhlcvHistory(cg, p.address, "hour", { from: Math.max(created, now - hourDays * DAY) });
    console.log(`  hour:   ${hour.candles.length} candles, ${hour.pages} pages`);
    write(p.slug, "ohlcv-hour.json", compact(hour));

    const minute = await fetchOhlcvHistory(cg, p.address, "minute", {
      from: Math.max(created, now - minuteDays * DAY),
      onPage: (n, oldest) => n % 25 === 0 && console.log(`  minute: page ${n}, back to ${new Date(oldest * 1000).toISOString().slice(0, 10)}`),
    });
    console.log(`  minute: ${minute.candles.length} candles, ${minute.pages} pages`);
    write(p.slug, "ohlcv-minute.json.gz", compact(minute));

    const trades = await fetchRecentTrades(cg, p.address, info.baseToken);
    console.log(`  trades: ${trades.trades.length} recent`);
    write(p.slug, "trades-recent.json", { pool: p.address, fetchedAt: trades.fetchedAt, trades: trades.trades });

    const span = (s: OhlcvSeries) => s.candles.length ? [new Date(s.candles[0].t * 1000).toISOString(), new Date(s.candles.at(-1)!.t * 1000).toISOString()] : [];
    summary.push({ slug: p.slug, pool: p.address, hourCandles: hour.candles.length, hourSpan: span(hour), minuteCandles: minute.candles.length, minuteSpan: span(minute), recentTrades: trades.trades.length, tvlUsd: info.reserveUsd, vol24hUsd: info.volumeUsd24h, fetchedAt: info.fetchedAt });
  }
  const indexPath = path.join(CACHE, "index.json");
  const prev = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, "utf8")).pools ?? [] : [];
  const merged = [...prev.filter((x: { slug: string }) => !summary.some((s) => s.slug === x.slug)), ...summary];
  fs.writeFileSync(indexPath, JSON.stringify({ attribution: ATTRIBUTION, updatedAt: new Date().toISOString(), pools: merged }, null, 2) + "\n");
  console.log(`\nDone. ${cg.calls} API calls this run.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
