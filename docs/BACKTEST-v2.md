# Backtest v2 (disclosed second iteration)

**Result: the pre-registered success criterion is met (4/4 pools). Reverie beats a set-and-forget DLMM range in the median cohort, but only by $5–20 per $10,000 over 4 weeks, and mostly through Lend interest. Reverie still does not beat "Lend only" in the median cohort in any pool.**

## What changed from v1, and why

The author designed v2 after seeing v1's P&L (`docs/BACKTEST-v1.md`, params `c90804d`, results `170f2bc`). The v2 parameters were committed before any v2 run: `86c0116`. There is no v3.

| Change | Reason |
|---|---|
| Zone fixed at vault launch (10–25% below the launch price) and carried across rolls | PRD §4 and §11 specify this; v1 re-anchored the zone every week |
| Deploy rule look-ahead H = 24 h (was: hours left in the roll) | v1's σ√168h was larger than ln(1/0.9), so v1 deployed at once in 22–25 of 25 rolls |
| 4-week seasons; fills can reverse within a week; token held at a roll is kept (assigned) | PRD §4 step 5; this is what `roll` does on-chain |

Unchanged from v1: z_deploy 1.0, z_park 1.5, a 25% resting tranche, 7-day σ, hourly checks, $10,000 per vault, Lend at 3.65% (constant), dust filter, costs.

Pre-registered success criterion: the median per-cohort (Reverie − set-and-forget) end value is > 0 in at least 3 of 4 pools.

## Results (central estimate = minute closes; conservative in brackets)

22 cohorts per pool, one launched each week. **Cohorts overlap, so there are only about 6 independent 4-week seasons per pool.** No statistical significance is claimed.

| Pool | Reverie median P&L | Set-and-forget median | Limit order median | Lend only | Reverie beats Lend | Mean P&L: Reverie / S&F / limit | Reverie worst cohort |
|---|---|---|---|---|---|---|---|
| BONK-USDC | −$53.83 (−$88.22) | −$61.45 | −$13.35 | +$27.53 | 6/22 | −$97.55 / −$94.38 / +$366.80 | −$2459.91 |
| JUP-USDC | +$19.51 (+$19.30) | −$0.04 | −$0.01 | +$27.53 | 4/22 | −$26.56 / −$42.19 / −$89.32 | −$944.48 |
| MET-USDC | +$20.61 (+$20.45) | −$0.04 | −$0.01 | +$27.53 | 9/22 | −$100.10 / −$115.32 / +$119.96 | −$1939.19 |
| PUMP-USDC | +$20.61 (+$20.54) | −$0.04 | −$0.01 | +$27.53 | 7/22 | +$34.61 / +$17.71 / +$146.09 | −$2798.11 |

## Reverie minus set-and-forget, per cohort

| Pool | Median | Positive | Mean | = Lend carry | + fees | + costs | + inventory | Main tranche parked | Zone touched | Bin-array rent if paid (mean) |
|---|---|---|---|---|---|---|---|---|---|---|
| BONK-USDC | +$5.35 | 16/22 | −$3.18 | +$7.09 | +$0.12 | −$0.04 | −$10.34 | 40% | 19/22 | $6.91 |
| JUP-USDC | +$16.56 | 22/22 | +$15.63 | +$13.26 | +$0.10 | −$0.03 | +$2.30 | 65% | 14/22 | $8.38 |
| MET-USDC | +$17.45 | 22/22 | +$15.21 | +$15.25 | −$0.22 | −$0.03 | +$0.22 | 75% | 13/22 | $12.58 |
| PUMP-USDC | +$19.62 | 20/22 | +$16.90 | +$11.30 | −$0.58 | −$0.04 | +$6.21 | 62% | 15/22 | $8.63 |

## What this means

- **The parking leg now works.** The main tranche is parked 40–75% of the time, and Lend interest is most of Reverie's edge over a plain DLMM range.
- **The edge is small.** It is basis points per month. Token price moves are far larger than this edge either way: BONK fell about 59% over the window.
- **Cash still wins in the median case.** Lend-only made +$27.53 per cohort; Reverie's median was below that in every pool. Reverie beat Lend in 4–9 of 22 cohorts.
- **The limit order is lumpy.** Its median is about $0, but its mean is the highest on BONK, MET and PUMP. It wins when price dips and rebounds sharply, because it keeps the token; a DLMM range sells back on the way up (e.g. BONK cohorts from Aug–Sep 2026: limit order +$4,738 vs Reverie +$1,642).
- **Fees are almost nothing in the median cohort.** With the zone fixed at launch, the price often never reached it.

