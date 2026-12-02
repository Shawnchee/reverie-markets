//! Pure vault arithmetic. Every amount is an integer; every division rounds against the actor.
//!
//! Units: prices are micro-USD (USDC base units) per CONTRACT, where a contract is 10^lot_exp
//! tokens of the underlying (a vault parameter, so tiny prices such as BONK keep precision).
//! Shares are internal; the vault's assets are counted in Jupiter Lend fTokens.
use crate::VaultError;
use anchor_lang::prelude::*;

pub const BPS: u64 = 10_000;
/// Shares locked forever on the first deposit, so the share price cannot be skewed by a vault
/// drained to a few shares.
pub const DEAD_SHARES: u64 = 1_000;
/// Lend's exchange-price precision (token_exchange_price = assets per fToken × 1e12).
pub const LEND_PRICE_PRECISION: u128 = 1_000_000_000_000;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum Product {
    /// Sell a put at k1. Collateral k1 per contract.
    Put,
    /// Sell a put at k1, buy a put at k2 < k1. Collateral k1 − k2.
    PutSpread,
    /// Sell a call at k1, buy a call at k2 > k1. Collateral k2 − k1.
    CallSpread,
}

/// Collateral the vault locks per contract (= the most it can pay out per contract).
pub fn collateral_per_contract(p: Product, k1: u64, k2: u64) -> Result<u64> {
    match p {
        Product::Put => {
            require!(k1 > 0 && k2 == 0, VaultError::BadStrikes);
            Ok(k1)
        }
        Product::PutSpread => {
            require!(k1 > k2 && k2 > 0, VaultError::BadStrikes);
            Ok(k1 - k2)
        }
        Product::CallSpread => {
            require!(k2 > k1 && k1 > 0, VaultError::BadStrikes);
            Ok(k2 - k1)
        }
    }
}

/// Payout per contract at settlement price `s` (PRD §8). Never exceeds the collateral.
pub fn payout_per_contract(p: Product, k1: u64, k2: u64, s: u64) -> u64 {
    match p {
        Product::Put => k1.saturating_sub(s),
        Product::PutSpread => k1.saturating_sub(s).min(k1 - k2),
        Product::CallSpread => s.saturating_sub(k1).min(k2 - k1),
    }
}

/// Strike distance from spot: puts at least `otm_bps` below, calls at least `otm_bps` above.
/// The bound is rounded so the check is never looser than stated.
pub fn check_strike_distance(p: Product, spot: u64, k1: u64, otm_bps: u16) -> Result<()> {
    let otm = otm_bps as u128;
    match p {
        Product::Put | Product::PutSpread => {
            let max_k = (spot as u128 * (BPS as u128 - otm.min(BPS as u128))) / BPS as u128; // floor
            require!((k1 as u128) <= max_k, VaultError::StrikeTooClose);
        }
        Product::CallSpread => {
            let min_k = (spot as u128 * (BPS as u128 + otm)).div_ceil(BPS as u128);
            require!((k1 as u128) >= min_k, VaultError::StrikeTooClose);
        }
    }
    Ok(())
}

/// The ask must be at least `floor_bps` of the collateral (rounded up) and below the collateral.
pub fn check_ask(ask: u64, collateral: u64, floor_bps: u16) -> Result<()> {
    let floor = (collateral as u128 * floor_bps as u128).div_ceil(BPS as u128);
    require!(ask as u128 >= floor && ask > 0, VaultError::AskBelowFloor);
    require!(ask < collateral, VaultError::AskAboveCollateral);
    Ok(())
}

/// Most contracts the vault may sell: value ÷ collateral, and for spreads only `spread_cap_bps`
/// of the value may be at risk. Rounds down.
pub fn capacity(p: Product, value: u64, collateral: u64, spread_cap_bps: u16) -> Result<u64> {
    require!(collateral > 0, VaultError::BadStrikes);
    let at_risk = match p {
        Product::Put => value as u128,
        Product::PutSpread | Product::CallSpread => value as u128 * spread_cap_bps as u128 / BPS as u128,
    };
    Ok((at_risk / collateral as u128) as u64)
}

/// USDC value of `f` fTokens at Lend's stored exchange price (rounds down: understates the vault).
pub fn f_to_assets(f: u64, token_exchange_price: u64) -> Result<u64> {
    let v = f as u128 * token_exchange_price as u128 / LEND_PRICE_PRECISION;
    u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
}

