# Reverie Markets: PRD

> **Historical planning document (2–3 Dec 2026), kept for the record.** Where it differs from `README.md`,
> the README is current. Since this was written: vaults became permissionless (any token, by mint);
> Pyth was dropped, so CoinGecko is the only price source for pricing and settlement; the keeper is the
> protocol's, never the vault creator's; and the app ships `/create`, `/vaults` and an SDK (`packages/sdk`).

**Options vaults for long-tail Solana tokens, priced from CoinGecko data, with collateral earning in Jupiter Lend.**

Status: draft v2, 2 Dec 2026. It replaces v1, the DLMM dip-buying vault; see §16 for why. Target: *Long Tail: a Coingecko API Hackathon on Solana*, Trading & Financial Markets track. Deadline 15 Dec 2026, 23:59 UTC. We plan to submit by midday UTC on 15 Dec.

---

## 1. One-line summary

**Any token can have an options market. Paste a mint, get an option-selling vault.**

Reverie is **permissionless** option-selling infrastructure for tokens that have no options market (decision, 3 Dec). Anyone creates a vault for any token by its mint address, choosing the product (cash-secured put, put credit spread or call credit spread) and a risk preset. Depositors put USDC in; it earns interest in Jupiter Lend the whole time; each epoch the vault sells one option series on that token. One protocol keeper (never the creator) opens every vault's series at the CoinGecko spot, with the ask from Black-Scholes on CoinGecko realised volatility, and settles in USDC at the CoinGecko hourly price at expiry. CoinGecko is the only price source on devnet; there is no Pyth. The program enforces parameter bounds and a minimum premium, the keeper only runs tokens that pass an eligibility policy, and every number shown says whether it is a model, devnet or simulated. Pitch: an automated, premium-earning alternative to a limit order.

## 2. The problem

- Long-tail tokens such as JUP, PUMP or BONK have no listed options. Holders and traders cannot sell volatility on them, and nobody quotes a fair price.
- Without an options market there is no implied volatility. The only pricing input is the token's own price history, and that is what CoinGecko has.
- USDC waiting to buy a dip earns nothing in a limit order. Jupiter Lend pays about 3.65% but never buys.

## 3. Users

- **Depositor (option seller):** holds $50 to $50k USDC. Wants income on waiting money and accepts a defined risk: buying the token at the strike (put), or paying out up to the spread width.
- **Buyer:** wants downside protection (buys a put) or a capped upside bet (buys a call spread) on a long-tail token. On devnet the only buyer is our own taker bot, labelled "simulated buyer".
- **Integrator:** reads the pricing engine output (vol, model price, Greeks) through the app's API routes.

## 4. Products

All products are European, weekly and cash-settled in USDC. Collateral is USDC in Jupiter Lend.

| Product | What the vault sells | Depositor wins if | Collateral per unit | Max loss per unit |
|---|---|---|---|---|
| Cash-secured put | Put at K | Price ends above K | K | K − premium |
| Put credit spread | Put at K1, buys put at K2 < K1 | Price ends above K1 | K1 − K2 | K1 − K2 − premium |
| Call credit spread | Call at K1, buys call at K2 > K1 | Price ends below K1 | K2 − K1 | K2 − K1 − premium |
| *Stretch:* covered call on SOL | Call at K, SOL collateral in Lend | Price ends below K | 1 SOL | the upside above K |

Example of a put credit spread: ETH at $2,600, sell the $2,500 put and buy the $2,400 put. The vault locks $100 per ETH and earns the difference between the two premiums. Above $2,500 it keeps everything; below $2,400 it loses $100 minus that premium, and no more.

**Spread exposure cap:** a spread vault sells at most 25% of its collateral's worth of max loss per week. A fully used spread can lose the whole vault in one bad week; the cap means it can't.

**Underlyings:**
- **JUP** is the first vault: long-tail, CoinGecko history back to 2024, and a sponsored Pyth devnet feed (updated irregularly, ~40 min stale on 3 Dec, so we post fresh Hermes updates).
- **SOL** is the reference token and the only covered-call candidate (WSOL in Lend works on devnet).
- **PUMP** is the stretch: its Pyth devnet feed is stale, so we would post updates ourselves.

