// PRE-REGISTERED backtest parameters. Committed on 2 Dec 2026 BEFORE the first full backtest run.
// Results cite the commit that introduced this file. Changing any value after seeing results must be
// disclosed next to the results (what changed, why, and both outcomes). The sensitivity grid below
// is published in full, losing cells included.
import { DEFAULT_POLICY, type PolicyParams } from "../policy.ts";
import { DUST_USD } from "../candles.ts";

export interface BacktestParams {
  /** USDC per roll per strategy. ~5% of BONK-USDC TVL on 2 Dec. */
  vaultUsd: number;
  rollHours: number;
  /** Zone relative to the price at roll open: hi = P0 × (1 − zoneTopBelow), lo = P0 × (1 − zoneBottomBelow). */
  zoneTopBelow: number;
  zoneBottomBelow: number;
  policy: PolicyParams;
  /** Keeper checks the rule once per this many hours. */
  decisionEveryHours: number;
  /** Jupiter Lend USDC supply APY, held constant (no history available). Rewards excluded. */
  lendApy: number;
  dustUsd: { hour: number; minute: number };
  costs: {
    solUsd: number;
    /** SOL per transaction (base fee + a modest priority fee). */
    txSol: number;
    /** Transactions per keeper move (park or deploy) and per roll (open + close + claim). */
    txPerMove: number;
    txPerRoll: number;
    /** Bin array rent (non-refundable). Default scenario: arrays already exist (0). */
    binArrayRentSol: number;
    payBinArrayRent: boolean;
  };
}

export const PREREGISTERED: BacktestParams = {
  vaultUsd: 10_000,
  rollHours: 168,
  zoneTopBelow: 0.1,
  zoneBottomBelow: 0.25,
  policy: DEFAULT_POLICY, // z_deploy 1.0, z_park 1.5, resting 25%, 7-day σ
  decisionEveryHours: 1,
  lendApy: 0.0365, // lite-api.jup.ag/lend/v1/earn/tokens, jlUSDC supplyRate 365 bps, 2 Dec 2026
  dustUsd: { ...DUST_USD }, // $50 hourly, $5 minute
  costs: {
    solUsd: 72.34, // CoinGecko /simple/price, 2026-12-02T13:39:51Z
    txSol: 0.00005,
    txPerMove: 2,
    txPerRoll: 3,
    binArrayRentSol: 0.075,
    payBinArrayRent: false,
  },
};

/** Sensitivity grid, published in full. */
export const SENSITIVITY = {
  zDeploy: [0.5, 1.0, 1.5],
  zones: [
    { top: 0.05, bottom: 0.15 },
    { top: 0.1, bottom: 0.25 },
    { top: 0.15, bottom: 0.35 },
  ],
  payBinArrayRent: [false, true],
};

// ---------------------------------------------------------------------------------------------
// v2: DISCLOSED SECOND ITERATION. Designed on 2 Dec 2026 AFTER the author had seen v1's P&L
// (docs/BACKTEST-v1.md). Committed before any v2 run. There will be no v3.
// Three changes, each traced to the PRD or to the z arithmetic:
//   1. Zone fixed at vault LAUNCH and carried across rolls (PRD §4 / §11; v1 re-anchored per roll).
//   2. H = fixed 24 h look-ahead instead of time-to-roll (v1's σ√168h > ln(1/0.9), so it always deployed).
//   3. 4-week season; DLMM reverses fills within a week; token held at a roll is assigned (kept, never
//      re-offered) and the remaining USDC is re-placed strictly below the active bin (PRD §4 step 5).
// Success criterion, written before running: the median per-cohort (Reverie − set-and-forget) end value
// is > 0 in at least 3 of 4 pools. Reverie vs Lend-only is reported next to it, whatever it shows.

export type Assignment = "atRoll" | "onFill";

export interface SeasonParams extends BacktestParams {
  zoneAnchor: "launch";
  seasonRolls: number;
  launchEveryHours: number;
  /** atRoll = on-chain design. onFill = keeper pulls filled bins at the next hourly check (BACKTEST ONLY, not implemented on-chain). */
  assignment: Assignment;
}

export const PREREGISTERED_V2: SeasonParams = {
  ...PREREGISTERED,
  policy: { ...DEFAULT_POLICY, lookaheadHours: 24 },
  zoneAnchor: "launch",
  seasonRolls: 4,
  launchEveryHours: 168,
  assignment: "atRoll",
};

export const SUCCESS_CRITERION_V2 = { metric: "median per-cohort (reverie - setAndForget) end value", threshold: 0, minPools: 3, ofPools: 4 };

/** v2 sensitivity: two axes only. Bin-array rent is reported as a line item both ways, not a grid axis. */
export const SENSITIVITY_V2 = {
  zones: [
    { top: 0.05, bottom: 0.15 },
    { top: 0.1, bottom: 0.25 },
    { top: 0.15, bottom: 0.35 },
  ],
  assignment: ["atRoll", "onFill"] as Assignment[],
};
