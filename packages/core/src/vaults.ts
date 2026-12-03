// Permissionless vault creation: which tokens the protocol keeper agrees to run, with what
// parameters, and how a CoinGecko spot becomes strikes. Pure functions shared by the
// create-vault CLI, the keeper and the app.
//
// Every threshold is a policy choice (ours), shown next to the measured value. The program
// enforces its own bounds (min OTM 1%, ask floor 5 bps, sale window 5–60 min, epoch ≤ 8 days);
// this file is the off-chain layer on top.

/** Off-chain eligibility for the protocol keeper (devnet demo values). */
export const ELIGIBILITY_POLICY = {
  /** A thin token's CoinGecko price is cheap to push at the expiry hour. */
  minMarketCapUsd: 10_000_000,
  minVolume24hUsd: 1_000_000,
  /** Enough hourly history for RV30 (the volatility input to the ask). */
  minHistoryDays: 30,
  /** The protocol keeper runs at most this many vaults (its SOL pays series rent). */
  maxVaultsServed: 10,
} as const;

export interface EligibilityInput {
  coinId: string;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  historyDays: number;
}

export interface EligibilityCheck {
  id: string;
  label: string;
  measured: string;
  threshold: string;
  pass: boolean;
}

export interface Eligibility {
  eligible: boolean;
  checks: EligibilityCheck[];
  failReasons: string[];
}

const usd = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;

export function checkEligibility(i: EligibilityInput, policy = ELIGIBILITY_POLICY): Eligibility {
  const mc = i.marketCapUsd ?? 0;
  const vol = i.volume24hUsd ?? 0;
  const checks: EligibilityCheck[] = [
    { id: "marketCap", label: "Market cap", measured: i.marketCapUsd == null ? "unknown" : usd(mc), threshold: `≥ ${usd(policy.minMarketCapUsd)}`, pass: mc >= policy.minMarketCapUsd },
    { id: "volume", label: "24h volume", measured: i.volume24hUsd == null ? "unknown" : usd(vol), threshold: `≥ ${usd(policy.minVolume24hUsd)}`, pass: vol >= policy.minVolume24hUsd },
    { id: "history", label: "Hourly price history", measured: `${Math.floor(i.historyDays)} days`, threshold: `≥ ${policy.minHistoryDays} days`, pass: i.historyDays >= policy.minHistoryDays },
  ];
  const failReasons = checks.filter((c) => !c.pass).map((c) => `${c.label} ${c.measured} (needs ${c.threshold})`);
  return { eligible: failReasons.length === 0, checks, failReasons };
}

/**
 * Contract size exponent: one contract is 10^lotExp tokens. The smallest exponent that makes one
 * contract worth at least $0.10, so strikes keep at least 5 significant digits in micro-USD.
 */
export function lotExpFor(spotUsd: number): number {
  if (!(spotUsd > 0)) throw new Error("spot must be > 0");
  let e = 0;
  while (e < 12 && spotUsd * 10 ** e < 0.1) e++;
  return e;
}

export type ProductKind = "put" | "putSpread" | "callSpread";

/** Risk presets a creator picks from. Devnet runs 1-hour epochs, so OTM distances are small. */
export const VAULT_PRESETS = {
  /** Strike 1% from spot; spreads 2% wide. Devnet demo. */
  demo: { minOtmBps: 100, widthBps: 200, askFloorBps: 5, spreadCapBps: 2_500, saleWindow: 900, maxEpoch: 8 * 86_400 },
  /** Strike 3% from spot; spreads 3% wide: less premium, rarer payouts. */
  wide: { minOtmBps: 300, widthBps: 300, askFloorBps: 5, spreadCapBps: 2_500, saleWindow: 900, maxEpoch: 8 * 86_400 },
} as const;
export type PresetName = keyof typeof VAULT_PRESETS;

/**
 * Strikes in micro-USD per contract that pass the program's distance check for `otmBps`:
 * puts and put spreads at or below spot × (1 − otm), call spreads at or above spot × (1 + otm).
 * Spreads are `widthBps` of spot wide (at least 1 micro-USD).
 */
export function seriesStrikes(kind: ProductKind, spotMicro: number, otmBps: number, widthBps: number): { k1: number; k2: number } {
  if (!(spotMicro > 0)) throw new Error("spot must be > 0");
  const width = Math.max(1, Math.floor((spotMicro * widthBps) / 10_000));
  if (kind === "callSpread") {
    const k1 = Math.ceil((spotMicro * (10_000 + otmBps)) / 10_000);
    return { k1, k2: k1 + width };
  }
  const k1 = Math.floor((spotMicro * (10_000 - otmBps)) / 10_000);
  if (kind === "put") return { k1, k2: 0 };
  if (k1 - width <= 0) throw new Error("spread too wide for this spot");
  return { k1, k2: k1 - width };
}

/** Collateral per contract (micro-USD), as the program computes it. */
export function collateralPerContract(kind: ProductKind, k1: number, k2: number): number {
  return kind === "put" ? k1 : Math.abs(k2 - k1);
}

/** Contracts the vault can sell, as the program's capacity check (value rounded down). */
export function capacity(kind: ProductKind, valueMicro: number, k1: number, k2: number, spreadCapBps: number): number {
  const c = collateralPerContract(kind, k1, k2);
  const atRisk = kind === "put" ? valueMicro : Math.floor((valueMicro * spreadCapBps) / 10_000);
  return Math.floor(atRisk / c);
}
