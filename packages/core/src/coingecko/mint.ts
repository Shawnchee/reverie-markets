// Mint -> CoinGecko coin, and the permissionless eligibility check on top of it. Server-side only
// (needs the Pro key). Shared by the CLI, the protocol keeper and the app's API route, so all three
// apply the same rules.
import type { CoinGeckoClient } from "./client.ts";
import { fetchHourlyPrices } from "./coins.ts";
import { checkEligibility, type Eligibility } from "../vaults.ts";

export interface CoinInfo {
  coinId: string;
  symbol: string;
  name: string;
  image: string | null;
  spotUsd: number;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
}

/** CoinGecko coin for a Solana SPL mint (`/coins/solana/contract/{mint}`). Throws if CoinGecko has none. */
export async function coinByMint(cg: CoinGeckoClient, mint: string): Promise<CoinInfo> {
  const r = await cg.get<any>(`/coins/solana/contract/${mint}`, {}, { ttlMs: 0 });
  const d = r.data;
  return {
    coinId: d.id,
    symbol: String(d.symbol ?? "").toUpperCase(),
    name: d.name,
    image: d.image?.small ?? null,
    spotUsd: d.market_data?.current_price?.usd,
    marketCapUsd: d.market_data?.market_cap?.usd ?? null,
    volume24hUsd: d.market_data?.total_volume?.usd ?? null,
  };
}

/** Last 32 days of CoinGecko hourly closes (RV30 needs 721; the extra day covers hours CoinGecko is missing) and how many days they span. */
export async function hourlyHistory(cg: CoinGeckoClient, coinId: string, now = Math.floor(Date.now() / 1000)) {
  const s = await fetchHourlyPrices(cg, coinId, now - 32 * 86_400, now);
  const days = s.t.length > 1 ? (s.t[s.t.length - 1] - s.t[0]) / 86_400 : 0;
  return { t: s.t, c: s.c, days, asOf: s.fetchedTo };
}

export function eligibilityOf(info: CoinInfo, historyDays: number, poolReserveUsd?: number | null): Eligibility {
  return checkEligibility({ coinId: info.coinId, marketCapUsd: info.marketCapUsd, volume24hUsd: info.volume24hUsd, historyDays, poolReserveUsd });
}
