# Agent handoff: Reverie Markets

You are picking up a solo hackathon build. Read this, then `PRD.md` (the source of truth for scope). Today is 2 or 3 Dec 2026. Hard deadline 15 Dec 2026, 23:59 UTC; target submission by midday 15 Dec.

## 1. What we're building (30 seconds)

A USDC vault on Solana that buys long-tail tokens on dips.

- USDC parks in **Jupiter Lend Earn** while the price is far from the buy zone.
- When the price gets close, the keeper moves it into a **one-sided Meteora DLMM range** below the price. Classic DLMM only: `lb_clmm`, not DLMM Pro or DBC.
- The range fills bin by bin as the price falls and earns real swap fees.
- **CoinGecko API** (Analyst plan) picks the pool, flags rug risk, gives volatility for the deploy rule, estimates fees from bin crossings, and backtests the policy on real pool history, including dead pools.

Hackathon: "Long Tail: a Coingecko API Hackathon on Solana" (Superteam Earn), **Trading & Financial Markets** track. Judges: usefulness, CoinGecko data driving the product, runs end to end from the README, meaningful Solana use, design/demo. Track lens: **"are the numbers right, and is the risk handled?"**

## 2. Hard rules (do not break)

1. **Devnet only. The user will not spend any money.** No mainnet transactions, no paid services. Devnet SOL from the faucet only.
2. **Clean rebuild.** All code is written fresh in this repo. The author's earlier Solana project (local path in private notes) may be **read for design ideas only** (Jupiter Lend devnet CPI, Anchor patterns, LiteSVM tests). **Never copy files or code blocks from it.** The README will say it was a reference only, and that has to stay true.
3. **Secrets.** `COINGECKO_API_KEY` lives in `.env` (gitignored). The user has an Analyst key and will put it there; ask them if it's missing, never invent one.
   - Server-side only: header `x-cg-pro-api-key`, base `https://pro-api.coingecko.com/api/v3`.
   - Never log it, never put it in `NEXT_PUBLIC_*`, never commit it.
   - Keypairs go in `keys/` (gitignored, chmod 600).
   - Leaked keys disqualify the entry. Check `git diff --cached` before every commit.
4. **No fabricated numbers.** Fabricated results also disqualify.
   - Fees are shown as a band, never as a single APY headline.
   - Every devnet number is labelled devnet; every simulated swap is labelled simulated.
   - Cached CoinGecko data shows its fetch time.
   - Show losing cases.
5. **Attribution.** Show "Data by CoinGecko API" wherever CoinGecko data appears.
6. **Minimal tech.** Add a dependency or service only if the PRD needs it. Already cut on purpose: AI copilot, Python, Postgres, CoinGecko WebSocket, Pyth, timelocks, the covered-call side, multiple vaults, Blinks.
7. **Git.** Commit only when the user asks. They want **small, modular commits scoped by subsystem** (e.g. `feat(core): bin math`, `feat(program): vault init + deposit`). **No `Co-Authored-By: Claude` trailer.** No push unless asked.
8. **Planning.** For design or scope decisions, the user wants **Fable 5.2 as the advisor/planner**: spawn a subagent with `model: "fable"`, advise only, no code. Implementation is yours.
9. **Communication.** The user likes short, plain answers; tables when comparing things. Be honest first: if something won't work or the numbers are bad, say so plainly.

## 3. Verified facts (don't re-research)