/// Shares for a deposit that added `df` fTokens. Returns (shares to the user, new total shares).
/// First deposit: total = df, user gets df − DEAD_SHARES. Later: floor(df × total / f_balance).
pub fn shares_for_deposit(df: u64, total_shares: u64, f_balance: u64) -> Result<(u64, u64)> {
    if total_shares == 0 {
        require!(df > DEAD_SHARES, VaultError::DepositTooSmall);
        return Ok((df - DEAD_SHARES, df));
    }
    require!(f_balance > 0, VaultError::VaultEmpty);
    let s = df as u128 * total_shares as u128 / f_balance as u128;
    let s = u64::try_from(s).map_err(|_| error!(VaultError::MathOverflow))?;
    require!(s > 0, VaultError::DepositTooSmall);
    let total = total_shares.checked_add(s).ok_or(VaultError::MathOverflow)?;
    Ok((s, total))
}

/// fTokens owed for burning `shares`: floor(shares × f_balance / total_shares).
pub fn f_for_withdraw(shares: u64, total_shares: u64, f_balance: u64) -> Result<u64> {
    require!(shares > 0 && shares <= total_shares, VaultError::BadShares);
    let f = (shares as u128 * f_balance as u128 / total_shares as u128) as u64;
    require!(f > 0, VaultError::WithdrawTooSmall);
    Ok(f)
}

/// Rejects a settlement price more than 10× away from spot at open: a guard against a keeper
/// posting per-token instead of per-contract prices, not a price check.
pub fn check_settle_sanity(price: u64, spot_at_open: u64) -> Result<()> {
    require!(price > 0, VaultError::BadSettlePrice);
    let p = price as u128;
    let s = spot_at_open as u128;
    require!(p * 10 >= s && p <= s * 10, VaultError::BadSettlePrice);
    Ok(())
}

