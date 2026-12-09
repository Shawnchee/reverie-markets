# Agent handoff: Reverie Markets

> **Historical planning document (2–3 Dec 2026), kept for the record.** Where it differs from `README.md`,
> the README is current. Since this was written: vaults became permissionless (any token, by mint);
> Pyth was dropped, so CoinGecko is the only price source for pricing and settlement; the keeper is the
> protocol's, never the vault creator's; and the app ships `/create`, `/vaults` and an SDK (`packages/sdk`).

You are picking up a solo hackathon build. Read this, then `PRD.md` (the source of truth for scope). Today is 2 or 3 Dec 2026. Hard deadline 15 Dec 2026, 23:59 UTC; target submission by midday 15 Dec.

## 1. What we're building (30 seconds)

Options vaults for long-tail Solana tokens that have no options market.

- A depositor puts USDC in a vault that sells one weekly European option series: a cash-secured put, a put credit spread or a call credit spread. A covered call on SOL is a stretch.
- All collateral and premium sit in **Jupiter Lend Earn** the whole time.
- The **pricing engine** runs Black-Scholes on **CoinGecko** realised vol and posts the ask. The program enforces a floor.
- Settles in USDC at the **CoinGecko price at expiry**, posted by the keeper (devnet decision, 3 Dec; trusted, labelled; a verifiable oracle later). **Pyth** checks spot when a series opens.
- **Pivoted on 2 Dec from a DLMM dip-buying vault** (PRD §16). Meteora DLMM is no longer in the product.

Hackathon: "Long Tail: a Coingecko API Hackathon on Solana" (Superteam Earn), Trading & Financial Markets track. Judges look at:
- usefulness
- CoinGecko data driving the product
- runs end to end from the README
- meaningful Solana use
- design and demo

Track lens: **"are the numbers right, and is the risk handled?"**

## 2. Hard rules (do not break)

1. **Devnet only. The user will not spend any money.** Devnet SOL from the faucet only. Read-only mainnet queries (prices, accounts) are fine.
2. **Clean rebuild.** All code is written fresh in this repo. The author's earlier Solana project (local path in private notes) may be read for design ideas only. **Never copy code from it, and never write its name in this repo.**
3. **Secrets.** `COINGECKO_API_KEY` and `SOLANA_RPC_URL` (Helius, contains a key) live in `.env` (gitignored).
   - CoinGecko key: server-side only, header `x-cg-pro-api-key`. Never log it, never put it in `NEXT_PUBLIC_*`, never commit it.
   - Keypairs go in `keys/` (gitignored).
   - Check `git diff --cached` before every commit. Leaked keys disqualify the entry.
4. **No fabricated numbers.**
   - Model prices are labelled "model: Black-Scholes at realised vol". Devnet numbers are labelled devnet; taker-bot buys are labelled "simulated buyer (our bot)".
   - No APY headline. Show losing cases (see `docs/PUT-VS-LIMIT.md`).
5. **Attribution:** "Data by CoinGecko API" wherever CoinGecko data appears.
6. **Git:** small commits scoped by subsystem. **No Claude co-author trailer and no "Generated with Claude Code" line, ever.** The user has asked for commits and pushes to the private GitHub repo as work lands.
7. **Planning:** for design or scope decisions, consult **Fable 5.2** (`model: "fable"` subagent, advise only).
8. **Communication:** short, plain, honest first; tables for comparisons.

## 3. Verified facts (don't re-research)

