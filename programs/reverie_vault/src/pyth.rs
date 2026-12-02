//! Reading a Pyth spot price from a `PriceUpdateV2` account (pull oracle).
//!
//! Checks, in order:
//! 1. owner = Pyth receiver and the account discriminator: done by `Account<PriceUpdateV2>`
//!    (the SDK's `#[account]` type is bound to `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`).
//! 2. verification level Full, feed id, age: `get_price_no_older_than` in the SDK.
//! 3. price > 0 and confidence within `max_conf_bps` of price: here.
use crate::VaultError as OracleError;
use anchor_lang::prelude::*;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

pub use pyth_solana_receiver_sdk::ID as PYTH_RECEIVER_ID;

/// A Pyth price that passed every check. Real price = `price × 10^exponent` (± `conf`, same scale).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Spot {
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

pub fn read_spot(
    update: &PriceUpdateV2,
    clock: &Clock,
    feed_id: &[u8; 32],
    max_age_secs: u64,
    max_conf_bps: u16,
) -> Result<Spot> {
    let p = update.get_price_no_older_than(clock, max_age_secs, feed_id)?;
    let spot = Spot { price: p.price, conf: p.conf, exponent: p.exponent, publish_time: p.publish_time };
    check_confidence(&spot, max_conf_bps)?;
    Ok(spot)
}

/// Requires price > 0 and conf / price ≤ max_conf_bps / 10_000 (exact, in u128).
pub fn check_confidence(spot: &Spot, max_conf_bps: u16) -> Result<()> {
    require!(spot.price > 0, OracleError::NonPositivePrice);
    let lhs = spot.conf as u128 * 10_000;
    let rhs = spot.price as u128 * max_conf_bps as u128;
    require!(lhs <= rhs, OracleError::ConfidenceTooWide);
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Round {
    Down,
    Up,
}

/// Converts a Pyth `value × 10^exponent` USD amount to micro-USD (6 decimals, the USDC scale).
/// The caller picks the rounding so it always goes against the actor.
pub fn to_micro_usd(value: u64, exponent: i32, round: Round) -> Result<u64> {
    // Pyth USD feeds use exponents around -5 to -10. Bound it so 10^n fits in u128.
    require!((-30..=12).contains(&exponent), OracleError::UnsupportedExponent);
    let shift = exponent + 6; // value × 10^exponent × 10^6
    let v = value as u128;
    let out = if shift >= 0 {
        v.checked_mul(10u128.pow(shift as u32)).ok_or(OracleError::PriceOverflow)?
    } else {
        let d = 10u128.pow((-shift) as u32);
        match round {
            Round::Down => v / d,
            Round::Up => v.div_ceil(d),
        }
    };
    u64::try_from(out).map_err(|_| OracleError::PriceOverflow.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spot(price: i64, conf: u64) -> Spot {
        Spot { price, conf, exponent: -8, publish_time: 0 }
    }

    #[test]
    fn confidence_at_limit_passes_and_one_over_fails() {
        // price 100_000_000, 50 bps -> conf 500_000 allowed, 500_001 not.
        assert!(check_confidence(&spot(100_000_000, 500_000), 50).is_ok());
        assert!(check_confidence(&spot(100_000_000, 500_001), 50).is_err());
    }

    #[test]
    fn non_positive_price_fails() {
        assert!(check_confidence(&spot(0, 0), 10_000).is_err());
        assert!(check_confidence(&spot(-1, 0), 10_000).is_err());
    }

    #[test]
    fn confidence_no_overflow_at_extremes() {
        // conf ≈ 2 × price: passes only above 20_000 bps.
        assert!(check_confidence(&spot(i64::MAX, u64::MAX), 10_000).is_err());
        assert!(check_confidence(&spot(i64::MAX, u64::MAX), u16::MAX).is_ok());
        assert!(check_confidence(&spot(i64::MAX, 1), 1).is_ok());
    }

    #[test]
    fn micro_usd_conversion_and_rounding() {
        // JUP at $0.41234567 with exponent -8.
        assert_eq!(to_micro_usd(41_234_567, -8, Round::Down).unwrap(), 412_345);
        assert_eq!(to_micro_usd(41_234_567, -8, Round::Up).unwrap(), 412_346);
        // Exact values do not round up.
        assert_eq!(to_micro_usd(41_234_500, -8, Round::Up).unwrap(), 412_345);
        // Exponent -6 is identity, -4 scales up.
        assert_eq!(to_micro_usd(123, -6, Round::Down).unwrap(), 123);
        assert_eq!(to_micro_usd(123, -4, Round::Down).unwrap(), 12_300);
        assert!(to_micro_usd(u64::MAX, 0, Round::Down).is_err());
        assert!(to_micro_usd(1, -31, Round::Down).is_err());
    }
}
