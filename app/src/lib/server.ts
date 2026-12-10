// Server-only helpers for the API routes. The CoinGecko key and the RPC URL (which embeds a key) are
// read here and never sent to the browser. Do not import this file from a client component.
import fs from "node:fs";
import path from "node:path";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  ATTRIBUTION, CoinGeckoClient, VAULT_PRESETS, coinByMint, eligibilityOf, hourlyHistory, lotExpFor, pricingSigma,
  quoteSeries, seriesStrikes, collateralPerContract, fetchHourlyOhlc, fetchOnchainLiquidity, poolCapQty, poolMaxNotionalUsd, vsLimit, VS_LIMIT_DEFAULTS,
  type CoinInfo, type Eligibility, type ProductKind, type VsLimitSummary,
} from "@reverie/core";
import { Reverie, type SeriesInfo, type VaultInfo } from "@reverie/sdk";

export const ROOT = path.resolve(process.cwd(), "..");
export { ATTRIBUTION };

// Secrets live in the repo-root .env (Next only reads app/.env). Load the missing ones, server-side.
(function loadRootEnv() {
  const f = path.join(ROOT, ".env");
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !m[1].startsWith("NEXT_PUBLIC_") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
})();

// ---------------------------------------------------------------- keyless fallback
// With no COINGECKO_API_KEY (a fresh clone), the token check and the comparison serve committed
// snapshots of earlier live responses from data/snapshots/, labelled with their date in the UI.
// `pnpm snapshot` (with a key, app running) refreshes them.
export const hasCoinGeckoKey = () => !!process.env.COINGECKO_API_KEY;
const SNAP_DIR = path.join(ROOT, "data/snapshots");
export class NoKeyError extends Error {}

function snapshot<T>(name: string): T {
  const f = path.join(SNAP_DIR, `${name}.json`);
  if (!/^[a-zA-Z0-9-]+$/.test(name) || !fs.existsSync(f)) {
    throw new NoKeyError(`This server has no CoinGecko API key, and there is no cached snapshot for this request. Cached: ${snapshotList().join(", ") || "none"}. Add COINGECKO_API_KEY to .env to check any token.`);
  }
  return { ...JSON.parse(fs.readFileSync(f, "utf8")), cached: true } as T;
}

export function snapshotList(): string[] {
  if (!fs.existsSync(SNAP_DIR)) return [];
  return fs.readdirSync(SNAP_DIR).filter((f) => f.startsWith("token-")).map((f) => JSON.parse(fs.readFileSync(path.join(SNAP_DIR, f), "utf8")).coin?.symbol ?? f);
}

let cgClient: CoinGeckoClient | undefined;
function cg() {
  cgClient ??= new CoinGeckoClient({ cacheDir: path.join(ROOT, "data/cache/raw") });
  if (!cgClient.hasKey) throw new Error("server has no CoinGecko API key configured");
  return cgClient;
}

let rvClient: Reverie | undefined;
export function rv() {
  // Reads are light, so the public devnet RPC is the default (a fresh clone needs no RPC key). APP_RPC_URL overrides.
  const url = process.env.APP_RPC_URL || "https://api.devnet.solana.com";
  if (/mainnet/i.test(url)) throw new Error("devnet only");
  rvClient ??= new Reverie(new Connection(url, "confirmed"));
  return rvClient;
}

export function parseMint(s: string | null): PublicKey | null {
  if (!s || s.length > 44) return null;
  try { return new PublicKey(s); } catch { return null; }
}

// ---------------------------------------------------------------- token check (create flow)

export interface ProductPreview {
  kind: ProductKind;
  /** USD per token. */
  k1: number;
  k2: number;
  /** USD per contract (10^lotExp tokens), 1-hour tenor at the current CoinGecko vol. */
  premium: number;
  collateral: number;
  premiumPctOfCollateral: number;
  probPayout: number;
}

export interface TokenCheck {
  mint: string;
  coin: CoinInfo;
  eligibility: Eligibility;
  lotExp: number;
  sigma: { rv7: number; rv30: number; sigma: number; source: string } | null;
  previews: ProductPreview[];
  /** Solana DEX pool liquidity (CoinGecko on-chain API) behind the liquidity rule and the series size cap. */
  pool: { countedReserveUsd: number; countedPools: number; maxNotionalUsd: number; maxContracts: number; fetchedAt: string } | null;
  asOf: string;
  attribution: string;
  /** True when served from a committed snapshot because the server has no CoinGecko key. */
  cached?: boolean;
}

const checkCache = new Map<string, { at: number; v: TokenCheck }>();

