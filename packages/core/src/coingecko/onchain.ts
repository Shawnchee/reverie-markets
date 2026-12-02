// Typed helpers over CoinGecko's on-chain (GeckoTerminal) endpoints for Solana pools.
import type { CoinGeckoClient, CgResult } from "./client.ts";

export const NETWORK = "solana";

export type Timeframe = "day" | "hour" | "minute";

/** One candle. `t` = unix seconds (candle open). Prices are in the QUOTE token (currency=token). */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Volume in USD as reported by CoinGecko. */
  v: number;
}

export interface OhlcvSeries {
  pool: string;
  timeframe: Timeframe;
  aggregate: number;
  /** Price unit: quote token per base token. */
  currency: "token";
  candles: Candle[]; // ascending by t, de-duplicated
  /** Earliest and latest fetch time among the pages used. */
  fetchedFrom: string;
  fetchedTo: string;
  pages: number;
}

const SECONDS: Record<Timeframe, number> = { day: 86_400, hour: 3_600, minute: 60 };

type OhlcvResponse = { data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } };

/**
 * Page backwards from `to` (unix s, default now) to `from` with `before_timestamp`, 1000 candles a call.
 * Pages whose window closed before the run started are cached forever; the newest page is refetched.
 * An empty page is a gap with no trades, not the pool's start, so paging continues down to `from`
 * (callers pass `from` >= the pool's creation time).
 */
export async function fetchOhlcvHistory(
  cg: CoinGeckoClient,
  pool: string,
  timeframe: Timeframe,
  opts: { from: number; to?: number; aggregate?: number; onPage?: (n: number, oldest: number) => void },
): Promise<OhlcvSeries> {
  const aggregate = opts.aggregate ?? 1;
  const step = SECONDS[timeframe] * aggregate;
  const limit = 1000;
  // Align the first cursor to a page boundary so re-runs hit the same cached URLs.
  const now = Math.floor(Date.now() / 1000);
  const to = opts.to ?? now;
  const span = step * limit;
  let cursor = Math.ceil(to / span) * span;
  const byT = new Map<number, Candle>();
  let pages = 0;
  let fetchedFrom = "";
  let fetchedTo = "";
  while (cursor > opts.from) {
    const closed = cursor < now - step; // window entirely in the past: immutable
    const r: CgResult<OhlcvResponse> = await cg.get<OhlcvResponse>(
      `/onchain/networks/${NETWORK}/pools/${pool}/ohlcv/${timeframe}`,
      { aggregate, limit, before_timestamp: cursor, currency: "token" },
      { ttlMs: closed ? Infinity : 0 },
    );
    pages++;
    if (!fetchedFrom || r.fetchedAt < fetchedFrom) fetchedFrom = r.fetchedAt;
    if (!fetchedTo || r.fetchedAt > fetchedTo) fetchedTo = r.fetchedAt;
    const list = r.data?.data?.attributes?.ohlcv_list ?? [];
    for (const [t, o, h, l, c, v] of list) if (t >= opts.from && t <= to) byT.set(t, { t, o, h, l, c, v });
    opts.onPage?.(pages, list.length ? list[list.length - 1][0] : cursor);
    const oldest = list.length ? Math.min(...list.map((x) => x[0])) : cursor;
    cursor = Math.min(cursor - span, oldest);
  }
  const candles = [...byT.values()].sort((a, b) => a.t - b.t);
  return { pool, timeframe, aggregate, currency: "token", candles, fetchedFrom, fetchedTo, pages };
}

export interface PoolInfo {
  address: string;
  name: string;
  dex: string;
  baseToken: string;
  quoteToken: string;
  createdAt: string;
  reserveUsd: number;
  volumeUsd24h: number;
  priceInQuote: number;
  fetchedAt: string;
}

type PoolResponse = {
  data: {
    attributes: {
      address: string;
      name: string;
      pool_created_at: string;
      reserve_in_usd: string;
      volume_usd: { h24: string };
      base_token_price_quote_token: string;
    };
    relationships: { dex: { data: { id: string } }; base_token: { data: { id: string } }; quote_token: { data: { id: string } } };
  };
};

export async function fetchPool(cg: CoinGeckoClient, pool: string, ttlMs = 0): Promise<PoolInfo> {
  const r = await cg.get<PoolResponse>(`/onchain/networks/${NETWORK}/pools/${pool}`, {}, { ttlMs });
  const d = r.data.data;
  const strip = (id: string) => id.replace(/^solana_/, "");
  return {
    address: d.attributes.address,
    name: d.attributes.name,
    dex: d.relationships.dex.data.id,
    baseToken: strip(d.relationships.base_token.data.id),
    quoteToken: strip(d.relationships.quote_token.data.id),
    createdAt: d.attributes.pool_created_at,
    reserveUsd: Number(d.attributes.reserve_in_usd),
    volumeUsd24h: Number(d.attributes.volume_usd.h24),
    priceInQuote: Number(d.attributes.base_token_price_quote_token),
    fetchedAt: r.fetchedAt,
  };
}

export interface Trade {
  t: number;
  kind: "buy" | "sell";
  /** Quote per base, from the swapped amounts (exact; CoinGecko's "currency token" is SOL, not the quote). */
  priceInQuote: number;
  baseAmount: number;
  quoteAmount: number;
  volumeUsd: number;
  anomalous: boolean;
  tx: string;
}

type TradesResponse = {
  data: { attributes: { block_timestamp: string; kind: "buy" | "sell"; volume_in_usd: string; tx_hash: string; from_token_address: string; from_token_amount: string; to_token_amount: string; is_anomalous?: boolean } }[];
};

/** Latest trades (CoinGecko returns up to 300 from the last 24 h). */
export async function fetchRecentTrades(cg: CoinGeckoClient, pool: string, baseToken: string): Promise<{ trades: Trade[]; fetchedAt: string }> {
  const r = await cg.get<TradesResponse>(`/onchain/networks/${NETWORK}/pools/${pool}/trades`, {});
  const trades = r.data.data.map(({ attributes: a }) => {
    const baseIsFrom = a.from_token_address === baseToken;
    const baseAmount = Number(baseIsFrom ? a.from_token_amount : a.to_token_amount);
    const quoteAmount = Number(baseIsFrom ? a.to_token_amount : a.from_token_amount);
    return {
      t: Math.floor(Date.parse(a.block_timestamp) / 1000),
      kind: a.kind,
      priceInQuote: baseAmount > 0 ? quoteAmount / baseAmount : NaN,
      baseAmount,
      quoteAmount,
      volumeUsd: Number(a.volume_in_usd),
      anomalous: !!a.is_anomalous,
      tx: a.tx_hash,
    };
  });
  return { trades: trades.sort((x, y) => x.t - y.t), fetchedAt: r.fetchedAt };
}

/** Token info: GT score, mint / freeze authority, holder stats (rug-risk flags). */
export async function fetchTokenInfo(cg: CoinGeckoClient, token: string, ttlMs = 0) {
  return cg.get<unknown>(`/onchain/networks/${NETWORK}/tokens/${token}/info`, {}, { ttlMs });
}
