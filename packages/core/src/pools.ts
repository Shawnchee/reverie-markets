// Pool universe for the screener and backtests (mainnet, read-only data). Addresses were looked up
// through CoinGecko's /onchain/search/pools on 2 Dec 2026 and checked on-chain as classic DLMM
// (owner LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo). Bin step, base fee and protocol share read from
// each LbPair account (all five: collect_fee_mode 0 = fee charged on the input token).
export interface PoolConfig {
  slug: string;
  name: string;
  address: string;
  baseMint: string;
  binStep: number;
  baseFeeBps: number;
  /** Share of swap fees taken by the protocol (bps). Read from LbPair.parameters on mainnet, 2 Dec 2026. */
  protocolShareBps: number;
  note?: string;
}

export const POOLS: PoolConfig[] = [
  { slug: "bonk-usdc", name: "BONK-USDC", address: "31p1hptjhFo6ZD8oBqkfutNXQKGGPyi7YcEAfsyKW777", baseMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", binStep: 80, baseFeeBps: 20, protocolShareBps: 1000, note: "first vault's reference market" },
  { slug: "jup-usdc", name: "JUP-USDC", address: "HfgjZDmexhFVD28Vkb1NbQwWeXP3uDcVTLPjSGHmRHhL", baseMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", binStep: 50, baseFeeBps: 10, protocolShareBps: 1000 },
  { slug: "met-usdc", name: "MET-USDC", address: "5hbf9JP8k5zdrZp9pokPypFQoBse5mGCmW6nqodurGcd", baseMint: "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL", binStep: 20, baseFeeBps: 20, protocolShareBps: 1000 },
  { slug: "pump-usdc", name: "PUMP-USDC", address: "88LoXa6pK8RjStugRxTwz3scTHMc986y7xE1DLNbwfPy", baseMint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", binStep: 80, baseFeeBps: 20, protocolShareBps: 1000 },
  { slug: "tslax-usdc", name: "TSLAx-USDC", address: "BCZLEgknvcyCsJ9ERRN38U4gBTNn4ftU11fEtV3XHnK2", baseMint: "", binStep: 50, baseFeeBps: 25, protocolShareBps: 1000, note: "thin pool (~$4k TVL): expected screener reject" },
];

export const poolBySlug = (slug: string) => POOLS.find((p) => p.slug === slug);