| Thing | Value |
|---|---|
| Meteora DLMM program (mainnet = devnet) | `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`. TS SDK `@meteora-ag/dlmm`. Program source closed; IDL + CPI layouts (`add_liquidity2`, `remove_liquidity2`, `claim_fee2`) published at docs.meteora.ag. Also has `initialize_position_pda`, `initialize_position_by_operator`. |
| DLMM facts | Bins are constant-sum; price `(1 + binStep/1e4)^binId` (adjust for decimals); bin arrays of 70 bins; positions 70 bins default, up to 1,400 (PositionV2); position rent ~0.059 SOL (refundable), new bin array ~0.075 SOL (not refundable). A Meteora docs MCP server is available in this environment (`mcp__meteora__*`). |
| Jupiter Lend devnet (works; the SDK only lists mainnet IDs, so ignore that) | Lending program `7tjE28izRUjzmxC1QNXnNwcc4N82CNYCexf3k8mw67s3`, Liquidity `5uDkCoM96pwGYhAUucvCzLfm5UcjVRuxz6gH81RnRBmL`, USDC fToken mint `2Wx1tTo8PkTP95NyKoFNPTtcLnYaSowDkExwbHDKAZQu`, USDC lending `98Uy7eonumvRbhQvP5Jt7B3WjNqpndioMF99xvR7sDVa`. Proven by real devnet txs from the author's earlier project; re-proven in this repo on 2 Dec. See `programs/reverie_vault/src/lib.rs` (`lend_deposit`, `lend_withdraw`). |
| Devnet USDC | Circle `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (the only one devnet Lend accepts). Faucet: faucet.circle.com. SOL: faucet.solana.com. |
| Jupiter Lend mainnet | Earn lists only USDC, USDT, WSOL, JupUSD, EURC, USDS, USDG, USDGO (no long-tail tokens, hence USDC-in only). Rates: `https://lite-api.jup.ag/lend/v1/earn/tokens` (keyless). USDC supply about 3.7% on 2 Dec. |
| Mainnet BONK-USDC DLMM (first vault's reference market) | `31p1hptjhFo6ZD8oBqkfutNXQKGGPyi7YcEAfsyKW777`, created 1 May 2026, bin step 80, base fee 0.2%, ~$200k TVL. BONK mint `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`. Volume is very uneven, so the backtest decides BONK vs JUP-USDC. |
| CoinGecko Analyst | 500k credits/mo, 500 rpm. Onchain network id `solana`. Pool OHLCV `/onchain/networks/solana/pools/{addr}/ohlcv/{day|hour|minute}` (limit 1000, ≤6-month range per call, page with `before_timestamp`, history from ~Sep 2021). Trades `/pools/{addr}/trades` and `/trades/range` (≤30 days). `/onchain/pools/megafilter`, token `/info` (GT score, mint/freeze authority, holders), `top_holders`. **No options data, no implied volatility, no per-bin liquidity history, no DLMM variable-fee history.** |
| Public no-key fallback for quick probes | `https://api.geckoterminal.com/api/v2/...` (same shapes, lower limits). Minute OHLCV, trades and pool endpoints were checked live against the BONK pool. |

## 4. Your first job: 3–4 Dec, the risk spike

The PRD's biggest risk is whether **our Anchor program can own a DLMM position through a PDA and add or remove liquidity by CPI**. Settle it first.

1. Scaffold the pnpm monorepo per PRD §10: `programs/reverie_vault`, `packages/core`, `keeper`, `app`, `scripts`, `tests`. Use Anchor and toolchain versions that build on this machine (check `anchor --version`, `solana --version`, `rustc --version`).
2. Create new devnet keypairs in `keys/` (deployer, keeper, demo-user, replay-bot). Fund them from the faucets. If the faucet limit blocks you, ask the user before moving devnet SOL from the author's other devnet wallets.
3. `scripts/`: create a mock long-tail token mint (label it mock, e.g. `mBONK`), then create a **DLMM pool** on devnet: mock token / Circle devnet USDC, bin step 80. Seed two-sided liquidity from the deployer. Do a test swap.
4. **Spike program:** a minimal instruction where the vault PDA:
   - (a) initialises a position it owns
   - (b) adds one-sided USDC liquidity below the active bin by CPI
   - (c) removes it by CPI

   Generate CPI types from the published DLMM IDL. Prove it with real devnet transactions.
5. In parallel, a Lend CPI spike: vault PDA deposits USDC to Lend and withdraws it.
6. **Kill switch, end of 4 Dec:** if DLMM CPI with a PDA owner doesn't work, use the fallback in PRD §11: the program keeps custody of shares, USDC and Lend, and releases a capped amount to a keeper-operated position, clearly labelled. Tell the user before switching.
7. Also by 4 Dec: `packages/core` CoinGecko client (server-side key, retry with backoff, disk cache under `data/cache/` with fetch timestamps), plus `pnpm fetch:cg` pulling hourly and minute OHLCV and trades for BONK-USDC, JUP-USDC, MET-USDC, PUMP-USDC and one thin or dead pool. Look up each pool's address through CoinGecko first.

Then follow the PRD §15 timeline: policy + bin-crossing fee model + backtester (5–6 Dec), full vault + keeper + replay bot (7–9), app (10–11), freeze (12), docs (13), video (14), submit (15).

## 5. Key design points (details in the PRD)

- **Deploy rule:** `z = ln(P/hi)/(σ·√H)`. Deploy when z < 1.0, park when z > 1.5. A 25% resting tranche always stays in range. σ = 7-day realised vol from CoinGecko hourly pool candles; the live trigger uses the on-chain active bin price.
- **Fee model:** each one-way crossing of a bin we hold pays about `fee × our liquidity in that bin`. Count crossings from CoinGecko price paths. Lower bound: close-to-close at the base fee. Upper bound: high/low path with an assumed variable fee. Report a band.
- **Same policy code** runs the keeper and the backtester.
- **Backtest compares four strategies:** Reverie policy, set-and-forget DLMM, plain limit order, Lend only. It reports fills, average entry, fees (band), Lend interest, end value, max drawdown, missed-fill rate, keeper actions and costs.
- **Vault:** deposits only while the vault holds no token and no range is deployed (NAV is exact from USDC + Lend). Withdrawals are queued to the next roll and paid in kind, pro rata. No oracle.
- **On-chain keeper limits:** whitelisted pool only; range entirely below the active bin, inside the zone, max bins; cap on the deployed share; guardian pause. Permissionless late roll if the keeper stalls.
- **Devnet demo:** a replay bot swaps on our devnet pool to follow the real mainnet BONK-USDC price path from CoinGecko minute candles, scaled down. Labelled "simulated order flow replaying real CoinGecko price history".

## 6. Done means

- A judge can clone, `pnpm install`, and run the backtest and app keyless from cached data, or live with their own key.
- Devnet end to end: deposit → park → deploy → fill → reverse/hold → roll → in-kind withdraw, with explorer links.
- The README has an honest "what's new / provenance" section (written from 2 Dec, the author's earlier project as reference only, gyro.fi as reference), plus the role of CoinGecko, the use of Solana, and limits.
- A 3-minute video. Program and core tests pass.

## 7. Open items to raise with the user when relevant

- Before writing a Rust CPI by hand, check whether Meteora publishes an official Rust "commons" crate for classic DLMM (the docs mention `commons::dlmm`).
- If the backtest shows the policy loses to "Lend only" on BONK, say so and propose JUP-USDC or different thresholds. Don't tune until it looks good without disclosing the tuning.