## Sensitivity (central; zone × assignment)

`onFill` means the keeper pulls filled bins at the next hourly check. It is **backtest only, not implemented on-chain**.

| Pool | Zone below launch | Assignment | Reverie median P&L | Median Reverie − S&F | Reverie beats Lend |
|---|---|---|---|---|---|
| BONK-USDC | 5–15% | atRoll | −$696.77 | +$1.80 | 6/22 |
| BONK-USDC | 5–15% | onFill (backtest only) | −$799.17 | +$1.50 | 8/22 |
| BONK-USDC | 10–25% | atRoll | −$53.83 | +$5.35 | 6/22 | ← pre-registered
| BONK-USDC | 10–25% | onFill (backtest only) | −$111.78 | +$4.81 | 7/22 |
| BONK-USDC | 15–35% | atRoll | +$11.82 | +$10.62 | 7/22 |
| BONK-USDC | 15–35% | onFill (backtest only) | +$17.48 | +$10.18 | 9/22 |
| JUP-USDC | 5–15% | atRoll | +$18.26 | +$12.06 | 8/22 |
| JUP-USDC | 5–15% | onFill (backtest only) | +$18.86 | +$8.84 | 10/22 |
| JUP-USDC | 10–25% | atRoll | +$19.51 | +$16.56 | 4/22 | ← pre-registered
| JUP-USDC | 10–25% | onFill (backtest only) | +$19.14 | +$16.16 | 4/22 |
| JUP-USDC | 15–35% | atRoll | +$20.61 | +$20.07 | 3/22 |
| JUP-USDC | 15–35% | onFill (backtest only) | +$20.61 | +$20.07 | 4/22 |
| MET-USDC | 5–15% | atRoll | +$24.71 | +$18.09 | 11/22 |
| MET-USDC | 5–15% | onFill (backtest only) | +$302.26 | +$9.14 | 12/22 |
| MET-USDC | 10–25% | atRoll | +$20.61 | +$17.45 | 9/22 | ← pre-registered
| MET-USDC | 10–25% | onFill (backtest only) | +$20.61 | +$17.71 | 8/22 |
| MET-USDC | 15–35% | atRoll | +$20.61 | +$20.13 | 5/22 |
| MET-USDC | 15–35% | onFill (backtest only) | +$20.61 | +$20.13 | 5/22 |
| PUMP-USDC | 5–15% | atRoll | +$23.11 | +$7.19 | 10/22 |
| PUMP-USDC | 5–15% | onFill (backtest only) | +$405.63 | +$0.59 | 12/22 |
| PUMP-USDC | 10–25% | atRoll | +$20.61 | +$19.62 | 7/22 | ← pre-registered
| PUMP-USDC | 10–25% | onFill (backtest only) | +$20.61 | +$13.71 | 8/22 |
| PUMP-USDC | 15–35% | atRoll | +$20.61 | +$18.36 | 5/22 |
| PUMP-USDC | 15–35% | onFill (backtest only) | +$20.61 | +$15.33 | 7/22 |

Data by CoinGecko API: mainnet pool OHLCV, hourly Jun–Dec 2026 and minute May–Dec 2026. Simulated fills, base fee only. Run 2026-12-02T13:55 UTC at code `548a47a`.

Reproduce: `pnpm install && pnpm backtest:v2` (keyless, from `data/cache`).

## Known data issue (found 2 Dec 2026, after this run)

BONK-USDC hourly candles still contain wicks above the $50 dust threshold. Three of 25 weekly windows have single-hour moves of 116%, 148% and 66%, so the trailing 7-day σ in those weeks was 1,231%, 1,517% and 691% annualised (other weeks: 70–209%). Over the whole window, BONK vol measured from 1-hour returns is 417%, against 93% from 24-hour and 100% from 168-hour returns. JUP, MET and PUMP do not show this (1h, 24h and 168h vol agree within about 15%). In those BONK weeks the policy saw an inflated σ, which pushes z down and favours deploying. The pre-registered results above are left unchanged; this note is the disclosure.
