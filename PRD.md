# Reverie Markets: PRD

**Put idle capital to work.**

Status: draft v1, 2 Dec 2026. Target: *Long Tail: a Coingecko API Hackathon on Solana*, Trading & Financial Markets track. Deadline 15 Dec 2026, 23:59 UTC. We plan to submit by midday UTC on 15 Dec.

---

## 1. One-line summary

Reverie is a USDC vault on Solana that buys long-tail tokens on dips. While the price is far away, the USDC earns interest in Jupiter Lend. When the price comes near, the vault places a one-sided Meteora DLMM range below it. The range fills on the way down and earns real trading fees as price passes through it. CoinGecko data picks the pool, sizes the range, decides when deploying pays, and backtests the policy on real pool history.

## 2. The problem

A trader who wants to "buy BONK if it dips 15%" has three choices today. None of them is good:

| Option | What goes wrong |
|---|---|
| Plain limit order | Earns nothing while it waits, maybe for weeks. |
| One-sided DLMM range (do it yourself) | Earns nothing while price is out of range. You have to watch it, move it and pay rent every time you do. You don't know if it beats a limit order. |
| Leave USDC in Jupiter Lend | Earns about 3–4%, but never buys the dip. |

A one-sided range below price is economically a **cash-secured put** with a reversible fill: it buys as price falls, it sells back if price recovers, and the "premium" is the swap fees. Like any short option it is worth holding only when it is paid enough. Nobody shows the user when that is true.

## 3. Users

- **Primary: a long-tail dip buyer** holding $50 to $50k USDC, who wants a target entry on a token such as BONK or JUP and would like the waiting money to earn.
- **Secondary: a small treasury or DAO** with idle USDC and a standing plan to accumulate an ecosystem token.

## 4. What Reverie does

1. **Deposit USDC** into a vault for one pool and one target zone, for example "BONK-USDC, buy zone 10–25% below the price at launch". The user gets vault shares.
2. **Park.** While the price is far above the zone, the USDC sits in Jupiter Lend Earn.
3. **Deploy.** When the price gets close enough (the rule is in §7), the keeper moves USDC into a one-sided DLMM range inside the zone. A resting tranche of 25% stays in the range at all times, so a sudden gap down still fills partly.
4. **Fill and earn.** As price falls through the bins, the vault buys the token bin by bin and earns the pool fee on every bin crossed.
5. **Reverse or hold.** If the price rebounds, the bins convert back to USDC with the fees kept, and the money is parked again. A fill that is still held at a roll stays in the vault as the token. That is the "assignment".
6. **Roll and withdraw.** At each roll, queued withdrawals are paid **in kind**, pro rata: USDC plus any token held. No oracle is needed for this.

### Why not just use DLMM directly?

| DIY on DLMM | Reverie |
|---|---|
| A range far from price earns $0 | The money earns in Lend until the range is worth placing |
| Manual watching and moving | A keeper acts under on-chain limits |
| You guess the pool and the range | CoinGecko data screens pools and sizes the range, with the evidence shown |
| Rent per re-range (a new bin array costs about 0.075 SOL and is not refunded) is too much for small positions | The cost is shared across depositors |
| No benchmark | A live and backtested scorecard: vault vs limit order vs set-and-forget DLMM vs Lend |

Honest position: Kamino and HawkFi already automate DLMM ranges, and Meteora has native limit orders. Reverie's claim is narrower. It parks out-of-range money in Lend, it deploys only when the range is worth it, and it shows its numbers against the plain alternatives. Some pools and periods will lose to "just Lend". When they do, we show that.

## 5. CoinGecko's role (core, not a widget)

| Job | Endpoint(s) | Plan | Checked |
|---|---|---|---|
| Pool universe and screening | `/onchain/pools/megafilter`, `/onchain/networks/solana/pools/{addr}`, `/onchain/networks/solana/tokens/{addr}/pools` | megafilter is Analyst | docs; pool endpoint seen live (public) |
| Rug and concentration flags | `/onchain/networks/solana/tokens/{addr}/info` (GT score, mint/freeze authority, holder distribution), `top_holders` | top_holders is Analyst | docs |
| Volatility for range sizing and the deploy rule | `/onchain/networks/solana/pools/{addr}/ohlcv/hour` (and `/minute`) | history from ~Sep 2021 on Analyst | minute candles seen live (public) |
| Fee estimate (bin crossings) | `/ohlcv/minute`, `/pools/{addr}/trades`, `/trades/range` (≤30 days per call) | `/trades/range` is Analyst | last 300 trades seen live (public) |
| Backtest, including dead pools | Pool OHLCV history | Analyst depth | docs |
| Dashboard benchmark (limit order, hold) | Pool OHLCV, `/simple/price` | any | docs |