## 5. How a vault works (one epoch)

1. **Open window.** Users deposit or withdraw USDC at the exact NAV: Lend fTokens × the Lend exchange price, read on-chain. The vault gets internal shares (no SPL share mint). All idle USDC sits in Lend.
2. **Open series (keeper).** The keeper reads Pyth spot (update ≤ 60 s old) and sets strikes from the vault's rule, e.g. put 10% below spot. It posts the ask: the premium per unit from the pricing engine (§6). The program checks:
   - spot is fresh and its confidence is within the cap
   - each strike is at least the vault's minimum distance from spot
   - the ask is at least the on-chain floor (bps of max loss)
   - quantity ≤ collateral ÷ max loss per unit (× 25% for spreads)
3. **Buy (anyone).** The buyer pays premium × quantity in USDC. The program deposits it into Lend and records a `BuyerPosition`.
4. **Settle (keeper, after expiry).** Expiry is on the hour. The keeper fetches the CoinGecko hourly price for that hour (`/coins/{id}/market_chart/range`) and posts it in micro-USD. The program stores it with the CoinGecko coin id and the hour, computes payout per unit and reserves it. Anyone can re-fetch the same CoinGecko hourly price later and check what the keeper posted. **Devnet decision (3 Dec):** this is a trusted settlement price, labelled as such; a verifiable oracle settles in a later phase (§17).
5. **Claim (buyer).** The payout is withdrawn from Lend to the buyer.
6. **Next epoch.** The window reopens. Premium and Lend interest stay in the vault and raise NAV per share.

Epochs are weekly (Friday 08:00 UTC) by design. The devnet demo uses short epochs (e.g. 1 hour), labelled as such.

## 6. CoinGecko's role (the pricing engine, not a widget)

CoinGecko has no implied vol, no Greeks and no options data. We compute them from what it does have. Every endpoint below was checked live with the Analyst key on 2 Dec.

