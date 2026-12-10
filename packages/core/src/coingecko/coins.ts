// Coin-level CoinGecko data for the pricing engine and screener (Pro API; keyless runs read the
// compact files that `pnpm fetch:cg` writes under data/cache/coins/).
//
// Endpoints (checked live with the Analyst key, 3 Dec 2026):
// - /coins/{id}/market_chart/range interval=hourly: hourly prices, up to 100 days per call.
// - /coins/{id}/ohlc/range interval=hourly: hourly OHLC, up to 31 days per call.
// - /simple/price: reference spot.
// - /coins/{id}/tickers?depth=true: CEX ±2% depth (cost to move the price up / down 2%).
// - /onchain/networks/solana/tokens/{mint}/pools: on-chain liquidity.
import type { CoinGeckoClient } from "./client.ts";

const H = 3600;
const DAY = 86_400;

export interface CoinConfig {
  symbol: string;
  /** CoinGecko coin id (SOL uses `solana`, not the wrapped-SOL token's id). */
  coinId: string;
  mint: string;
  /** Pyth feed id (hex, no 0x); undefined if Pyth has no feed. */
  pythFeedId?: string;
  /** Sponsored Pyth devnet price account, if one exists. */
  pythDevnetAccount?: string;
  note?: string;
}

// Pyth ids from Hermes /v2/price_feeds (Crypto.<SYM>/USD, looked up 3 Dec) and the devnet accounts checked on 2–3 Dec (PRD §7).
export const COINS: CoinConfig[] = [
  { symbol: "SOL", coinId: "solana", mint: "So11111111111111111111111111111111111111112", pythFeedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", pythDevnetAccount: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", note: "reference token" },
  { symbol: "JUP", coinId: "jupiter-exchange-solana", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", pythFeedId: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", pythDevnetAccount: "7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5", note: "first vault" },
  { symbol: "PUMP", coinId: "pump-fun", mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", pythFeedId: "7a01fca212788bba7c5bf8c9efd576a8a722f070d2c17596ff7bb609b8d5c3b9", pythDevnetAccount: "HMm3GPbdnqGwbkTnUUqCFsH8AMHDdEC3Lg8gcPD3HJSH", note: "stretch vault" },
  { symbol: "BONK", coinId: "bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", pythFeedId: "72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419", pythDevnetAccount: "DBE3N8uNjhKPRHfANdwGvCZghWXyLPdqdSbEW2XFwBiX" },
  { symbol: "MET", coinId: "meteora", mint: "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL", pythFeedId: "0292e0f405bcd4a496d34e48307f6787349ad2bcd8505c3d3a9f77d81a67a682", pythDevnetAccount: "ApN7pa6MH2WmuZFXwi5PxMb4bSwRLDthbVSuWaiSMWyR" },
  { symbol: "TSLAx", coinId: "tesla-xstock", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", pythFeedId: "47a156470288850a440df3a6ce85a55917b813a19bb5b31128a33a986566a362", note: "tokenized stock" },
];

export const coinBySymbol = (s: string) => COINS.find((c) => c.symbol.toLowerCase() === s.toLowerCase());

export interface HourlySeries {
  coinId: string;
  /** Unix seconds, on the hour, ascending, no gaps (gaps are forward-filled and counted). */
  t: number[];
  c: number[];
  filled: number;
  fetchedFrom: string;
  fetchedTo: string;
}

/**
 * Snap [ms, price] points to the hour (the last point in each hour wins) and forward-fill
 * missing hours. Returns the regular grid and how many hours were filled.
 */
export function toHourlyGrid(points: [number, number][]): { t: number[]; c: number[]; filled: number } {
  const byHour = new Map<number, number>();
  for (const [ms, p] of [...points].sort((a, b) => a[0] - b[0])) {
    if (p > 0) byHour.set(Math.floor(ms / 1000 / H) * H, p);
  }
  const hours = [...byHour.keys()].sort((a, b) => a - b);
  const t: number[] = [];
  const c: number[] = [];
  let filled = 0;
  if (hours.length === 0) return { t, c, filled };
  let last = byHour.get(hours[0])!;
  for (let x = hours[0]; x <= hours[hours.length - 1]; x += H) {
    const v = byHour.get(x);
    if (v === undefined) filled++;
    else last = v;
    t.push(x);
    c.push(last);
  }
  return { t, c, filled };
}

/** Chunked [from, to) windows aligned to `span`, so re-runs hit the same cached URLs. */
function windows(from: number, to: number, span: number): [number, number][] {
  const out: [number, number][] = [];
  for (let a = Math.floor(from / span) * span; a < to; a += span) out.push([a, a + span]);
  return out;
}

/** Hourly prices over [from, to] in 90-day calls. Closed windows are cached forever. */
export async function fetchHourlyPrices(cg: CoinGeckoClient, coinId: string, from: number, to: number): Promise<HourlySeries> {
  const now = Math.floor(Date.now() / 1000);
  const pts: [number, number][] = [];
  const times: string[] = [];
  for (const [a, b] of windows(from, to, 90 * DAY)) {
    const r = await cg.get<{ prices: [number, number][] }>(
      `/coins/${coinId}/market_chart/range`,
      { vs_currency: "usd", from: a, to: Math.min(b, now), interval: "hourly" },
      { ttlMs: b < now - H ? Infinity : 0 },
    );
    pts.push(...r.data.prices.filter(([ms]) => ms / 1000 >= from && ms / 1000 <= to));
    times.push(r.fetchedAt);
  }
  const g = toHourlyGrid(pts);
  times.sort();
  return { coinId, ...g, fetchedFrom: times[0], fetchedTo: times[times.length - 1] };
}

export interface HourlyOhlc {
  coinId: string;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  fetchedFrom: string;
  fetchedTo: string;
}

/** Hourly OHLC over [from, to] in 30-day calls (the API allows 31). */
export async function fetchHourlyOhlc(cg: CoinGeckoClient, coinId: string, from: number, to: number): Promise<HourlyOhlc> {
  const now = Math.floor(Date.now() / 1000);
  const byT = new Map<number, [number, number, number, number]>();
  const times: string[] = [];
  for (const [a, b] of windows(from, to, 30 * DAY)) {
    const r = await cg.get<[number, number, number, number, number][]>(
      `/coins/${coinId}/ohlc/range`,
      { vs_currency: "usd", from: a, to: Math.min(b, now), interval: "hourly" },
      { ttlMs: b < now - H ? Infinity : 0 },
    );
    for (const [ms, o, h, l, c] of r.data) {
      const t = Math.floor(ms / 1000);
      if (t >= from && t <= to) byT.set(t, [o, h, l, c]);
    }
    times.push(r.fetchedAt);
  }
  const t = [...byT.keys()].sort((a, b) => a - b);
  times.sort();
  return {
    coinId, t,
    o: t.map((x) => byT.get(x)![0]), h: t.map((x) => byT.get(x)![1]),
    l: t.map((x) => byT.get(x)![2]), c: t.map((x) => byT.get(x)![3]),
    fetchedFrom: times[0], fetchedTo: times[times.length - 1],
  };
}

export async function fetchSimplePrices(cg: CoinGeckoClient, coinIds: string[]) {
  const r = await cg.get<Record<string, { usd: number; last_updated_at: number }>>(
    "/simple/price", { ids: coinIds.join(","), vs_currencies: "usd", include_last_updated_at: "true" },
  );
  return { fetchedAt: r.fetchedAt, prices: r.data };
}

export interface DepthSummary {
  /** Tickers counted: not stale, not anomalous, both depth sides > 0. */
  venues: number;
  /** Sum over venues of the USD cost to move the price 2% down / up. */
  costDown2PctUsd: number;
  costUp2PctUsd: number;
  /** Reported 24h volume on tickers with zero or missing depth (shown, not trusted). */
  volumeWithoutDepthUsd: number;
  top: { market: string; pair: string; down: number; up: number }[];
  fetchedAt: string;
}

type Ticker = {
  base: string; target: string; market: { name: string };
  converted_volume?: { usd?: number };
  cost_to_move_up_usd?: number | null; cost_to_move_down_usd?: number | null;
  is_anomaly?: boolean; is_stale?: boolean;
};

/** CEX ±2% depth from /coins/{id}/tickers?depth=true (first page, 100 tickers by volume). */
export async function fetchTickerDepth(cg: CoinGeckoClient, coinId: string): Promise<DepthSummary> {
  const r = await cg.get<{ tickers: Ticker[] }>(`/coins/${coinId}/tickers`, { depth: "true", order: "volume_desc" });
  return summariseDepth(r.data.tickers, r.fetchedAt);
}

export function summariseDepth(tickers: Ticker[], fetchedAt: string): DepthSummary {
  let down = 0, up = 0, noDepthVol = 0, venues = 0;
  const top: DepthSummary["top"] = [];
  for (const t of tickers) {
    const d = t.cost_to_move_down_usd ?? 0;
    const u = t.cost_to_move_up_usd ?? 0;
    if (t.is_anomaly || t.is_stale) continue;
    if (!(d > 0 && u > 0)) {
      noDepthVol += t.converted_volume?.usd ?? 0;
      continue;
    }
    venues++;
    down += d;
    up += u;
    top.push({ market: t.market.name, pair: `${t.base}/${t.target}`, down: d, up: u });
  }
  top.sort((a, b) => b.down - a.down);
  return { venues, costDown2PctUsd: down, costUp2PctUsd: up, volumeWithoutDepthUsd: noDepthVol, top: top.slice(0, 5), fetchedAt };
}

export interface OnchainLiquidity {
  pools: number;
  reserveUsd: number;
  /** Reserves (both sides, USD) of distinct pools pairing the token with USDC, USDT or wSOL: the liquidity rule's input. */
  countedReserveUsd: number;
  countedPools: number;
  volumeUsd24h: number;
  top: { name: string; dex: string; reserveUsd: number; volumeUsd24h: number }[];
  fetchedAt: string;
}

type TokenRef = { data?: { id: string } };
export type PoolsResponse = {
  data: {
    attributes: { name: string; address?: string; reserve_in_usd: string; volume_usd: { h24: string } };
    relationships?: { dex?: TokenRef; base_token?: TokenRef; quote_token?: TokenRef };
  }[];
};

/** Quote tokens whose pools count toward the liquidity rule (Solana mainnet mints). */
export const POOL_QUOTE_MINTS: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  So11111111111111111111111111111111111111112: "SOL",
};

/** Sum of reserve_in_usd (both sides) over distinct pools that pair `mint` with USDC, USDT or wSOL. Pure. */
export function summarisePools(r: PoolsResponse, mint: string): { countedReserveUsd: number; countedPools: number } {
  const seen = new Set<string>();
  let countedReserveUsd = 0;
  for (const p of r.data ?? []) {
    const ids = [p.relationships?.base_token?.data?.id, p.relationships?.quote_token?.data?.id].map((id) => id?.replace(/^solana_/, ""));
    if (!ids.includes(mint)) continue;
    const other = ids[0] === mint ? ids[1] : ids[0];
    if (!other || !POOL_QUOTE_MINTS[other]) continue;
    const key = p.attributes.address ?? p.attributes.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const r = Number(p.attributes.reserve_in_usd);
    countedReserveUsd += Number.isFinite(r) && r > 0 ? r : 0;
  }
  return { countedReserveUsd, countedPools: seen.size };
}

/** Top on-chain pools for a Solana token (first page, up to 20 pools). `ttlMs` reuses a disk copy that young. */
export async function fetchOnchainLiquidity(cg: CoinGeckoClient, mint: string, ttlMs = 0): Promise<OnchainLiquidity> {
  const r = await cg.get<PoolsResponse>(`/onchain/networks/solana/tokens/${mint}/pools`, { page: 1 }, { ttlMs });
  const top = r.data.data.map((p) => ({
    name: p.attributes.name,
    dex: p.relationships?.dex?.data?.id ?? "?",
    reserveUsd: Number(p.attributes.reserve_in_usd) || 0,
    volumeUsd24h: Number(p.attributes.volume_usd.h24) || 0,
  }));
  return {
    pools: top.length,
    reserveUsd: top.reduce((s, p) => s + p.reserveUsd, 0),
    ...summarisePools(r.data, mint),
    volumeUsd24h: top.reduce((s, p) => s + p.volumeUsd24h, 0),
    top: top.slice(0, 5),
    fetchedAt: r.fetchedAt,
  };
}