Rules:

- **CoinGecko never settles or moves money by itself.** The keeper's final trigger reads the live on-chain pool price. CoinGecko is the brain (which pool, what range, how volatile, does it pay). The chain is the hands.
- The key is **server-side only** (`COINGECKO_API_KEY`, header `x-cg-pro-api-key`, base `https://pro-api.coingecko.com/api/v3`). It is never committed, never logged and never sent to the browser.
- Every screen with CoinGecko data shows **"Data by CoinGecko API"**.
- **Judges without a key:** the repo ships a small set of timestamped cached responses (`data/cache/`), labelled as cached, plus `pnpm fetch:cg` to refresh them with your own key.
- **Credit budget:** hourly candles over 6 months are about 5 calls per pool; minute candles over 7 months are about 300 calls per pool. Six pools come to about 2,000 calls, well under the 500k monthly limit. Everything is cached on disk.
- **What CoinGecko does not have**, which we state in the app: option data or implied volatility; per-bin liquidity history; DLMM variable-fee history.

## 6. Solana integration

- **Anchor vault program**, our own code: holds USDC, issues shares, calls Jupiter Lend and Meteora DLMM, and enforces the keeper's limits.
- **Jupiter Lend Earn**, by CPI from the vault: the parking leg for USDC.
- **Meteora DLMM** (`lb_clmm`, `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`, same address on devnet): the range leg, owned by the vault PDA.
- **Wallet flows:** deposit, request withdraw and claim, signed in Phantom or Solflare.

We do not use **DLMM Pro** (beta, thin pools; fallback only), **DBC** (token launches, unrelated) or our own AMM (it would have no traders).

## 7. The policy (deterministic, one module shared by the keeper and the backtester)

The same TypeScript code makes live decisions and runs the backtest, so the numbers the judges see come from the code that moves the money.

**Inputs:** the on-chain active price `P`; the zone `[lo, hi]`; `σ`, the realised volatility of the pool price from CoinGecko hourly candles (7-day window, refreshed hourly); the horizon `H` (time to the next roll); the Lend APY (Jupiter Lend API); the pool's bin step and base fee.

**Touch-distance rule:**
- `z = ln(P / hi) / (σ·√H)`: how many standard moves away the zone is.
- **Deploy** when `z < z_deploy` (default 1.0). **Park** when `z > z_park` (default 1.5); the gap between the two stops flip-flopping.
- An out-of-range one-sided position earns exactly zero, so Lend wins whenever the touch chance is low.
- The **resting tranche** (25%) never parks, which limits missed fills on a gap.

**Fee model (bin crossings, no liquidity history needed):**
- DLMM bins are constant-sum: price cannot pass through our bin without swapping all of it.
- So each one-way crossing of a bin we hold pays about `fee × our liquidity in that bin`, whatever other LPs hold.
- Crossings are counted from CoinGecko price paths.
  - Lower bound: close-to-close path at the base fee.
  - Upper bound: high/low path at base fee plus an assumed variable fee.
- Fees are reported as a **band**, never as a single APR.

**On-chain limits the keeper cannot break:**
- Only the whitelisted pool.
- The range must sit entirely below the active bin (one-sided bid), within a maximum bin count and within the vault's zone.
- A cap on the deployed share.
- Moves only between vault USDC, Lend and the vault's own position.
- A guardian can pause.

## 8. Backtester and screener

**Backtester.** It replays a pool's real price path (CoinGecko) and compares, on the same path:

| Strategy | Meaning |
|---|---|
| Reverie policy | park ↔ deploy as in §7 |
| Set-and-forget DLMM | same range, always placed, no Lend |
| Plain limit order | USDC waits at the zone midpoint, earns nothing |
| Lend only | never buys |

It reports for each strategy:
- whether and how much filled, and the average entry price
- fees (band) and Lend interest
- value at the end (marked at the end price) and maximum drawdown
- **missed-fill rate**
- number of keeper actions and rent and transaction costs

All assumptions sit next to the results:
- constant current Lend APY (no history is available)
- base-fee floor
- realistic devnet rent and fee costs, with the cost model shown

**Screener.** It covers BONK-USDC (the first vault), JUP-USDC, MET-USDC and PUMP-USDC. It also includes at least one rejected pool, such as TSLAx-USDC (about $4k TVL) or a dead pool, shown with the reason ("too thin to unwind", "mint authority active", "holder concentration"). The rejection is part of the product.

Mainnet snapshot on 2 Dec (one day, from Meteora/CoinGecko; to be rechecked by the backtest):

