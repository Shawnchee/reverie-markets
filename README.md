# Reverie Markets

**Any token can have an options market. Paste a mint, get an option-selling vault.**

Reverie is **permissionless** options infrastructure on Solana. Anyone picks a token by its mint
address, chooses a product and a risk preset, and gets a vault. Depositors put USDC in, and it earns
interest in Jupiter Lend. Every epoch, the vault sells one cash-settled option series on that token,
priced from CoinGecko data. It's an alternative to a resting limit order: a limit order earns nothing while it waits; the vault
can earn premium, but pays out in cash when the price ends below the strike and never buys the token.
Our backtest shows when it does worse than the limit order (see the vault page and `docs/PUT-VS-LIMIT.md`).

**Demo video (2:54):** https://youtu.be/4wRKKzyC8p4

> Devnet only. A hackathon build for *Long Tail: a CoinGecko API Hackathon on Solana*.
> Buyers on devnet are our own bot, labelled **simulated buyer**. No yield figure here comes from
> devnet premiums. Data by CoinGecko API.

## Screenshots

| | |
|---|---|
| ![Home](docs/screenshots/home.png) | ![Create: CoinGecko checks for JUP](docs/screenshots/create-checks.png) |
| Home: what Reverie is | `/create`: CoinGecko checks a mint live, each value next to its threshold |
| ![Vault page with CoinGecko price chart](docs/screenshots/vault-chart.png) | ![Vault vs limit order backtest](docs/screenshots/vault-vs-limit.png) |
| A vault page: CoinGecko hourly price, strikes and settlements | The vault vs limit order backtest on 31 days of CoinGecko hourly candles |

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
  - the token passes the eligibility policy: market cap ≥ $10M, 24h volume ≥ $1M, ≥ 30 days of hourly history, and ≥ $250k of Solana DEX pool liquidity (USDC/USDT/SOL pools, both sides, from CoinGecko's on-chain API)
  - each series is capped at 0.025% of that pool liquidity in notional, so a vault never sells more than the token's market can absorb

  These are our policy choices, set in `packages/core/src/vaults.ts`. The keeper serves at most 10 vaults.
- **Never the creator as keeper.** If creators ran their own vaults, a creator could buy options
  and post a fake settlement price.

## How CoinGecko API is used

CoinGecko is the only price source.

| Use | Endpoint |
|---|---|
| Resolve a mint to a coin (vault creation, keeper checks) | `/coins/solana/contract/{mint}` |
| Spot price at open (refused if more than 5 minutes old) | `/simple/price` |
| Realised volatility (σ = max(RV7, RV30), Black-Scholes) | `/coins/{id}/market_chart/range` hourly |
| Settlement: the hourly price at expiry | `/coins/{id}/market_chart/range` hourly |
| DEX pool liquidity: eligibility and each series' size cap | `/onchain/networks/solana/tokens/{mint}/pools` |
| Token screener and backtests | coin, tickers, on-chain endpoints (`packages/core/src/coingecko`) |

The program stores each vault's coin id and the expiry hour, so anyone can re-fetch the same
CoinGecko point and check what the keeper posted. CoinGecko's hourly point has appeared about 32
minutes after the hour, so the keeper retries settle every minute.

## How Solana is used

- **Anchor program** `4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4` on devnet. Every vault is a PDA keyed by
  mint, product and nonce. The program holds USDC deposits and shares, option series, buyer escrow and
  settlement payouts, and enforces the bounds listed above.
- **Jupiter Lend by CPI.** Idle USDC and premiums are supplied to Jupiter Lend, so deposits earn interest
  the whole time.
- **Wallets.** In the app, a user connects a Solana wallet (for example Phantom on devnet) and signs one
  transaction to create a vault and one to deposit.
- **SDK.** `@reverie/sdk` builds the same instructions for any app; the caller signs.
- **On-chain record.** Every keeper open and settle is a transaction, linked from the vault page and listed
  in `data/keeper-log.jsonl`.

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

Needs Node 22+ and pnpm. Everything is devnet; nothing costs real money.

### 1. The app (no keys needed)

```bash
pnpm install
cp .env.example .env       # optional: add COINGECKO_API_KEY to check any token live
pnpm app                   # http://localhost:3000
```

| Page | What it shows |
|---|---|
| `/` | what Reverie is, and how the vaults work |
| `/create` | paste a mint, see CoinGecko's checks and a quote, then sign one transaction with a devnet wallet to launch a vault, and deposit |
| `/vaults` | every vault on the devnet program, read live |
| `/vaults/<address>` | series history, deposit and withdraw, the keeper's decision log, and the put vault vs limit order backtest |
| `/docs` | how it works, the SDK and the trust assumptions |

Without `COINGECKO_API_KEY`, `/create` (for MET, JUP, BONK and FWOG) and the backtest panel serve the
committed snapshots in `data/snapshots/`, labelled as cached with their date. Vault data always comes
live from devnet. To sign in the browser, use a wallet set to devnet, with devnet SOL
(faucet.solana.com) and devnet USDC (faucet.circle.com, mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`).

### 2. The SDK

`@reverie/sdk` builds the instructions; your wallet signs. It holds no keys and calls no CoinGecko endpoint.

```ts
import { Reverie } from "@reverie/sdk";

const rv = new Reverie(connection);   // devnet
const { ix, vault } = await rv.createVaultIx({ creator, mint, coinId: "meteora", spotUsd: 0.16, kind: "put" });
await wallet.sendTransaction(rv.tx([ix], creator), connection);
await wallet.sendTransaction(rv.tx([await rv.depositIx({ user: creator, vault, usdc: 5 })], creator), connection);
```

### 3. CLI and keeper (need `COINGECKO_API_KEY` and devnet keypairs in `keys/`)

```bash
pnpm vault create METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL put demo   # a Meteora (MET) put vault
pnpm vault list                                                          # every vault, and whether the keeper runs it
pnpm vault deposit <vault> 5
pnpm keeper                                                              # opens, (bot buys), settles, every vault
pnpm snapshot http://localhost:3000                                      # refresh data/snapshots/ from a keyed app
```

### 4. Tests

```bash
pnpm --filter @reverie/core test   # pricing, vol, eligibility, CoinGecko client, vault-vs-limit backtest
pnpm test:program                  # LiteSVM tests against the real Jupiter Lend programs (pnpm build:program && pnpm fixtures first)
```

## Layout

```
programs/reverie_vault   Anchor program: permissionless vaults, shares, series, settle, Jupiter Lend CPI
packages/core            pricing (Black-Scholes, realised vol), CoinGecko client, eligibility, backtests
packages/sdk             @reverie/sdk: instruction builders and reads; the caller signs
app/                     Next.js app: landing, docs, create flow, vault pages (CoinGecko key server-side only)
keeper/                  the protocol keeper and the simulated buyer
scripts/                 vault CLI, snapshots, devnet setup, fixtures, research scripts
idls/                    the program's IDL, used by the SDK
data/                    devnet record (devnet.json, keeper-log.jsonl) and keyless snapshots
tests/program            LiteSVM tests
```
