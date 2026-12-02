# Backtest v1 (pre-registered, superseded by v2; kept as the first result)

**Result: at the pre-registered settings, the Reverie policy did not beat "Lend only" on BONK, MET or PUMP, and only tied it on JUP. It beat a set-and-forget DLMM range on every pool by $27–51 over 25 rolls.**

- Parameters committed before the first run: `c90804d` (`packages/core/src/backtest/params.ts`). Engine `ee91fee`. Run 2026-12-02T13:43 UTC.
- Data by CoinGecko API: mainnet pool OHLCV, hourly Jun–Dec 2026, minute May–Dec 2026. Simulated fills, base fee only.
- Design: 25 independent weekly rolls per pool, $10,000 each. The zone was re-anchored at each roll open to 10–25% below the open price.
- Central = dust-filtered minute closes; conservative = dust-filtered hourly closes (misses intra-hour bin passes).

## Results (sum over 25 rolls; central / conservative)

| Pool | Reverie | Set-and-forget DLMM | Limit order (zone mid) | Lend only | Reverie wins vs Lend | Reverie fees (central) |
|---|---|---|---|---|---|---|
| BONK-USDC | −$143 / −$506 | −$170 / −$530 | +$178 / −$206 | +$172 | 3/25 | $235 |
| JUP-USDC | +$174 / −$14 | +$123 / −$64 | +$690 / +$982 | +$172 | 5/25 | $213 |
| MET-USDC | −$12 / −$479 | −$62 / −$529 | +$463 / +$579 | +$172 | 9/25 | $739 |
| PUMP-USDC | −$7 / −$971 | −$43 / −$1018 | +$646 / +$269 | +$172 | 7/25 | $957 |

BONK fell ~59% over the window (5.25e-6 → 2.18e-6 USDC); JUP, MET and PUMP rose 23–69%.

## Why v1 failed its own thesis

| Pool | Deployed at roll open | Median z at open | Rolls where zone touched | Our share of pool volume (mean / max, touched rolls) | Dust candles dropped (min / h) |
|---|---|---|---|---|---|
| BONK-USDC | 23/25 | 0.74 | 11 | 2.7% / 10.7% | 12273 / 454 |
| JUP-USDC | 22/25 | 0.77 | 6 | 1.5% / 3.5% | 19486 / 51 |
| MET-USDC | 23/25 | 0.63 | 12 | 2.2% / 7.4% | 10967 / 24 |
| PUMP-USDC | 25/25 | 0.57 | 13 | 4.9% / 16.7% | 14421 / 116 |

With the zone re-anchored only 10% below price and the horizon equal to the full week, σ√H (≈0.11–0.15) was larger than ln(1/0.9) = 0.105. So z at open was almost always below 1.0, and the vault deployed at once. It parked only late in rolls as the horizon shrank. In effect v1 was a DLMM range plus a little end-of-week Lend interest. Also, a DLMM range sells back on rebounds while a limit order keeps the token, so the limit order did better in rising windows.

Note: PRD §4 sets the zone at vault launch; v1's per-roll re-anchoring was a deviation. v2 addresses this.

## Full sensitivity grid (central; published in full, read after the run)

