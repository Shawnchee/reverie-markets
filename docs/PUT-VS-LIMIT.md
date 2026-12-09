# Weekly cash-secured put vs plain limit order (illustrative)

**Result: it depends entirely on what buyers would pay. With buyers paying our full model premium (1.0×), the put came out ahead of the limit order on all four tokens, by +2.7% to +25.3% a year. At 0.75× of the model premium it came out behind on all four. Nobody has paid these premiums: these tokens have no options market, so the premium is modelled.** Both lose the same price drop when the price ends below the strike; the put gives up the rebound when the price dips to the strike and recovers. Gross premium plus Lend income, before those losses, was +44% to +176% a year; that is not a return.

*Correction (2 Dec): an earlier version of this page said the put won at 1.0× only on JUP and BONK. That was wrong; it wins on all four.*

This is an illustrative historical calculation, not a pre-registered backtest. The parameters (10% strike, 30-day vol, premium multiples) were chosen before this run, but the author had already seen an earlier exploratory put simulation (`scripts/src/put-sim.ts`) on pool data.

## Setup

- **Limit order:** $10,000 USDC waits, earning nothing. If the week's hourly low touches K = 90% of the opening price, it buys at K. It is marked at the week's close.
- **Put vault:** $10,000 USDC sits in Jupiter Lend (3.65%). Each week it sells 10,000/K puts at strike K for a premium of m × Black-Scholes, priced at trailing 30-day realised vol from CoinGecko hourly closes. It pays max(K − close, 0) per unit at expiry.
- Weeks are independent and non-overlapping.
- **The premium is modelled.** These tokens have no options market, so m says how much of the model price a buyer would pay.
- **Data:** CoinGecko coin-level hourly OHLC (`/coins/{id}/ohlc/range`), Feb 2024 to 2 Dec 2026 (PUMP from Aug 2025). 140 API calls.

## Results (annualised = mean weekly P&L / $10,000 × 52)

| Token | Window | Limit order | Put vault @ 0.5× / 0.75× / 1.0× premium | Put (0.75×) minus limit | Weeks limit filled / put assigned | Worst week: limit / put (0.75×) | Weeks put beat limit | Put median week, annualised |
|---|---|---|---|---|---|---|---|---|
| SOL | 2024-03-02 → now, 143 wk | +9.7% | −7.1% / +6.3% / +19.6% | −3.4% | 44 / 20 | −17.5% / −17.2% | 123/143 | +29.1% |
| JUP | 2024-03-02 → now, 143 wk | +31.0% | −23.1% / +6.1% / +35.3% | −24.9% | 62 / 32 | −20.7% / −20.1% | 114/143 | +70.8% |
| BONK | 2024-03-02 → now, 143 wk | +14.7% | −38.2% / +0.9% / +40.0% | −13.8% | 81 / 38 | −29.2% / −28.3% | 109/143 | +75.0% |
| PUMP | 2025-08-13 → now, 67 wk | −14.5% | −98.0% / −54.9% / −11.8% | −40.4% | 37 / 18 | −31.6% / −27.8% | 49/67 | +101.0% |

Lend only: +3.6%. Data by CoinGecko API.

## Where the difference comes from

Annualised (sum over all weeks / $10,000 × 52 / weeks). In each week, put − limit = premium + Lend − rebound gain.

| Token | Limit income while waiting | Put income (premium + Lend) @ 0.75× / 1.0× | Loss when price ends below K | Rebound gain only the limit keeps | Put − limit @ 0.75× / 1.0× |
|---|---|---|---|---|---|
| SOL | 0% | +43.6% / +57.0% | −37.4% (both) | +47.1% | −3.4% / +9.9% |
| JUP | 0% | +91.0% / +120.2% | −84.9% (both) | +116.0% | −24.9% / +4.2% |
| BONK | 0% | +120.8% / +159.9% | −120.0% (both) | +134.6% | −13.8% / +25.3% |
| PUMP | 0% | +132.8% / +175.8% | −187.7% (both) | +173.1% | −40.4% / +2.7% |

## Limit order vs put vs put spread

Put spread: sell the put 10% below, buy the put 20% below. At most 25% of the vault is at risk per week (PRD §4); the whole $10,000 sits in Lend. "Total" = annualised mean weekly P&L including token moves. "Income" = what the money earns while waiting.

| Token | Limit order: income / total / worst week | Put (10% below): total @1.0× / @0.75× / worst week / weeks beat limit | Put spread (10%/20%, 25% at risk): total @1.0× / @0.75× / worst week / weeks beat limit |
|---|---|---|---|
| SOL | 0% / +9.7% / −17.5% | +19.6% / +6.3% / −17.1% / 123/143 | +31.2% / +5.1% / −24.6% / 109/143 |
| JUP | 0% / +31.0% / −20.7% | +35.3% / +6.1% / −20.0% / 118/143 | +30.4% / −19.4% / −23.5% / 93/143 |
| BONK | 0% / +14.7% / −29.2% | +40.0% / +0.9% / −28.1% / 114/143 | +33.1% / −27.8% / −23.2% / 99/143 |
| PUMP | 0% / −14.5% / −31.6% | −11.8% / −54.9% / −26.5% / 51/67 | −35.0% / −101.4% / −20.3% / 38/67 |

- The spread at a 25% cap sells about 2.25× as many units as the put, so it is more sensitive to the premium level: better on SOL at 1.0×, much worse everywhere at 0.75×.
- Its worst week is capped near −25% by design; the put's worst week depends on the crash size.

## Why

- **The put collects small, steady income and gives up the rebound.** When price dips below K during the week and then recovers, the limit order keeps the token's bounce. The put earns nothing extra.
- **Crash weeks cost both about the same** (worst week −17% to −32%). That loss wipes out many weeks of premium.
- **The model price is roughly the break-even.** At 1.0× the put comes out ahead on every token tested; at 0.75× it falls behind on every one. Buyers must pay about the full model price for the put to be worth selling.
- **The median week flatters the put.** Most weeks it earns premium + Lend while the limit order earns nothing, so the median annualises to +29% to +101%. The mean is what an investor actually gets.

## What this means for the product

- The claim is narrow: sold at the full model price or better, the put beat a limit order on average in this history. The cost is shown to the user: no rebound, and the full crash. Past results; four tokens; modelled premium.
- **The vault refuses to sell below the model price (premium floor ≥ 1.0×).** At lower prices, history says the depositor is underpaid.

Reproduce: `cd scripts && npx tsx src/put-vs-limit.ts` (needs `COINGECKO_API_KEY`; responses are cached under `data/cache/raw`, which is gitignored).