pub fn mul(a: u64, b: u64) -> Result<u64> {
    a.checked_mul(b).ok_or_else(|| error!(VaultError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;
    use Product::*;

    #[test]
    fn collateral_and_payout_formulas() {
        // Put K = 0.36 (360_000 micro-USD per contract).
        assert_eq!(collateral_per_contract(Put, 360_000, 0).unwrap(), 360_000);
        assert_eq!(payout_per_contract(Put, 360_000, 0, 400_000), 0);
        assert_eq!(payout_per_contract(Put, 360_000, 0, 300_000), 60_000);
        assert_eq!(payout_per_contract(Put, 360_000, 0, 0), 360_000); // full loss
        // Put spread 0.36 / 0.32: capped at the width.
        assert_eq!(collateral_per_contract(PutSpread, 360_000, 320_000).unwrap(), 40_000);
        assert_eq!(payout_per_contract(PutSpread, 360_000, 320_000, 340_000), 20_000);
        assert_eq!(payout_per_contract(PutSpread, 360_000, 320_000, 1), 40_000);
        assert_eq!(payout_per_contract(PutSpread, 360_000, 320_000, 360_000), 0);
        // Call spread 0.44 / 0.48.
        assert_eq!(collateral_per_contract(CallSpread, 440_000, 480_000).unwrap(), 40_000);
        assert_eq!(payout_per_contract(CallSpread, 440_000, 480_000, 460_000), 20_000);
        assert_eq!(payout_per_contract(CallSpread, 440_000, 480_000, 9_000_000), 40_000);
        assert_eq!(payout_per_contract(CallSpread, 440_000, 480_000, 440_000), 0);
        // Bad strike orders.
        assert!(collateral_per_contract(Put, 360_000, 1).is_err());
        assert!(collateral_per_contract(PutSpread, 320_000, 360_000).is_err());
        assert!(collateral_per_contract(PutSpread, 360_000, 0).is_err());
        assert!(collateral_per_contract(CallSpread, 480_000, 440_000).is_err());
    }

    #[test]
    fn payout_never_exceeds_collateral() {
        for s in [0u64, 1, 100_000, 320_000, 360_000, 440_000, 480_000, u64::MAX] {
            assert!(payout_per_contract(Put, 360_000, 0, s) <= 360_000);
            assert!(payout_per_contract(PutSpread, 360_000, 320_000, s) <= 40_000);
            assert!(payout_per_contract(CallSpread, 440_000, 480_000, s) <= 40_000);
        }
    }

    #[test]
    fn strike_distance_is_never_looser_than_stated() {
        // spot 0.40, 10% OTM: put strike must be ≤ 360_000, call ≥ 440_000.
        assert!(check_strike_distance(Put, 400_000, 360_000, 1_000).is_ok());
        assert!(check_strike_distance(Put, 400_000, 360_001, 1_000).is_err());
        assert!(check_strike_distance(CallSpread, 400_000, 440_000, 1_000).is_ok());
        assert!(check_strike_distance(CallSpread, 400_000, 439_999, 1_000).is_err());
        // Rounding: spot 3 at 10%: put max floor(2.7) = 2, call min ceil(3.3) = 4.
        assert!(check_strike_distance(Put, 3, 2, 1_000).is_ok());
        assert!(check_strike_distance(Put, 3, 3, 1_000).is_err());
        assert!(check_strike_distance(CallSpread, 3, 4, 1_000).is_ok());
        assert!(check_strike_distance(CallSpread, 3, 3, 1_000).is_err());
    }

    #[test]
    fn ask_floor_rounds_up() {
        // collateral 40_000 at 100 bps -> floor 400; collateral 40_001 -> ceil(400.01) = 401.
        assert!(check_ask(400, 40_000, 100).is_ok());
        assert!(check_ask(399, 40_000, 100).is_err());
        assert!(check_ask(400, 40_001, 100).is_err());
        assert!(check_ask(401, 40_001, 100).is_ok());
        assert!(check_ask(40_000, 40_000, 100).is_err()); // ask must be below collateral
        assert!(check_ask(0, 40_000, 0).is_err());
    }

    #[test]
    fn capacity_rounds_down_and_caps_spreads() {
        // $1,000 vault, put K = 0.36 -> 2_777 contracts.
        assert_eq!(capacity(Put, 1_000_000_000, 360_000, 0).unwrap(), 2_777);
        // Spread: 25% of $1,000 at risk, width 0.04 -> 6_250 contracts.
        assert_eq!(capacity(PutSpread, 1_000_000_000, 40_000, 2_500).unwrap(), 6_250);
        assert_eq!(capacity(CallSpread, 1_000_000_000, 40_000, 2_500).unwrap(), 6_250);
        // Max loss of a full spread sale is at most 25% of the vault.
        let n = capacity(PutSpread, 999_999_999, 40_001, 2_500).unwrap();
        assert!(n as u128 * 40_001 <= 999_999_999u128 * 2_500 / 10_000);
    }

    #[test]
    fn f_to_assets_uses_lend_precision_and_rounds_down() {
        // 989_755 fUSDC at 1.010350123814 -> 999_999.4… -> 999_999.
        assert_eq!(f_to_assets(989_755, 1_010_350_123_814).unwrap(), 999_999);
        assert_eq!(f_to_assets(0, 1_010_350_123_814).unwrap(), 0);
    }

    #[test]
    fn first_deposit_locks_dead_shares() {
        let (s, total) = shares_for_deposit(989_755, 0, 0).unwrap();
        assert_eq!(s, 989_755 - DEAD_SHARES);
        assert_eq!(total, 989_755);
        assert!(shares_for_deposit(DEAD_SHARES, 0, 0).is_err());
    }

    #[test]
    fn later_deposits_round_down_and_reject_zero() {
        // NAV per share 1.5 fTokens: 300 f -> 200 shares; 1 f -> 0 shares -> rejected.
        let (s, total) = shares_for_deposit(300, 10_000, 15_000).unwrap();
        assert_eq!((s, total), (200, 10_200));
        assert!(shares_for_deposit(1, 10_000, 15_000).is_err());
        assert!(shares_for_deposit(1_000, 10_000, 0).is_err()); // wiped vault: reject cleanly
    }

    #[test]
    fn withdraw_rounds_down_and_round_trip_never_profits() {
        assert_eq!(f_for_withdraw(200, 10_200, 15_300).unwrap(), 300);
        assert_eq!(f_for_withdraw(3, 10_000, 15_001).unwrap(), 4); // 4.5003 -> 4
        assert!(f_for_withdraw(0, 10_000, 15_000).is_err());
        assert!(f_for_withdraw(10_001, 10_000, 15_000).is_err());
        assert!(f_for_withdraw(1, 10_000, 5_000).is_err()); // 0.5 -> 0 rejected
        // Deposit then withdraw at the same NAV never returns more than went in.
        for (df, total, fb) in [(777u64, 10_000u64, 15_001u64), (1, 3, 7), (123_456, 999_999, 1_000_003)] {
            if let Ok((s, t)) = shares_for_deposit(df, total, fb) {
                let back = f_for_withdraw(s, t, fb + df).unwrap_or(0);
                assert!(back <= df, "df {df} back {back}");
            }
        }
    }

    #[test]
    fn settle_sanity_band() {
        assert!(check_settle_sanity(400_000, 400_000).is_ok());
        assert!(check_settle_sanity(40_000, 400_000).is_ok()); // −90%
        assert!(check_settle_sanity(39_999, 400_000).is_err());
        assert!(check_settle_sanity(4_000_000, 400_000).is_ok());
        assert!(check_settle_sanity(4_000_001, 400_000).is_err());
        assert!(check_settle_sanity(0, 400_000).is_err());
    }
}