| Pool | z_deploy | Zone below open | Pay bin-array rent | Reverie | Set-and-forget | Lend only |
|---|---|---|---|---|---|---|
| BONK-USDC | 0.5 | 5–15% | no | −$1468 | −$1512 | +$172 |
| BONK-USDC | 0.5 | 5–15% | yes | −$1642 | −$1685 | +$172 |
| BONK-USDC | 0.5 | 10–25% | no | −$123 | −$170 | +$172 |
| BONK-USDC | 0.5 | 10–25% | yes | −$291 | −$338 | +$172 |
| BONK-USDC | 0.5 | 15–35% | no | +$254 | +$165 | +$172 |
| BONK-USDC | 0.5 | 15–35% | yes | +$69 | −$19 | +$172 |
| BONK-USDC | 1 | 5–15% | no | −$1469 | −$1512 | +$172 |
| BONK-USDC | 1 | 5–15% | yes | −$1643 | −$1685 | +$172 |
| BONK-USDC | 1 | 10–25% | no | −$143 | −$170 | +$172 | ← pre-registered
| BONK-USDC | 1 | 10–25% | yes | −$311 | −$338 | +$172 |
| BONK-USDC | 1 | 15–35% | no | +$227 | +$165 | +$172 |
| BONK-USDC | 1 | 15–35% | yes | +$43 | −$19 | +$172 |
| BONK-USDC | 1.5 | 5–15% | no | −$1471 | −$1512 | +$172 |
| BONK-USDC | 1.5 | 5–15% | yes | −$1644 | −$1685 | +$172 |
| BONK-USDC | 1.5 | 10–25% | no | −$147 | −$170 | +$172 |
| BONK-USDC | 1.5 | 10–25% | yes | −$315 | −$338 | +$172 |
| BONK-USDC | 1.5 | 15–35% | no | +$215 | +$165 | +$172 |
| BONK-USDC | 1.5 | 15–35% | yes | +$31 | −$19 | +$172 |
| JUP-USDC | 0.5 | 5–15% | no | −$71 | −$101 | +$172 |
| JUP-USDC | 0.5 | 5–15% | yes | −$239 | −$269 | +$172 |
| JUP-USDC | 0.5 | 10–25% | no | +$201 | +$123 | +$172 |
| JUP-USDC | 0.5 | 10–25% | yes | −$5 | −$83 | +$172 |
| JUP-USDC | 0.5 | 15–35% | no | +$161 | +$46 | +$172 |
| JUP-USDC | 0.5 | 15–35% | yes | −$83 | −$198 | +$172 |
| JUP-USDC | 1 | 5–15% | no | −$74 | −$101 | +$172 |
| JUP-USDC | 1 | 5–15% | yes | −$242 | −$269 | +$172 |
| JUP-USDC | 1 | 10–25% | no | +$174 | +$123 | +$172 | ← pre-registered
| JUP-USDC | 1 | 10–25% | yes | −$32 | −$83 | +$172 |
| JUP-USDC | 1 | 15–35% | no | +$136 | +$46 | +$172 |
| JUP-USDC | 1 | 15–35% | yes | −$108 | −$198 | +$172 |
| JUP-USDC | 1.5 | 5–15% | no | −$76 | −$101 | +$172 |
| JUP-USDC | 1.5 | 5–15% | yes | −$244 | −$269 | +$172 |
| JUP-USDC | 1.5 | 10–25% | no | +$167 | +$123 | +$172 |
| JUP-USDC | 1.5 | 10–25% | yes | −$39 | −$83 | +$172 |
| JUP-USDC | 1.5 | 15–35% | no | +$122 | +$46 | +$172 |
| JUP-USDC | 1.5 | 15–35% | yes | −$122 | −$198 | +$172 |
| MET-USDC | 0.5 | 5–15% | no | −$1114 | −$1181 | +$172 |
| MET-USDC | 0.5 | 5–15% | yes | −$1353 | −$1419 | +$172 |
| MET-USDC | 0.5 | 10–25% | no | +$6 | −$62 | +$172 |
| MET-USDC | 0.5 | 10–25% | yes | −$309 | −$333 | +$172 |
| MET-USDC | 0.5 | 15–35% | no | +$226 | +$128 | +$172 |
| MET-USDC | 0.5 | 15–35% | yes | −$181 | −$143 | +$172 |
| MET-USDC | 1 | 5–15% | no | −$1120 | −$1181 | +$172 |
| MET-USDC | 1 | 5–15% | yes | −$1358 | −$1419 | +$172 |
| MET-USDC | 1 | 10–25% | no | −$12 | −$62 | +$172 | ← pre-registered
| MET-USDC | 1 | 10–25% | yes | −$327 | −$333 | +$172 |
| MET-USDC | 1 | 15–35% | no | +$200 | +$128 | +$172 |
| MET-USDC | 1 | 15–35% | yes | −$207 | −$143 | +$172 |
| MET-USDC | 1.5 | 5–15% | no | −$1125 | −$1181 | +$172 |
| MET-USDC | 1.5 | 5–15% | yes | −$1364 | −$1419 | +$172 |
| MET-USDC | 1.5 | 10–25% | no | −$18 | −$62 | +$172 |
| MET-USDC | 1.5 | 10–25% | yes | −$333 | −$333 | +$172 |
| MET-USDC | 1.5 | 15–35% | no | +$190 | +$128 | +$172 |
| MET-USDC | 1.5 | 15–35% | yes | −$217 | −$143 | +$172 |
| PUMP-USDC | 0.5 | 5–15% | no | −$1414 | −$1442 | +$172 |
| PUMP-USDC | 0.5 | 5–15% | yes | −$1583 | −$1611 | +$172 |
| PUMP-USDC | 0.5 | 10–25% | no | +$9 | −$43 | +$172 |
| PUMP-USDC | 0.5 | 10–25% | yes | −$208 | −$260 | +$172 |
| PUMP-USDC | 0.5 | 15–35% | no | +$221 | +$130 | +$172 |
| PUMP-USDC | 0.5 | 15–35% | yes | +$15 | −$76 | +$172 |
| PUMP-USDC | 1 | 5–15% | no | −$1415 | −$1442 | +$172 |
| PUMP-USDC | 1 | 5–15% | yes | −$1583 | −$1611 | +$172 |
| PUMP-USDC | 1 | 10–25% | no | −$7 | −$43 | +$172 | ← pre-registered
| PUMP-USDC | 1 | 10–25% | yes | −$224 | −$260 | +$172 |
| PUMP-USDC | 1 | 15–35% | no | +$184 | +$130 | +$172 |
| PUMP-USDC | 1 | 15–35% | yes | −$22 | −$76 | +$172 |
| PUMP-USDC | 1.5 | 5–15% | no | −$1418 | −$1442 | +$172 |
| PUMP-USDC | 1.5 | 5–15% | yes | −$1586 | −$1611 | +$172 |
| PUMP-USDC | 1.5 | 10–25% | no | −$10 | −$43 | +$172 |
| PUMP-USDC | 1.5 | 10–25% | yes | −$227 | −$260 | +$172 |
| PUMP-USDC | 1.5 | 15–35% | no | +$176 | +$130 | +$172 |
| PUMP-USDC | 1.5 | 15–35% | yes | −$30 | −$76 | +$172 |

Reproduce: `git checkout 170f2bc && pnpm install && pnpm backtest` (keyless, from `data/cache`).

## Known data issue (found 2 Dec 2026, after this run)

BONK-USDC hourly candles still contain wicks above the $50 dust threshold. Three of 25 weekly windows have single-hour moves of 116%, 148% and 66%, so the trailing 7-day σ in those weeks was 1,231%, 1,517% and 691% annualised (other weeks: 70–209%). Over the whole window, BONK vol measured from 1-hour returns is 417%, against 93% from 24-hour and 100% from 168-hour returns. JUP, MET and PUMP do not show this (1h, 24h and 168h vol agree within about 15%). In those BONK weeks the policy saw an inflated σ, which pushes z down and favours deploying. The pre-registered results above are left unchanged; this note is the disclosure.