/** Mint -> CoinGecko coin, eligibility and a 1-hour quote preview per product (demo preset). Cached 10 min. */
export async function checkToken(mint: PublicKey): Promise<TokenCheck> {
  const key = mint.toBase58();
  if (!hasCoinGeckoKey()) return snapshot<TokenCheck>(`token-${key}`);
  const hit = checkCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v;
  const coin = await coinByMint(cg(), key);
  const [hist, liq] = await Promise.all([
    hourlyHistory(cg(), coin.coinId),
    fetchOnchainLiquidity(cg(), key).catch(() => fetchOnchainLiquidity(cg(), key, 86_400_000)).catch(() => null), // fails closed: null refuses
  ]);
  const eligibility = eligibilityOf(coin, hist.days, liq ? liq.countedReserveUsd : null);
  const lotExp = lotExpFor(coin.spotUsd);
  const lot = 10 ** lotExp;
  const pool = liq && {
    countedReserveUsd: liq.countedReserveUsd, countedPools: liq.countedPools, maxNotionalUsd: poolMaxNotionalUsd(liq.countedReserveUsd),
    maxContracts: poolCapQty(liq.countedReserveUsd, coin.spotUsd * lot), fetchedAt: liq.fetchedAt,
  };
  let sigma: TokenCheck["sigma"] = null;
  const previews: ProductPreview[] = [];
  if (hist.c.length >= 721) {
    sigma = pricingSigma(hist.c);
    const p = VAULT_PRESETS.demo;
    const spotMicro = Math.floor(coin.spotUsd * lot * 1e6);
    for (const kind of ["put", "putSpread", "callSpread"] as ProductKind[]) {
      const { k1, k2 } = seriesStrikes(kind, spotMicro, p.minOtmBps, p.widthBps);
      const K1 = k1 / lot / 1e6, K2 = k2 / lot / 1e6;
      const q = quoteSeries(kind === "put" ? { kind, strike: K1 } : { kind, k1: K1, k2: K2 }, { spot: coin.spotUsd, t: 1 / 8760, sigma: sigma.sigma });
      const collateral = collateralPerContract(kind, k1, k2) / 1e6;
      const floor = (collateral * p.askFloorBps) / 10_000;
      const premium = Math.max(q.premium * lot, floor);
      previews.push({ kind, k1: K1, k2: K2, premium, collateral, premiumPctOfCollateral: (premium / collateral) * 100, probPayout: q.probPayout });
    }
  }
  const v: TokenCheck = { mint: key, coin, eligibility, lotExp, sigma, previews, pool, asOf: hist.asOf, attribution: ATTRIBUTION };
  checkCache.set(key, { at: Date.now(), v });
  return v;
}

// ---------------------------------------------------------------- vault reads

export interface VaultView {
  address: string;
  creator: string;
  underlying: string;
  coinId: string;
  kind: ProductKind;
  nonce: number;
  lotExp: number;
  minOtmBps: number;
  epoch: number;
  live: boolean;
  paused: boolean;
  valueUsd: number;
  /** Total shares, as a decimal string (bigint does not serialize). */
  totalShares: string;
  series: SeriesView[];
}

export interface SeriesView {
  epoch: number;
  /** USD per token. */
  spotAtOpen: number;
  k1: number;
  k2: number;
  /** USD per contract. */
  ask: number;
  sold: number;
  maxQty: number;
  expiry: number;
  settled: boolean;
  settlePrice: number;
  payoutPerContract: number;
}

function seriesView(s: SeriesInfo, lotExp: number): SeriesView {
  const perToken = (m: number) => m / 1e6 / 10 ** lotExp;
  return {
    epoch: s.epoch, spotAtOpen: perToken(s.spotAtOpen), k1: perToken(s.k1), k2: perToken(s.k2), ask: s.ask / 1e6,
    sold: s.sold, maxQty: s.maxQty, expiry: s.expiry, settled: s.settled, settlePrice: perToken(s.settlePrice), payoutPerContract: s.payoutPerContract / 1e6,
  };
}

export async function vaultView(v: VaultInfo, withSeries = true): Promise<VaultView> {
  const r = rv();
  const [valueMicro, series] = await Promise.all([r.valueMicro(v), withSeries ? r.seriesHistory(v) : Promise.resolve([])]);
  return {
    address: v.address.toBase58(), creator: v.creator.toBase58(), underlying: v.underlying.toBase58(), coinId: v.coinId, kind: v.kind,
    nonce: v.nonce, lotExp: v.lotExp, minOtmBps: v.minOtmBps, epoch: v.epoch, live: v.live, paused: v.paused,
    valueUsd: valueMicro / 1e6, totalShares: v.totalShares.toString(), series: series.map((s) => seriesView(s, v.lotExp)),
  };
}