| Job | Endpoint(s) | What we compute |
|---|---|---|
| Volatility | `/coins/{id}/ohlc/range` (hourly, 31 days per call), `/coins/{id}/market_chart/range` (hourly, 100 days per call, history from 2018) | Realised vol (7-day and 30-day close-to-close), Parkinson high/low vol, **vol cone** (today's vol vs its own history) |
| Spot and cross-check | `/simple/price` | Reference price; the app flags any gap with Pyth above a threshold |
| Intraday jumps | `/onchain/networks/solana/tokens/{addr}/ohlcv/{minute,hour}` | How often the token moves 10%+ in an hour (jump risk shown next to the model price) |
| Market sentiment | `/derivatives/underlyings` (funding rate, open interest; SOL, PUMP and others have perps) | Shown beside the quote as context. **Not** used in the price |
| Screener: liquidity | `/onchain/networks/solana/tokens/{addr}/pools`, `/coins/{id}/tickers?depth=true` | Max vault size; how hard the settlement price is to push |
| Screener: token risk | `/onchain/.../tokens/{addr}/info` (mint/freeze authority, honeypot flag, GT score), `top_holders`, `holders_chart` | Pass/fail with reasons. A rejected token is part of the product |

**Pricing rule (deterministic, one TypeScript module shared by the keeper and the app):**
- σ = max(RV7, RV30), from CoinGecko hourly closes, annualised.
- ask = Black-Scholes(spot, strike, time to expiry, σ, r = 0), for each leg of the series.
- The app shows the ask with delta, gamma, theta, vega, the chance of expiring in the money (N(−d2) for a put), the break-even price, max loss and return on collateral. Every one is labelled **"model: Black-Scholes at realised vol, not a market price"**.
- **Why the floor is ≥ 1.0× the model price:** in our illustrative history (`docs/PUT-VS-LIMIT.md`), a weekly put beat a plain limit order (0% while waiting) on all four tokens at 1.0× the model price (+2.7% to +25.3% a year), and lost on all four at 0.75×. The model price is roughly the break-even.

**Rules**
- CoinGecko prices, screens, sizes and **settles** (keeper-posted, auditable against CoinGecko history). Pyth gives the on-chain spot check when a series opens.
- The key is server-side only (`COINGECKO_API_KEY`, header `x-cg-pro-api-key`). It is never committed, logged or sent to the browser.
- Every screen with CoinGecko data shows **"Data by CoinGecko API"**.
- Judges without a key get timestamped cached responses in `data/cache/` (labelled as cached) and `pnpm fetch:cg` to refresh them.
- Not available, and stated in the app: implied vol, skew, an options chain, and 5-minute or 1-minute history (Enterprise only).

## 7. Solana integration

- **Anchor vault program** (`programs/reverie_vault`), our own code: shares, epochs, series, settlement, and the keeper's limits.
- **Jupiter Lend Earn** by CPI: all collateral and premium. Vault-PDA CPI is proven with USDC on devnet; WSOL works at wallet level on devnet.
- **Pyth** pull oracle (`PriceUpdateV2`, receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`). Devnet sponsored feeds checked on 2 Dec:

| Feed | Devnet account | Age when checked |
|---|---|---|
| SOL/USD | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` | 33 s |
| JUP/USD | `7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5` | 387 s (2,221–2,601 s on 3 Dec) |
| BONK/USD | `DBE3N8uNjhKPRHfANdwGvCZghWXyLPdqdSbEW2XFwBiX` | ~15 days (stale) |
| PUMP/USD | `HMm3GPbdnqGwbkTnUUqCFsH8AMHDdEC3Lg8gcPD3HJSH` | ~15 days (stale) |
| MET/USD | `ApN7pa6MH2WmuZFXwi5PxMb4bSwRLDthbVSuWaiSMWyR` | ~68 days (stale) |

  Stale feeds can still settle: anyone can post a fresh update from Hermes through the receiver, which costs only devnet SOL. Helius is our RPC, not an oracle.
- **Wallet flows:** deposit, withdraw and buy, signed in Phantom or Solflare.

## 8. Vault program (as built, 3 Dec)

**Units:** prices are micro-USD (USDC base units) per **contract**; a contract is 10^`lot_exp` tokens (a vault parameter, so BONK-sized prices keep precision). Shares are internal and priced in Jupiter Lend fTokens.

**Accounts**

| Account | Seeds | Holds |
|---|---|---|
| `Vault` | `["vault", Pyth feed id, product, nonce]` | curator, keeper; USDC mint, fToken mint and Lend `lending` account (pinned at init); Pyth feed id; CoinGecko coin id; product; lot_exp; min OTM bps; ask floor bps; max confidence bps; max Pyth age; spread cap bps; sale window; max epoch; live; paused; epoch; total shares; tracked fToken balance; escrow owed. Parameters are fixed at init (a new vault means new parameters) |
| `UserShares` | `["shares", vault, owner]` | shares |
| `Series` | `["series", vault, epoch]` | K1, K2 (0 = none), Pyth spot at open, sale end, expiry, ask, max qty, sold, settle price, payout per contract, settled |
| `BuyerPosition` | `["pos", series, buyer]` | qty, claimed |
| escrow token account | `["escrow", vault]` | USDC owed to buyers of settled series |

**Instructions**

| Who | Instruction | Checks |
|---|---|---|
| Curator | `init_vault`, `set_paused`, `rotate_keeper` | Lend market must match the USDC and fToken mints |
| Anyone | `deposit` | vault Open, not paused; first deposit ≥ 1 USDC; 1,000 shares locked forever on the first deposit |
| Anyone | `withdraw` | vault Open (allowed while paused) |
| Keeper | `open_series` | Pyth: owner, feed, Full, age, confidence; expiry on the hour, within max epoch; strike distance from spot; ask ≥ floor and < collateral; qty ≤ capacity (value at Lend's stored price, rounded down; × spread cap for spreads) |
| Anyone | `buy` | during the sale window only (the ask is fixed, so it must not stay open while spot moves); qty ≤ remaining |
| Keeper | `settle` | after expiry; CoinGecko price for the expiry hour; rejected if 0 or more than 10× from spot at open (a unit-error guard); payout moves from Lend into escrow; vault reopens |
| Buyer | `claim` | settled, not claimed (allowed while paused) |

**Settlement per contract:**
- put: max(K − S, 0)
- put spread: min(max(K1 − S, 0), K1 − K2)
- call spread: min(max(S − K1, 0), K2 − K1)

Rounding always goes against the actor: shares and withdrawals round down; the strike-distance and ask-floor bounds round to the strict side; the vault value used for capacity rounds down.

**Safety**
- Shares are priced on a tracked fToken balance, so fTokens sent straight to the vault do not move the share price (tested).
- Deposits and withdrawals only while no series is live, so nobody can enter just before a known outcome.
- If the keeper misses `open_series`, the vault stays Open and funds are never stuck. If it misses `settle`, the curator rotates the keeper to itself and settles: **liveness depends on the curator.**
- Payouts sit in a separate escrow account from settle until claimed, so share-holder assets and buyer money never mix.
- **Trust assumptions:** the keeper picks strikes and the ask (the program only bounds them), and posts the CoinGecko settlement price. Both are stated in the README and the app.

**Cut on purpose (3 Dec, with Fable):** guardian role (the curator pauses), `set_params` (parameters fixed at init), deposit cap (capacity already bounds risk), a curator settle fallback (the curator can already rotate the keeper).

## 9. Devnet demo (no money spent)

- Devnet only, Circle devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`).
- A JUP put vault and a JUP call-spread vault, with short epochs.
- The **taker bot** buys each series at the posted ask, so premium flows on devnet. All of it is our own devnet USDC moving between our own wallets, labelled "simulated buyer (our bot)". **No yield number in the app comes from devnet premiums.**
- Settlement uses the CoinGecko JUP price at expiry, posted by the keeper and labelled "settled on CoinGecko price, posted by keeper". Strikes use the real Pyth devnet JUP feed at open.

## 10. Architecture

```
reverie-markets/
  programs/reverie_vault/   Anchor: vaults, shares, epochs, series, Pyth spot check, CoinGecko settle, Lend CPI
  packages/core/            TS: CoinGecko client + cache, pricing engine (vol, Black-Scholes, Greeks), screener
  keeper/                   Node: opens series each epoch, posts asks, settles; logs every decision to JSON
  app/                      Next.js + Tailwind + shadcn: vault pages, pricing page, screener
  scripts/                  devnet setup, taker bot, fetch:cg, spikes
  data/cache/               timestamped CoinGecko responses for keyless judging
  tests/                    program tests (LiteSVM) + core unit tests
```

**Cut on purpose:**
- Meteora DLMM (§16), the DLMM backtester, the replay bot
- auctions, RFQ signatures, physical settlement, multiple expiries, iron condors (later: two spreads)
- BONK (wicks in pool data, stale devnet feed)
- AI, Python, Postgres, CoinGecko WebSocket, timelocks, Blinks, mainnet

## 11. App pages

- `/`: what Reverie does, live vaults, "Data by CoinGecko API".
- `/vault/[id]`: deposit and withdraw; the current series (strikes, ask, expiry); payoff diagram; Greeks and the chance of expiring in the money; epoch history with settle prices and transaction links.
- `/price/[token]`: the pricing engine's workings. Realised vol and vol cone, model prices across strikes, jump frequency, funding and open interest, the CoinGecko vs Pyth price.
- `/screener`: candidate tokens with pass/fail reasons.
- `/evidence`: the illustrative put-vs-limit comparison and the DLMM results that led to the pivot.

## 12. Honesty rules (an entry is disqualified for fabricated results)

- No APY headline. Model numbers are labelled as model; devnet as devnet; bot purchases as simulated.
- Cached CoinGecko data shows its fetch time.
- Losing cases are shown: crash weeks, and the put losing to a limit order on average.
- Devnet only, unaudited. Said on every page.

## 13. Scope

**Must**
- Pricing engine with unit tests on hand-computed Black-Scholes cases; screener data for JUP, SOL, PUMP plus one rejected token.
- Program: vaults, shares, Lend CPI, `open_series` (Pyth spot check), `buy`, `settle` (CoinGecko price, keeper-posted), `claim`, pause, keeper limits; LiteSVM tests including full-loss and rounding cases.
- Products: cash-secured put, put credit spread, call credit spread.
- Keeper + taker bot running devnet epochs end to end, with explorer links.
- App: vault page, pricing page, screener.
- README a judge can run (keyless with the cache), architecture doc, 3-minute video.

**Should**
- Covered call on SOL (WSOL collateral in Lend).
- PUMP vault, posting its own Pyth updates.

**Won't (this hackathon)**
- DLMM, auctions/RFQ, physical settlement, multiple expiries, AI, mainnet.

## 14. Timeline

| Date | Work | Kill switch |
|---|---|---|
| 2 Dec | Pivot decided; PRD v2; Pyth devnet + WSOL Lend checks; illustrative put vs limit | |
| 3 Dec | Pyth `PriceUpdateV2` read spike inside our program (JUP feed); pricing engine in core | Pyth read not working by end of 4 Dec → a keeper-posted price account behind the same checks, labelled "trusted devnet oracle" |
| 4 Dec | Pricing engine + Greeks + screener; `fetch:cg` for JUP, SOL, PUMP (done 3 Dec, plus BONK, MET, TSLAx) | |
| 5–6 Dec | Program: vault, shares, Lend accounting, `open_series`, `buy` (done 3 Dec) | |
| 7–8 Dec | `settle`, `claim`, guards; LiteSVM tests (done 3 Dec: 14 tests, all three products) | Settlement not solid by 8 Dec → put only, spreads cut |
| 9 Dec | Keeper + taker bot; devnet epochs end to end | |
| 10–11 Dec | App pages | |
| 12 Dec | Feature freeze, tests green | |
| 13 Dec | README, ARCHITECTURE.md, clean-clone run, key-leak check | |
| 14 Dec | Record the video | |
| 15 Dec | Submit by midday UTC | |

## 15. Risks

| Risk | Effect | Plan |
|---|---|---|
| Pyth read fails in our program | No spot check at open | Trusted-oracle fallback (§14), labelled |
| Keeper posts a wrong settlement price | Buyers or depositors paid wrongly | Devnet only; the CoinGecko coin id and hour are stored, so anyone can re-fetch and check; stated in the README as a trust assumption; a verifiable oracle in a later phase |
| Model under-prices tail risk | Depositors underpaid | σ = max(RV7, RV30); floor ≥ 1.0× model; jump frequency shown; history in `/evidence` |
| No real buyers | Premium is ours on devnet | Labelled simulated; buyer demand listed under limits |
| Keeper posts a bad ask | Depositors underpaid | On-chain floor and strike-distance checks; the trust assumption is stated |
| Spread loses the vault in one week | Total loss | 25% weekly exposure cap |
| Lend withdraw liquidity short | Claim delayed | Pull-based, retriable `claim` / `withdraw` |
| Scope creep | Late | The Won't list is fixed; new ideas go to §17 |

## 16. Why we pivoted from DLMM

v1 was a USDC vault that parked in Jupiter Lend and placed a one-sided Meteora DLMM range below price. The DLMM CPI with a PDA owner worked on devnet (`docs/SPIKE-2026-12-02.md`). Both pre-registered backtests (`docs/BACKTEST-v1.md`, `docs/BACKTEST-v2.md`) showed the vault beat a plain DLMM range by only $5–20 per $10k per 4 weeks, and still lost to "Lend only" in the median case. The economics were too thin. That code stays in the repo as history; it is not part of the product.

## 17. Later (not this hackathon)

Verifiable settlement (Pyth at expiry, or a CoinGecko price signed by an oracle network such as Switchboard); real buyers through RFQ with market makers; iron condors; multiple expiries; covered calls on more tokens once Lend lists them; curator timelocks; mainnet after an audit.

## 18. References and provenance

- **DeFi option vaults** (Ribbon, Thetanuts, Friktion): the weekly-epoch pooled vault pattern. Reverie targets tokens with no options market and prices them from CoinGecko realised vol, not implied vol.
- **Morpho Vault V2:** the curator, keeper and guardian role pattern (simplified here).
- **The author's earlier Solana project:** a design reference only, for Jupiter Lend CPI on devnet. **No code is copied.** All code in this repository was written from 2 Dec 2026, during the hackathon.
- **Theory:** Black-Scholes; Parkinson (1980) high/low volatility.