| Pool | Bin step / fee | TVL | 24h volume |
|---|---|---|---|
| BONK-USDC (`31p1hptj…W777`, created 1 May 2026) | 80 / 0.2% | ~$200k | ~$2.8M |
| JUP-USDC | 50 / 0.1% | ~$217k | ~$184k |
| MET-USDC | 20 / 0.2% | ~$1.05M | ~$466k |
| PUMP-USDC | 80 / 0.2% | ~$139k | ~$100k |

Note: BONK-USDC volume is very uneven (24h $2.8M, last hour $2.9k). The backtest decides the first vault. If JUP-USDC gives more crossings per dollar, we switch. The pool is config, not code.

## 9. Devnet demo (no money spent)

- Devnet only. **No mainnet funds.**
- A devnet DLMM pool we create: a mock long-tail token (labelled as mock) paired with Circle devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, the USDC devnet Jupiter Lend accepts).
- **Replay bot:** it swaps on the devnet pool to follow the real mainnet BONK-USDC price path from CoinGecko minute candles, scaled down. The vault sees a real price path, real fills and real devnet fees. Every page and the video say "simulated order flow replaying real CoinGecko price history".
- The economic evidence is the backtest on real mainnet history. Devnet proves the mechanics: deposit → park in Lend → deploy range → fill → reverse or hold → roll → in-kind withdraw.
- Devnet SOL (free) covers program deploy and rent.

## 10. Architecture

```
reverie-markets/
  programs/reverie_vault/   Anchor: vault, shares, caps, pause, Lend CPI, DLMM CPI, roll/withdraw queue
  packages/core/            TS: bin math, policy (§7), fee model, CoinGecko client + cache, backtester
  keeper/                   Node: runs the policy, sends vault instructions, logs every decision to JSON
  app/                      Next.js + Tailwind + shadcn: vault page, deposit/withdraw, scorecard, screener, backtest
  scripts/                  devnet setup: mock token, DLMM pool, seed liquidity, replay bot, fetch:cg
  data/cache/               timestamped CoinGecko responses for keyless judging
  tests/                    program tests (LiteSVM/bankrun) + core unit tests
```

| Tech | Why it is needed |
|---|---|
| Anchor program | Pooled money needs on-chain shares and limits the keeper cannot break |
| Meteora DLMM | Where the real fees come from |
| Jupiter Lend | The parking leg; the capital-efficiency gain |
| CoinGecko API | Screening, sizing, deploy rule, fee estimate, backtest |
| TypeScript keeper | Someone has to act; deterministic code, no LLM |
| Next.js | UI, plus server routes that keep the CoinGecko key off the client |
| JSON files | Enough for decision logs and cache; no database |

**Cut on purpose:** AI copilot, Python, Postgres, CoinGecko WebSocket, Pyth (withdrawals are in kind; deposits open only while the vault holds no token), timelocks, the covered-call side (Jupiter Lend has no long-tail markets to park the token in), multiple vaults, Blinks.

## 11. Vault program (first spec)

**Accounts**
- `Vault` (PDA `["vault", pool, nonce]`):
  - curator, guardian, keeper
  - USDC mint, token mint, share mint, DLMM pool
  - zone bounds in bins, max bins, max deployed bps, resting bps, deposit cap
  - paused flag, roll index, next roll time, queued withdraw shares
- Vault-owned token accounts: USDC, token, the Lend f-token. The DLMM position is owned by the vault PDA.
- `WithdrawRequest` (PDA `["wreq", vault, owner]`): shares queued, the roll it is queued for.

**Instructions**

| Group | Instructions |
|---|---|
| Admin | `init_vault`, `set_params` (curator), `set_paused` (guardian), `rotate_keeper` |
| User | `deposit` (only while the vault holds no token and no range is deployed; shares priced from USDC + Lend value, both exact on-chain), `request_withdraw`, `claim_withdraw` (in kind, after the roll) |
| Keeper | `park` (withdraw liquidity → USDC → Lend), `deploy` (Lend → USDC → one-sided range; the program checks the range is below the active bin, inside the zone, within the cap), `roll` (pull the range, settle queued withdrawals pro rata in kind, re-place the resting tranche), `claim_fees` |

**Permissionless safety:** if the keeper misses a roll by more than X hours, anyone can call `roll` with liquidity pulled back, so funds never get stuck.

**Highest risk: CPI from our program into DLMM** with a PDA owner. `lb_clmm` is closed source, but its IDL and the CPI account layouts for `add_liquidity2`, `remove_liquidity2` and `claim_fee2` are published. **Spike on 3–4 Dec.** If it fails by end of 4 Dec, the program keeps custody of shares, USDC and Lend, and releases a capped amount to a keeper-operated position. That fallback is labelled in the README and the app.