| Thing | Value |
|---|---|
| Program | `programs/reverie_vault`, id `4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4`. Anchor 1.2.1. Build with `pnpm build:program` (`anchor build --arch v0`; devnet rejects SBPF v3). After changing `idls/*.json`, run `cargo clean -p reverie_vault` (`declare_program!` doesn't track IDL changes). Currently holds the old spike instructions (DLMM + Lend); to be rewritten per PRD §8 |
| Jupiter Lend devnet | Lending `7tjE28izRUjzmxC1QNXnNwcc4N82CNYCexf3k8mw67s3`, Liquidity `5uDkCoM96pwGYhAUucvCzLfm5UcjVRuxz6gH81RnRBmL`. Markets: USDC, EURC, WSOL (+1 unidentified). The vault PDA's USDC deposit/withdraw by CPI is proven. WSOL deposit/withdraw is proven at wallet level (`scripts/src/spike-lend-sol.ts`). `idls/lending.json` has `liquidity_program` patched to writable. Withdraw slightly less than deposited (rounding) |
| Jupiter Lend mainnet | Earn: USDC 3.65%, WSOL 3.01%, plus stablecoins only (2 Dec, `https://lite-api.jup.ag/lend/v1/earn/tokens`). No JUP, BONK, PUMP or MET |
| Pyth on devnet | Receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` and push oracle `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT` are deployed. Feed account = PDA of the push oracle with seeds [u16 shard 0 LE, feed id]. SOL `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (fresh), JUP `7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5` (37–43 min old on 3 Dec, not updated in between: too stale for the 60 s rule, so post our own Hermes update). BONK, PUMP and MET are stale (15–68 days): post our own Hermes update to use them. Feed ids: SOL `ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d`, JUP `0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996`, PUMP `7a01fca212788bba7c5bf8c9efd576a8a722f070d2c17596ff7bb609b8d5c3b9` (Hermes `/v2/price_feeds`) |
| CoinGecko (Analyst, 500 rpm, 500k/mo) | No options, IV or Greeks. Works: `/coins/{id}/ohlc/range` hourly (31 days per call), `/market_chart/range` hourly (100 days per call, from 2018), `/simple/price`, `/derivatives/underlyings` (funding, OI), onchain token OHLCV minute/hour, token `info`, `top_holders`, `holders_chart`, token pools, `/coins/{id}/tickers?depth=true`. 5m/1m history is Enterprise only. Coin ids: `solana`, `jupiter-exchange-solana`, `pump-fun`, `bonk` |
| Devnet USDC | Circle `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |
| Wallets (`keys/`) | deployer `CGyVRs7v…uXu9v` (~5 SOL, ~35 USDC), keeper `CNhT3Sc2…oBLH`, demo-user, replay-bot (reuse it as the taker bot) |

## 4. Code that exists

- `packages/core`: CoinGecko client (cache, retry, keyless fallback), `pools.ts`, `candles.ts`.
  - **Old DLMM work, kept as history only:** `bins.ts`, `policy.ts`, `binsim.ts`, `backtest/*`.
  - Reuse: the client, `hourlyCloses`, `realisedVol`.
- `scripts`:
  - `fetch-cg.ts` (pool data)
  - `backtest*.ts` (DLMM history)
  - `put-sim.ts`, `put-vs-limit.ts` (illustrative)
  - `spike-*.ts`
- `docs`: `SPIKE-2026-12-02.md`, `BACKTEST-v1.md`, `BACKTEST-v2.md`, `PUT-VS-LIMIT.md`.

## 4b. Status at end of 2 Dec (last commit `be27bd1`, all pushed to the private GitHub repo `Shawnchee/reverie-markets`)

- Pivot decided and written: PRD v2 (options vaults), this handoff.
- Proven on devnet: vault-PDA Lend CPI (USDC); WSOL Lend deposit/withdraw (wallet level); Pyth SOL and JUP feeds fresh.
- Evidence written: `docs/PUT-VS-LIMIT.md`. A limit order earns 0% while waiting. At the full model premium (1.0×), a weekly put 10% below price beat it on all four tokens (+2.7% to +25.3% a year); at 0.75× it lost on all four. A 10%/20% put spread (25% at risk) did better than the put on SOL at 1.0× and worse everywhere at 0.75×. Illustrative, not pre-registered; modelled premium.
- The user decided: **no backtest** for the options product; CoinGecko = pricing engine + screener; on-chain premium floor ≥ 1.0× model.
- Not started: Pyth read in the program, pricing engine, new program instructions, keeper, taker bot, app.

## 4c. Status on 3 Dec

- **Pyth read in the program: done** (`docs/SPIKE-2026-12-03.md`). `check_price` uses `pyth-solana-receiver-sdk` 2.0.0 (builds with Anchor 1.2.1); owner, discriminator, feed id, Full, age and confidence checks proven on devnet, with each rejection case. Program upgraded on devnet. Kill switch not needed.
- **Finding:** the sponsored JUP devnet feed was ~40 min stale. The keeper and settlers must post a fresh Hermes update in the same transaction (9 Dec work).
- **Pricing engine: done** in `packages/core/src/pricing/`: close-to-close and Parkinson vol, `pricingSigma` = max(RV7, RV30), vol cone, Black-Scholes call/put with delta, gamma, vega, theta, rho, N(d2)/N(−d2), and `quoteSeries` for put, put spread, call spread with `payoutAtExpiry`. 19 tests: hand-computed ATM case, Hull's published examples, put-call parity, finite-difference Greeks, Monte Carlo check.
- **CoinGecko coin fetch: done.** `pnpm fetch:cg` (needs the key) writes `data/cache/coins/<sym>/` for SOL, JUP, PUMP, BONK, MET, TSLAx: 365 days hourly prices, 30 days hourly OHLC, CEX ±2% depth, on-chain pools, token info (56 calls). The old DLMM pool fetch is now `fetch:pools`.
- **Screener: done.** `pnpm screen` (keyless, reads the cache) writes `data/screener.json` and `docs/SCREENER.md`. Thresholds are in `SCREEN_POLICY`, labelled as our policy; reviewed with Fable. Result: SOL, JUP, PUMP, BONK, MET pass; **TSLAx fails** (mint and freeze authority; 9.3× variance per hour in US equity hours vs 1.7–1.9× for crypto). Vault cap = 5% of CEX ±2% depth as underlying notional (JUP ≈ $364k puts). Out-of-sample model check (10% weekly move): JUP model 23.8% vs 17.3% happened; BONK 23.4% vs 26.1%, the closest to under-priced, just under the 3-point warning line (not tuned).
- **Data caveats:** CoinGecko gives no trust score on tickers (null), so depth is not trust-filtered; honeypot flag is "unknown" for all (shown as a warning, never a pass); depth is one snapshot.
- **Fixed:** `packages/core` `pnpm test` skipped root-level test files; now runs all 63.
- **Pyth feed ids** for BONK, MET, TSLAx added from Hermes (BONK and MET do have feeds).
- **Decision (user, 3 Dec): settlement uses the CoinGecko hourly price at expiry, posted by the keeper.** Devnet only; a trusted price, labelled; the coin id and hour are stored so anyone can re-check it. Pyth stays for the spot check in `open_series`. Pyth or Switchboard settlement is a later phase. PRD §1, §5, §6, §8, §9, §13, §15, §17 updated.

## 4d. Program rewrite (3 Dec, ahead of plan)

- `programs/reverie_vault` rewritten per PRD §8 (now "as built"): `init_vault`, `deposit`, `withdraw`, `open_series`, `buy`, `settle`, `claim`, `set_paused`, `rotate_keeper`, plus `check_price` (Pyth proof). Pure arithmetic in `src/math.rs` with 10 unit tests. DLMM code removed from the program.
- Design reviewed by Fable. Changes from my first plan: a **sale window** on `buy` (a fixed ask open until expiry was a free option for buyers), separate escrow account, 1,000 dead shares, 10× settle sanity, expiry on the hour; cut the guardian, `set_params`, deposit cap and curator settle fallback.
- **Tests:** `tests/program` (own crate, Rust 1.97.1 because litesvm 0.18 needs it; the program still builds on the repo's 1.89). LiteSVM runs the real Jupiter Lend and Liquidity programs from a devnet snapshot (`pnpm fixtures`: accounts committed, program binaries gitignored and re-dumped). 14 tests: full epochs for put (worthless and in the money), put spread (loss capped), call spread, unsold series, two epochs with unclaimed escrow, all open/buy/settle guards, pause, rounding over several depositors, fToken donation. Run: `pnpm build:program && pnpm fixtures && pnpm test:program`.
- `idls/lending.json`: `redeem` also needs `liquidity_program` writable on devnet.
- **Not done:** the rewrite is **not yet deployed** to devnet (devnet still runs the 3 Dec Pyth build). The old spike scripts (`spike-lend.ts`, `spike-dlmm.ts`, `spike-guard.ts`) call instructions that no longer exist; they are history. Deploy with the keeper work.

## 4e. Devnet now needs SBPFv3 (3 Dec)

- **Cause:** feature gate SIMD-0500, `disable_sbpf_v0_v1_v2_deployment` (`B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g`), activated on devnet at slot 528768000 (epoch 1224). Since then devnet rejects v0, v1 and v2 deployments. The loader error is "Detected sbpf_version required by the executable which are not enabled"; the CLI shows only "invalid account data for instruction". Already-deployed programs still run.
- **Why it was hard to spot:** solana-cli 3.1.10 doesn't know this gate, and lists SBPFv3 under an older id that shows as inactive. In fact SBPFv3 has been active on devnet since slot 461808000 (`5cC3foj77CWun58pC51ebHFUWavHWKarWyR5UUik7dnC`). Read feature accounts straight from chain rather than trusting `feature status`.
- **Also active since 2 Dec:** `loader_v3_set_program_data_to_elf_length`. Upgrades shrink program data to the ELF size, and `program extend` fails.
- **How to deploy:** run `pnpm deploy:program`. It builds with `cargo build-sbf --tools-version v1.54 --arch v3` and deploys with the Agave 4.4.2 CLI from `~/.cache/reverie/agave-4.4.2/bin` (override with `AGAVE_BIN`). solana-cli 3.1.x rejects v3 ELFs. `pnpm build:program` (v0) still produces the IDL and the binary the LiteSVM tests load; the 14 tests also pass against the v3 binary.
- **Deployed:** 3 Dec, slot 528974708, tx `5RJJTH2G…`. This is the CoinGecko-at-open rewrite.
- **Full epoch on devnet (3 Dec):** demo vault `A8tDvZuKZqm92ee74oCuzCmyXwg532D5XmDWw2hXQKAz` (JUP put, nonce 2), transaction ids in `data/devnet.json` under `epoch.*`.
  - CoinGecko spot $0.220026; strike $0.217825; σ 105.3%; ask $0.000173 (the model price); the bot bought 10.
  - Settled at CoinGecko 10:00 UTC $0.213310 (in the money): payout $0.004515 per contract.
  - Depositor put in 10 USDC and withdrew 9.955572, a loss of $0.044. Bot ended with 3.04342 USDC.
  - CoinGecko's 10:00 hourly point appeared about 32 minutes late. The keeper must retry settle for up to about 45 minutes.
- **Old demo vault (nonce 1):** made with the old layout, its 20 test USDC is unreadable. The demo vault is nonce 2.
- **Mainnet:** if SIMD-0500 reaches mainnet, the same v3 build path applies.
- **Localnet fallback:** `scripts/local-validator.sh` plus `RPC_URL_OVERRIDE=http://127.0.0.1:8899 pnpm vault <cmd>` / `pnpm keeper` (the localnet run was proven on the old `pnpm epoch` script).

## 4f. Permissionless pivot (3 Dec, evening)

- **Decision (user):** anyone creates a vault on any token by its mint. CoinGecko is the only price source (spot at open, vol, settlement); Pyth is removed. One protocol keeper, never the creator. Pitch: "Any token can have an options market. Paste a mint, get an option-selling vault." (README).
- **Program (`54b1adc`, `c449a1a`):** `Config` PDA {admin, usdc_mint, keeper}; `init_config` only by the hard-coded `ADMIN` (deployer); `set_keeper` (admin). Vault seeds `["vault", underlying_mint, product, nonce]`; the mint is an identifier only. Creator has no powers; `set_paused` is admin-only. Bounds: OTM ≥ 1%, floor ≥ 5 bps, sale window 5–60 min, epoch ≤ 8 days, coin id non-empty. 17 LiteSVM tests.
- **Off-chain policy (`packages/core/src/vaults.ts`):** eligibility (market cap ≥ $10M, 24h volume ≥ $1M, ≥ 30 days hourly), lot size (contract ≥ $0.10), presets `demo` (1% OTM) / `wide` (3%), strikes, capacity. The keeper refuses a vault whose coin id ≠ CoinGecko's mint lookup, whose lot size is off, or whose token fails eligibility; serves at most 10.
- **Client:** `scripts/src/protocol.ts` (all vault actions), `pnpm vault <init-config|create <mint> [product] [preset] [nonce] [--as <key>]|list|status|deposit|withdraw>`, `pnpm keeper` (every vault). `pnpm epoch` is gone.
- **Devnet (Fable reviewed the design):** program upgraded in place (old nonce-2 vault emptied first: 7 in, 6.992100 out). Config created. Vaults: MET put `ACmB9FK598G8p7HxemCp9YJoD7ngNTdEB2SLihEwJMbX` (created by the deployer), JUP put spread `Ar1Fgjbd2Rfx55DD92J6kKG6m8d9dqhGFbQYPufk8Jdw` (created by the bot wallet, to show a non-admin creator).
- **Old-vault keeper run (before the pivot):** epoch 1 OTM (CoinGecko 16:00 $0.226202 vs K $0.223949), epoch 2 ITM (17:00 $0.223858 vs K $0.224904, bot claimed $0.01046). Settles landed 32 minutes after expiry both times.
- **Next:** the app (create-vault flow: paste a mint → eligibility checks → preset → create; vault list; deposit; series history with explorer links).

## 5. Next jobs (PRD §14)

1. **3 Dec:** in the program, read a Pyth `PriceUpdateV2` account. Check:
   - owner = receiver
   - feed id
   - verification level Full
   - age
   - confidence

   Prove it on the JUP devnet feed. If the `pyth-solana-receiver-sdk` crate doesn't build with Anchor 1.2.1, parse the account by hand after the owner check. Kill switch at end of 4 Dec: a trusted keeper-posted price account, labelled.
2. **3–4 Dec:** `packages/core/src/pricing/`:
   - realised vol (7/30-day), Parkinson, vol cone
   - Black-Scholes put/call, Greeks, N(−d2)
   - unit tests on hand-computed cases
   - CoinGecko coin-level fetch for JUP, SOL, PUMP
   - screener
3. **5–8 Dec:** program per PRD §8; LiteSVM tests.
4. **9 Dec:** keeper + taker bot, devnet epochs end to end.
5. **10–11 Dec:** app. **12:** freeze. **13:** docs. **14:** video. **15:** submit.

## 6. Done means

- A judge can clone, `pnpm install`, and see the pricing engine and app keyless from cached data, or live with their own key.
- Devnet epochs end to end: deposit → open series → buy → settle (Pyth) → claim → withdraw, with explorer links.
- The README has an honest provenance section, the CoinGecko role, the trust assumptions (keeper sets the ask; bot buyers on devnet) and limits.
- A 3-minute video. Program and core tests pass.
