# Reverie Markets

**Any token can have an options market. Paste a mint, get an option-selling vault.**

Reverie is **permissionless** options infrastructure on Solana. Anyone picks a token by its mint
address, chooses a product and a risk preset, and gets a vault. Depositors put USDC in, and it earns
interest in Jupiter Lend. Every epoch, the vault sells one cash-settled option series on that token,
priced from CoinGecko data. It's an automated alternative to a limit order: you earn a premium to
wait for your price, instead of earning nothing.

> Devnet only. A hackathon build for *Long Tail: a CoinGecko API Hackathon on Solana*.
> Buyers on devnet are our own bot, labelled **simulated buyer**. No yield figure here comes from
> devnet premiums. Data by CoinGecko API.

## How it works

```
anyone ──create vault(mint, product, preset)──► Vault PDA  [mint, product, nonce]
                                                   │
depositors ──USDC──► vault ──► Jupiter Lend (earns interest the whole time)
                                                   │
protocol keeper, every epoch:
  open    CoinGecko spot → strike (preset % from spot) → ask = max(Black-Scholes model, floor)
  buyers  pay the ask during the sale window (premium goes into Lend too)
  settle  CoinGecko hourly price at expiry → payout per contract → escrow → buyers claim
```

| Product | Vault sells | Depositors keep the premium if | Most they can lose per contract |
|---|---|---|---|
| `put` | a cash-secured put | the price at expiry is above the strike | the strike, minus the premium |
| `putSpread` | a put credit spread | the price at expiry is above the upper strike | the spread width, minus the premium |
| `callSpread` | a call credit spread | the price at expiry is below the lower strike | the spread width, minus the premium |

Depositors can lose money. On 3 Dec, the first full devnet epoch ended in the money: the depositor
put in 10 USDC and withdrew 9.955572. Every epoch's transactions are listed in `data/devnet.json` and
`data/keeper-log.jsonl`.

## Permissionless, with guard rails

| Who | Can do | Cannot do |
|---|---|---|
| **Anyone (vault creator)** | create a vault on any token mint; pick the product and a preset (`demo` 1% from spot, `wide` 3%) | open, price, settle or pause the vault; set parameters outside the program's bounds |
| **Protocol keeper** (one key, run by us) | open and settle series for every vault it serves | change a vault's parameters |
| **Protocol admin** | replace the keeper; pause a vault | touch deposits; block withdrawals or claims |

- **On chain, every vault must stay within:**
  - strike at least 1% from spot
  - ask at least 5 bps of collateral
  - sale window 5–60 minutes (a stale ask can't stay on sale while the price moves)
  - epoch of 8 days or less
  - settlement price within 10× of the spot at open (a unit-error guard)
- **Off chain:** the keeper runs a vault only if all of these hold:
  - CoinGecko's lookup of the mint matches the coin id stored in the vault
  - the contract size suits the token's price
  - the token passes the eligibility policy: market cap ≥ $10M, 24h volume ≥ $1M, and ≥ 30 days of hourly history

  These are our policy choices, set in `packages/core/src/vaults.ts`. The keeper serves at most 10 vaults.
- **Never the creator as keeper.** If creators ran their own vaults, a creator could buy options
  and post a fake settlement price.

## CoinGecko's role

CoinGecko is the only price source.

| Use | Endpoint |
|---|---|
| Resolve a mint to a coin (vault creation, keeper checks) | `/coins/solana/contract/{mint}` |
| Spot price at open (refused if more than 5 minutes old) | `/simple/price` |
| Realised volatility (σ = max(RV7, RV30), Black-Scholes) | `/coins/{id}/market_chart/range` hourly |
| Settlement: the hourly price at expiry | `/coins/{id}/market_chart/range` hourly |
| Token screener and backtests | coin, tickers, on-chain endpoints (`packages/core/src/coingecko`) |

The program stores each vault's coin id and the expiry hour, so anyone can re-fetch the same
CoinGecko point and check what the keeper posted. CoinGecko's hourly point has appeared about 32
minutes after the hour, so the keeper retries settle every minute.

## Trust assumptions and limits (read these)

- **Keeper-posted prices.** Settlement is the CoinGecko price, posted by our keeper. It is a trusted
  price, not an on-chain oracle. A verifiable oracle is a later phase.
- **The keeper picks strikes and the ask.** The program only bounds them.
- **Liveness.** If the keeper misses a settle, withdrawals stay blocked until the admin replaces the
  keeper. If CoinGecko never publishes the expiry hour, a person has to step in.
- **Thin tokens.** A thin token's CoinGecko price can be pushed at the expiry hour. The
  eligibility policy is the only defence.
- **Demand is unproven.** On devnet, every buyer is our bot.
- **Single keys.** The admin, the keeper and the program upgrade authority are each one key. There is no audit.
- **Devnet demo epochs last 1 hour**, so the premiums are tiny. Weekly epochs are the design.

## Run it

```bash
pnpm install
pnpm test:program          # LiteSVM tests against the real Jupiter Lend programs (pnpm build:program && pnpm fixtures first)
pnpm --filter @reverie/core test

# devnet (needs keys/ and COINGECKO_API_KEY in .env; the key stays server-side)
pnpm vault create METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL put demo   # a Meteora (MET) put vault
pnpm vault list                                                          # every vault, and whether the keeper runs it
pnpm vault deposit <vault> 5
pnpm keeper                                                              # opens, (bot buys), settles, every vault
```

## Layout

```
programs/reverie_vault   Anchor program: permissionless vaults, shares, series, settle, Jupiter Lend CPI
packages/core            pricing (Black-Scholes, realised vol), CoinGecko client, screener, vault policy
keeper/                  the protocol keeper and the simulated buyer
scripts/                 vault CLI, devnet setup, fixtures, research scripts
tests/program            LiteSVM tests
```
