// pnpm fetch:cg [--coins SOL,JUP] [--days 365]
// Pulls coin-level CoinGecko data for the pricing engine and screener and writes compact,
// timestamped files under data/cache/coins/<symbol>/ so judges can run keyless. Raw API responses
// go to data/cache/raw/ (gitignored). Needs COINGECKO_API_KEY (Pro API) in .env.
import fs from "node:fs";
import path from "node:path";
import {
  ATTRIBUTION, COINS, CoinGeckoClient, fetchHourlyOhlc, fetchHourlyPrices, fetchOnchainLiquidity,
  fetchSimplePrices, fetchTickerDepth, fetchTokenInfo,
} from "@reverie/core";
import { ROOT } from "./lib.js";

const arg = (name: string, def?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};

const DIR = path.join(ROOT, "data/cache/coins");
const H = 3600;
const DAY = 86_400;

function write(sub: string, file: string, body: object) {
  const dir = path.join(DIR, sub);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ attribution: ATTRIBUTION, ...body }) + "\n");
}

async function main() {
  const cg = new CoinGeckoClient({ cacheDir: path.join(ROOT, "data/cache/raw"), log: (m) => console.log(m) });
  if (!cg.hasKey) {
    console.log("No COINGECKO_API_KEY: coin-level endpoints need the Pro API. The committed cache in data/cache/coins/ is used instead.");
    return;
  }
  const want = arg("coins")?.toLowerCase().split(",");
  const days = Number(arg("days", "365"));
  const to = Math.floor(Date.now() / 1000 / H) * H;
  const coins = COINS.filter((c) => !want || want.includes(c.symbol.toLowerCase()));

  const spot = await fetchSimplePrices(cg, coins.map((c) => c.coinId));
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, "spot.json"), JSON.stringify({ attribution: ATTRIBUTION, ...spot }, null, 1) + "\n");

  for (const c of coins) {
    const sub = c.symbol.toLowerCase();
    console.log(`\n== ${c.symbol} (${c.coinId})`);
    const prices = await fetchHourlyPrices(cg, c.coinId, to - days * DAY, to);
    console.log(`  prices: ${prices.t.length} hours, ${prices.filled} filled`);
    write(sub, "prices-hourly.json", { coin: c, priceUnit: "USD", source: "/coins/{id}/market_chart/range interval=hourly", ...prices });

    const ohlc = await fetchHourlyOhlc(cg, c.coinId, to - 30 * DAY, to);
    console.log(`  ohlc:   ${ohlc.t.length} bars`);
    write(sub, "ohlc-hourly.json", { coin: c, priceUnit: "USD", source: "/coins/{id}/ohlc/range interval=hourly", ...ohlc });

    const depth = await fetchTickerDepth(cg, c.coinId);
    console.log(`  depth:  ${depth.venues} venues, -2% $${Math.round(depth.costDown2PctUsd)}, +2% $${Math.round(depth.costUp2PctUsd)}`);
    write(sub, "depth.json", { coin: c, source: "/coins/{id}/tickers?depth=true", ...depth });

    const liq = await fetchOnchainLiquidity(cg, c.mint);
    console.log(`  onchain: ${liq.pools} pools, reserve $${Math.round(liq.reserveUsd)}, vol24h $${Math.round(liq.volumeUsd24h)}`);
    write(sub, "onchain-liquidity.json", { coin: c, source: "/onchain/networks/solana/tokens/{mint}/pools", ...liq });

    const info = await fetchTokenInfo(cg, c.mint);
    write(sub, "token-info.json", { coin: c, source: "/onchain/networks/solana/tokens/{mint}/info", fetchedAt: info.fetchedAt, data: info.data });
  }
  console.log(`\nDone. ${cg.calls} API calls this run.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
