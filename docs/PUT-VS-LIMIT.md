# Weekly cash-secured put vs plain limit order (illustrative)

**Result: the put beats the limit order in most weeks, but loses on average at 0.75× the model premium on all four tokens. It only wins on average at 1.0× (full model price) on JUP and BONK.**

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

## Why

- **The put collects small, steady income and gives up the rebound.** When price dips below K during the week and then recovers, the limit order keeps the token's bounce. The put earns nothing extra.
- **Crash weeks cost both about the same** (worst week −17% to −32%). That loss wipes out many weeks of premium.
- **Realised vol under-prices these tokens.** At the full model price (1.0×), the put beats the limit order on average only on JUP and BONK. Buyers would have to pay at least the model price for the put to come out ahead.
- **The median week flatters the put.** Most weeks it earns premium + Lend while the limit order earns nothing, so the median annualises to +29% to +101%. The mean is what an investor actually gets.

## What this means for the product

- Reverie does not claim to beat a limit order. It sells income on waiting money, at a cost that is shown to the user: no rebound, and the full crash.
- **The vault refuses to sell below the model price (premium floor ≥ 1.0×).** At lower prices, history says the depositor is underpaid.

Reproduce: `cd scripts && npx tsx src/put-vs-limit.ts` (needs `COINGECKO_API_KEY`; responses are cached under `data/cache/raw`, which is gitignored).