## 12. App pages

- `/`: what Reverie does, live vault state, "Data by CoinGecko API".
- `/vault/[id]`: deposit and withdraw; current state (parked / deployed / filled); `z` vs thresholds; the range drawn on the price chart; fees earned; the decision log (each keeper action with its inputs and transaction link).
- `/backtest/[pool]`: the four-strategy comparison with fee bands, missed fills, costs and the assumptions panel.
- `/screener`: candidate pools with pass/fail reasons.

## 13. Honesty rules (an entry is disqualified for fabricated results)

- No APY headline. Fees are shown as a band, with assumptions next to them.
- Every devnet number is labelled devnet, and every simulated swap is labelled simulated.
- Cached CoinGecko data is labelled with its fetch time.
- Losing pools and periods are shown, not hidden.
- Devnet only, unaudited. Said on every page.

## 14. Scope

**Must**
- CoinGecko client, cache and screener data for the 4–5 pools.
- Policy module and bin-crossing fee model, with unit tests on hand-computed cases.
- Backtester: four strategies, bands, missed fills, costs.
- Vault program: deposit, park, deploy, roll, in-kind withdraw, pause, keeper limits; tests.
- Devnet pool, replay bot and keeper running end to end.
- App: vault page, backtest page, screener.
- README a judge can run (keyless with the cache), architecture doc, 3-minute video.

**Should**
- Range sizing picked from σ (zone suggested by the policy, not only set by the curator).
- Permissionless late `roll`.
- Fee-band calibration: compare devnet realised fees against the model's prediction for the replayed path.

**Won't (this hackathon)**
- Covered-call / sell side, multiple vaults, Pyth NAV for deposits at any time, AI, timelocks, Blinks, mainnet.

## 15. Timeline

| Date | Work | Kill switch |
|---|---|---|
| 2 Dec | PRD, repo, scaffold | |
| 3–4 Dec | DLMM CPI spike with a PDA owner; devnet mock token + DLMM pool; Lend CPI; CoinGecko client + cache (public endpoints until the Analyst key arrives) | CPI not working by end of 4 Dec → keeper-operated position fallback |
| 5–6 Dec | Bin math, policy, fee model, backtester on BONK and JUP | No credible numbers by 6 Dec → freeze vault features, finish the backtester first |
| 7–9 Dec | Full vault program, keeper, replay bot; devnet end to end | Roll queue not working by 9 Dec → deposits and withdrawals only while fully parked |
| 10–11 Dec | App pages, screener, rejected-pool case | |
| 12 Dec | Feature freeze, tests green | |
| 13 Dec | README, ARCHITECTURE.md, clean-clone run, key-leak check | |
| 14 Dec | Record the video | |
| 15 Dec | Submit by midday UTC | |

## 16. Risks

| Risk | Effect | Plan |
|---|---|---|
| DLMM CPI with a PDA owner fails | No on-chain custody of the range | Fallback in §11, decided on 4 Dec |
| Fee model off | "The numbers must be right" fails | Bands, base-fee floor, calibrate on the devnet replay, show the error |
| Devnet DLMM or Lend misbehaves | Demo breaks | Small amounts; scripts to reset the pool; screen-record early (by 11 Dec) |
| Analyst key late | Megafilter, `/trades/range` and deep history blocked | Build on public endpoints; the key form closes 12 Dec, apply now |
| Policy loses to "just Lend" | Weak story | Show it. The product's value is knowing when to deploy, including "not now" |
| Scope creep | Late | The Won't list is fixed; new ideas go into §17 |

## 17. Later (not this hackathon)

Sell-side vaults once lending markets for long-tail tokens exist; Pyth NAV for deposits at any time; curator timelocks (the Morpho pattern); multiple pools per vault; mainnet after an audit.

## 18. References and provenance

- **gyro.fi** (Thetanuts): the reference for "a limit order that earns" on EVM, using one-sided Uniswap ranges, idle legs in Aave, and reporting against a plain limit order. Reverie is an independent Solana design: our own program, DLMM instead of Uniswap, Jupiter Lend instead of Aave, and a CoinGecko-driven deploy/park policy. It shares no code with gyro.fi.
- **Morpho Vault V2:** the curator, allocator and guardian role pattern (simplified here).
- **Bide** (the author's earlier Solana project): consulted as a design reference only, for Jupiter Lend CPI on devnet and the "agent may try, program decides" pattern. **No code is copied.** All code in this repository is written from 2 Dec 2026, during the hackathon.
- **Theory:** LP ranges as options (Lambert; Panoptic); loss-versus-rebalancing (Milionis et al.).