/** The protocol keeper's decision log entries for one vault (devnet runs), newest last. */
export function keeperLog(vault: string): Record<string, unknown>[] {
  const f = path.join(ROOT, "data/keeper-log.jsonl");
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try { const e = JSON.parse(l); return e.vault === vault ? [e] : []; } catch { return []; }
  });
}

// ---------------------------------------------------------------- put vault vs rolling limit (backtest)

export interface Comparison {
  coinId: string;
  otmBps: number;
  premiumShares: number[];
  summary: VsLimitSummary;
  /** Cumulative % on K, sampled, for the chart: [t, vault at 100% premium, vault at 0%, limit]. */
  curve: [number, number, number, number][];
  asOf: string;
  attribution: string;
  cached?: boolean;
}

const cmpCache = new Map<string, { at: number; v: Comparison }>();
export const isCoinId = (s: string | null): s is string => !!s && /^[a-z0-9-]{1,64}$/.test(s);

/** 744 hourly series (31 days) back-tested on CoinGecko hourly candles (61 days fetched: 31 warm up the vol). Cached 1 h. */
export async function comparison(coinId: string, otmBps: number): Promise<Comparison> {
  const key = `${coinId}:${otmBps}`;
  if (!hasCoinGeckoKey()) return snapshot<Comparison>(`compare-${coinId}-${otmBps}`);
  const hit = cmpCache.get(key);
  if (hit && Date.now() - hit.at < 3600_000) return hit.v;
  const now = Math.floor(Date.now() / 1000 / 3600) * 3600;
  const o = await fetchHourlyOhlc(cg(), coinId, now - 61 * 86_400, now);
  const params = { ...VS_LIMIT_DEFAULTS, otmBps };
  const { hours, summary } = vsLimit(o, params);
  const curve: Comparison["curve"] = [];
  let v1 = 0, v0 = 0, lim = 0;
  const step = Math.max(1, Math.floor(hours.length / 240));
  hours.forEach((h, i) => {
    v1 += ((h.premium - h.putLoss) / h.k) * 100;
    v0 += (-h.putLoss / h.k) * 100;
    lim += (h.limitPnl / h.k) * 100;
    if (i % step === 0 || i === hours.length - 1) curve.push([h.t + 3600, v1, v0, lim]);
  });
  const v: Comparison = { coinId, otmBps, premiumShares: params.premiumShares, summary, curve, asOf: o.fetchedTo, attribution: ATTRIBUTION };
  cmpCache.set(key, { at: Date.now(), v });
  return v;
}

// ---------------------------------------------------------------- price chart (vault page)

export interface PriceChart {
  coinId: string;
  /** Raw CoinGecko hourly points [unix s, USD]. */
  points: [number, number][];
  series: { epoch: number; start: number; expiry: number; k1: number; k2: number; settled: boolean; settlePrice: number; paid: boolean }[];
  asOf: string;
  attribution: string;
  cached?: boolean;
}

const chartCache = new Map<string, { at: number; v: PriceChart }>();

/** CoinGecko hourly price around the vault's latest run of series (up to 36 h), with each strike and settle. */
export async function priceChart(v: VaultView): Promise<PriceChart | null> {
  if (v.series.length === 0) return null;
  if (!hasCoinGeckoKey()) return snapshot<PriceChart>(`chart-${v.address}`);
  const hit = chartCache.get(v.address);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v;
  const last = Math.max(...v.series.map((s) => s.expiry));
  const recent = v.series.filter((s) => s.expiry >= last - 36 * 3600);
  const now = Math.floor(Date.now() / 1000);
  const from = Math.min(...recent.map((s) => s.expiry)) - 12 * 3600;
  const to = Math.min(now, last + 2 * 3600);
  const r = await cg().get<{ prices: [number, number][] }>(
    `/coins/${v.coinId}/market_chart/range`,
    { vs_currency: "usd", from, to, interval: "hourly" },
    { ttlMs: to < now - 3600 ? Infinity : 0 },
  );
  const out: PriceChart = {
    coinId: v.coinId,
    points: r.data.prices.map(([ms, p]) => [Math.floor(ms / 1000), p] as [number, number]).filter(([t, p]) => p > 0 && t >= from && t <= to),
    series: recent.map((s) => ({
      epoch: s.epoch, start: s.expiry - 3600, expiry: s.expiry, k1: s.k1, k2: s.k2, settled: s.settled, settlePrice: s.settlePrice, paid: s.payoutPerContract > 0,
    })),
    asOf: r.fetchedAt,
    attribution: ATTRIBUTION,
  };
  chartCache.set(v.address, { at: Date.now(), v: out });
  return out;
}
