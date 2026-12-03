//! Reverie vault: one weekly European option series per epoch, cash-settled in USDC, with all
//! collateral and premium earning in Jupiter Lend Earn. See PRD §5 and §8.
//!
//! Permissionless: anyone can create a vault for any token (identified by its mint) by picking
//! the product and parameters within program-enforced bounds. The creator has no powers after
//! creation. Only the protocol admin can pause a vault; withdrawals, settle and claims stay open
//! while paused.
//!
//! Trust assumptions (stated in the README and the app):
//! - One protocol keeper (in `Config`, never the vault creator) runs every vault. It posts the
//!   CoinGecko spot at open and picks strikes and the ask; the program only bounds them (strike
//!   distance from that spot, an ask floor, capacity).
//! - Settlement uses the CoinGecko hourly price at expiry, posted by the keeper (devnet decision).
//!   The program stores the coin id and hour so anyone can re-check it, and rejects a price
//!   more than 10× from spot at open (a unit-error guard, not a price check).
//! - Liveness of settlement depends on the protocol admin, who can replace the keeper.
use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, Transfer},
};

pub mod math;
use math::Product;

declare_id!("4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4");

declare_program!(lending);

pub const CONFIG_SEED: &[u8] = b"config";
/// The only key that may create the protocol `Config` (stops a front-run of `init_config`).
pub const ADMIN: Pubkey = pubkey!("CGyVRs7vatMvDHYC5CQB1Z3sZHPgt1beK12KbyvuXu9v");
pub const VAULT_SEED: &[u8] = b"vault";
pub const SHARES_SEED: &[u8] = b"shares";
pub const SERIES_SEED: &[u8] = b"series";
pub const POSITION_SEED: &[u8] = b"pos";
pub const ESCROW_SEED: &[u8] = b"escrow";
/// First deposit must be at least this (1 USDC), on top of the dead shares.
pub const MIN_FIRST_DEPOSIT: u64 = 1_000_000;
/// Parameter bounds every vault creator must respect.
pub const MIN_OTM_BPS: u16 = 100;
pub const MIN_ASK_FLOOR_BPS: u16 = 5;
pub const MIN_SALE_WINDOW: u32 = 300;
/// The ask is fixed at open, so the sale must close before spot can drift far (stale-ask guard).
pub const MAX_SALE_WINDOW: u32 = 3_600;
pub const MAX_EPOCH: u32 = 8 * 86_400;
/// Byte offsets in Jupiter Lend's `Lending` account (8-byte discriminator first).
const LENDING_MINT_OFFSET: usize = 8;
const LENDING_F_MINT_OFFSET: usize = 8 + 32;
const LENDING_TOKEN_PRICE_OFFSET: usize = 8 + 32 + 32 + 2 + 1 + 32 + 8;

#[program]
pub mod reverie_vault {
    use super::*;

    /// One-time, by `ADMIN`: names the protocol keeper and pins the USDC mint.
    pub fn init_config(ctx: Context<InitConfig>, keeper: Pubkey) -> Result<()> {
        require_keys_eq!(ctx.accounts.admin.key(), ADMIN, VaultError::Unauthorized);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.keeper = keeper;
        c.usdc_mint = ctx.accounts.usdc_mint.key();
        c.bump = ctx.bumps.config;
        Ok(())
    }

    /// Admin replaces the protocol keeper (also the settlement liveness fallback).
    pub fn set_keeper(ctx: Context<AdminOnly>, keeper: Pubkey) -> Result<()> {
        ctx.accounts.config.keeper = keeper;
        Ok(())
    }

    /// Permissionless: anyone creates a vault for any token. The signer is recorded as creator.
    pub fn init_vault(ctx: Context<InitVault>, p: InitParams) -> Result<()> {
        require!(p.lot_exp <= 12, VaultError::BadParams);
        require!(p.min_otm_bps >= MIN_OTM_BPS && p.min_otm_bps < 10_000, VaultError::BadParams);
        require!(p.ask_floor_bps >= MIN_ASK_FLOOR_BPS && p.ask_floor_bps < 10_000, VaultError::BadParams);
        require!(p.spread_cap_bps <= 10_000, VaultError::BadParams);
        require!(p.sale_window >= MIN_SALE_WINDOW && p.sale_window <= MAX_SALE_WINDOW && p.max_epoch > 0 && p.max_epoch <= MAX_EPOCH, VaultError::BadParams);
        require!(p.coingecko_id[0] != 0, VaultError::BadParams);
        // The pinned Lend market must be the one for this USDC mint and fToken mint.
        let l = ctx.accounts.lending.try_borrow_data()?;
        require!(l.len() >= LENDING_TOKEN_PRICE_OFFSET + 8, VaultError::LendMismatch);
        require!(l[..8] == *lending::accounts::Lending::DISCRIMINATOR, VaultError::LendMismatch);
        require!(l[LENDING_MINT_OFFSET..LENDING_MINT_OFFSET + 32] == ctx.accounts.usdc_mint.key().to_bytes(), VaultError::LendMismatch);
        require!(l[LENDING_F_MINT_OFFSET..LENDING_F_MINT_OFFSET + 32] == ctx.accounts.f_token_mint.key().to_bytes(), VaultError::LendMismatch);
        drop(l);

        let v = &mut ctx.accounts.vault;
        v.creator = ctx.accounts.creator.key();
        v.usdc_mint = ctx.accounts.usdc_mint.key();
        v.f_token_mint = ctx.accounts.f_token_mint.key();
        v.lending = ctx.accounts.lending.key();
        v.underlying_mint = p.underlying_mint;
        v.coingecko_id = p.coingecko_id;
        v.product = p.product;
        v.nonce = p.nonce;
        v.lot_exp = p.lot_exp;
        v.min_otm_bps = p.min_otm_bps;
        v.ask_floor_bps = p.ask_floor_bps;
        v.spread_cap_bps = p.spread_cap_bps;
        v.sale_window = p.sale_window;
        v.max_epoch = p.max_epoch;
        v.live = false;
        v.paused = false;
        v.epoch = 0;
        v.total_shares = 0;
        v.f_balance = 0;
        v.escrow_owed = 0;
        v.bump = ctx.bumps.vault;
        v.escrow_bump = ctx.bumps.escrow;
        Ok(())
    }

    /// Admin pauses or unpauses one vault (blocks open, deposit and buy only).
    pub fn set_paused(ctx: Context<AdminVault>, paused: bool) -> Result<()> {
        ctx.accounts.vault.paused = paused;
        Ok(())
    }

    /// Deposit USDC while the vault is Open. The USDC goes straight into Lend; shares are priced
    /// in fTokens against the tracked fToken balance (donations to the vault are ignored).
    pub fn deposit(mut ctx: Context<Deposit>, amount: u64) -> Result<()> {
        let a = &mut ctx.accounts;
        require!(!a.vault.paused, VaultError::Paused);
        require!(!a.vault.live, VaultError::NotOpen);
        a.lend.check(&a.vault)?;
        if a.vault.total_shares == 0 {
            require!(amount >= MIN_FIRST_DEPOSIT, VaultError::DepositTooSmall);
        }
        require!(amount > 0, VaultError::DepositTooSmall);
        token::transfer(
            CpiContext::new(a.token_program.key(), Transfer {
                from: a.user_usdc.to_account_info(),
                to: a.vault_usdc.to_account_info(),
                authority: a.user.to_account_info(),
            }),
            amount,
        )?;
        let f_before = a.vault_f.amount;
        lend_deposit(&a.lend, &a.vault, &a.vault_usdc, &a.vault_f, &a.usdc_mint, &a.f_token_mint, &a.token_program, &a.associated_token_program, &a.system_program, amount)?;
        a.vault_f.reload()?;
        let df = a.vault_f.amount.checked_sub(f_before).ok_or(VaultError::MathOverflow)?;

        let (shares, total) = math::shares_for_deposit(df, a.vault.total_shares, a.vault.f_balance)?;
        let us = &mut a.user_shares;
        if us.owner == Pubkey::default() {
            us.vault = a.vault.key();
            us.owner = a.user.key();
            us.bump = ctx.bumps.user_shares;
        }
        us.shares = us.shares.checked_add(shares).ok_or(VaultError::MathOverflow)?;
        let v = &mut a.vault;
        v.total_shares = total;
        v.f_balance = v.f_balance.checked_add(df).ok_or(VaultError::MathOverflow)?;
        emit!(Deposited { vault: v.key(), user: a.user.key(), usdc: amount, f_tokens: df, shares });
        Ok(())
    }

    /// Burn shares for USDC while the vault is Open. Allowed while paused.
    pub fn withdraw(mut ctx: Context<Withdraw>, shares: u64) -> Result<()> {
        let a = &mut ctx.accounts;
        require!(!a.vault.live, VaultError::NotOpen);
        a.lend.check(&a.vault)?;
        require!(shares <= a.user_shares.shares, VaultError::BadShares);
        let f_out = math::f_for_withdraw(shares, a.vault.total_shares, a.vault.f_balance)?;

        let f_before = a.vault_f.amount;
        let usdc_before = a.vault_usdc.amount;
        lend_redeem(&a.lend, &a.vault, &a.vault_f, &a.vault_usdc, &a.usdc_mint, &a.f_token_mint, &a.claim_account, &a.token_program, &a.associated_token_program, &a.system_program, f_out)?;
        a.vault_f.reload()?;
        a.vault_usdc.reload()?;
        let f_used = f_before.checked_sub(a.vault_f.amount).ok_or(VaultError::MathOverflow)?;
        require!(f_used <= f_out, VaultError::LendMismatch);
        let usdc = a.vault_usdc.amount.checked_sub(usdc_before).ok_or(VaultError::MathOverflow)?;
        require!(usdc > 0, VaultError::WithdrawTooSmall);
        vault_transfer(&a.vault, &a.vault_usdc, &a.user_usdc, &a.token_program, usdc)?;

        a.user_shares.shares -= shares;
        let v = &mut a.vault;
        v.total_shares -= shares;
        v.f_balance = v.f_balance.checked_sub(f_used).ok_or(VaultError::MathOverflow)?;
        emit!(Withdrawn { vault: v.key(), user: a.user.key(), usdc, f_tokens: f_used, shares });
        Ok(())
    }

    /// Keeper opens this epoch's series. Strikes and the ask are the keeper's; the program checks
    /// them against the keeper-posted CoinGecko spot (micro-USD per contract), the ask floor and
    /// the vault's capacity.
    pub fn open_series(mut ctx: Context<OpenSeries>, spot: u64, k1: u64, k2: u64, expiry: i64, ask: u64, max_qty: u64) -> Result<()> {
        let a = &mut ctx.accounts;
        let v = &a.vault;
        require!(!v.paused, VaultError::Paused);
        require!(!v.live, VaultError::NotOpen);
        let clock = Clock::get()?;
        require!(expiry % 3600 == 0, VaultError::BadExpiry);
        require!(expiry > clock.unix_timestamp && expiry <= clock.unix_timestamp + v.max_epoch as i64, VaultError::BadExpiry);

        require!(spot > 0, VaultError::BadSpot);
        let collateral = math::collateral_per_contract(v.product, k1, k2)?;
        math::check_strike_distance(v.product, spot, k1, v.min_otm_bps)?;
        math::check_ask(ask, collateral, v.ask_floor_bps)?;

        let value = math::f_to_assets(v.f_balance, read_token_exchange_price(&a.lending)?)?;
        let cap = math::capacity(v.product, value, collateral, v.spread_cap_bps)?;
        require!(max_qty > 0 && max_qty <= cap, VaultError::OverCapacity);

        let sr = &mut a.series;
        sr.vault = v.key();
        sr.epoch = v.epoch;
        sr.product = v.product;
        sr.k1 = k1;
        sr.k2 = k2;
        sr.spot_at_open = spot;
        sr.opened_at = clock.unix_timestamp;
        sr.sale_end = (clock.unix_timestamp + v.sale_window as i64).min(expiry);
        sr.expiry = expiry;
        sr.ask = ask;
        sr.max_qty = max_qty;
        sr.sold = 0;
        sr.settle_price = 0;
        sr.payout_per_contract = 0;
        sr.settled = false;
        sr.bump = ctx.bumps.series;
        a.vault.live = true;
        emit!(SeriesOpened { vault: a.vault.key(), epoch: sr.epoch, k1, k2, spot, expiry, ask, max_qty });
        Ok(())
    }

    /// Buy `qty` contracts at the posted ask during the sale window. Premium goes into Lend.
    pub fn buy(mut ctx: Context<Buy>, qty: u64) -> Result<()> {
        let a = &mut ctx.accounts;
        require!(!a.vault.paused, VaultError::Paused);
        require!(a.vault.live && a.series.epoch == a.vault.epoch, VaultError::NotLive);
        a.lend.check(&a.vault)?;
        let now = Clock::get()?.unix_timestamp;
        require!(now < a.series.sale_end, VaultError::SaleClosed);
        require!(qty > 0, VaultError::BadQty);
        let sold = a.series.sold.checked_add(qty).ok_or(VaultError::MathOverflow)?;
        require!(sold <= a.series.max_qty, VaultError::OverCapacity);
        let premium = math::mul(qty, a.series.ask)?;

        token::transfer(
            CpiContext::new(a.token_program.key(), Transfer {
                from: a.buyer_usdc.to_account_info(),
                to: a.vault_usdc.to_account_info(),
                authority: a.buyer.to_account_info(),
            }),
            premium,
        )?;
        let f_before = a.vault_f.amount;
        lend_deposit(&a.lend, &a.vault, &a.vault_usdc, &a.vault_f, &a.usdc_mint, &a.f_token_mint, &a.token_program, &a.associated_token_program, &a.system_program, premium)?;
        a.vault_f.reload()?;
        let df = a.vault_f.amount.checked_sub(f_before).ok_or(VaultError::MathOverflow)?;

        let pos = &mut a.position;
        if pos.owner == Pubkey::default() {
            pos.series = a.series.key();
            pos.owner = a.buyer.key();
            pos.bump = ctx.bumps.position;
        }
        pos.qty = pos.qty.checked_add(qty).ok_or(VaultError::MathOverflow)?;
        a.series.sold = sold;
        a.vault.f_balance = a.vault.f_balance.checked_add(df).ok_or(VaultError::MathOverflow)?;
        emit!(Bought { vault: a.vault.key(), epoch: a.series.epoch, buyer: a.buyer.key(), qty, premium });
        Ok(())
    }

    /// Keeper settles after expiry at the CoinGecko hourly price for the expiry hour, in micro-USD
    /// per contract. The total payout moves from Lend into the escrow account; the vault reopens.
    pub fn settle(mut ctx: Context<Settle>, price: u64) -> Result<()> {
        let a = &mut ctx.accounts;
        require!(a.vault.live && a.series.epoch == a.vault.epoch && !a.series.settled, VaultError::NotLive);
        a.lend.check(&a.vault)?;
        let now = Clock::get()?.unix_timestamp;
        require!(now >= a.series.expiry, VaultError::NotExpired);
        math::check_settle_sanity(price, a.series.spot_at_open)?;

        let per = math::payout_per_contract(a.series.product, a.series.k1, a.series.k2, price);
        let total = math::mul(per, a.series.sold)?;
        if total > 0 {
            let f_before = a.vault_f.amount;
            let usdc_before = a.vault_usdc.amount;
            lend_withdraw(&a.lend, &a.vault, &a.vault_f, &a.vault_usdc, &a.usdc_mint, &a.f_token_mint, &a.claim_account, &a.token_program, &a.associated_token_program, &a.system_program, total)?;
            a.vault_f.reload()?;
            a.vault_usdc.reload()?;
            let got = a.vault_usdc.amount.checked_sub(usdc_before).ok_or(VaultError::MathOverflow)?;
            require!(got >= total, VaultError::LendMismatch);
            let f_used = f_before.checked_sub(a.vault_f.amount).ok_or(VaultError::MathOverflow)?;
            vault_transfer(&a.vault, &a.vault_usdc, &a.escrow, &a.token_program, total)?;
            a.vault.f_balance = a.vault.f_balance.checked_sub(f_used).ok_or(VaultError::VaultEmpty)?;
            a.vault.escrow_owed = a.vault.escrow_owed.checked_add(total).ok_or(VaultError::MathOverflow)?;
        }
        let sr = &mut a.series;
        sr.settle_price = price;
        sr.payout_per_contract = per;
        sr.settled = true;
        let v = &mut a.vault;
        v.live = false;
        v.epoch += 1;
        emit!(Settled { vault: v.key(), epoch: sr.epoch, price, coingecko_id: v.coingecko_id, hour: sr.expiry, payout_per_contract: per, total });
        Ok(())
    }

    /// Buyer collects qty × payout from escrow. Allowed while paused.
    pub fn claim(mut ctx: Context<Claim>) -> Result<()> {
        let a = &mut ctx.accounts;
        require!(a.series.settled, VaultError::NotSettled);
        require!(!a.position.claimed, VaultError::AlreadyClaimed);
        let amount = math::mul(a.position.qty, a.series.payout_per_contract)?;
        a.position.claimed = true;
        if amount > 0 {
            vault_transfer(&a.vault, &a.escrow, &a.buyer_usdc, &a.token_program, amount)?;
            a.vault.escrow_owed = a.vault.escrow_owed.checked_sub(amount).ok_or(VaultError::MathOverflow)?;
        }
        emit!(Claimed { vault: a.vault.key(), epoch: a.series.epoch, buyer: a.buyer.key(), amount });
        Ok(())
    }
}

// ---------------------------------------------------------------- helpers

fn read_token_exchange_price(lending_acc: &AccountInfo) -> Result<u64> {
    require_keys_eq!(*lending_acc.owner, lending::ID, VaultError::LendMismatch);
    let d = lending_acc.try_borrow_data()?;
    require!(d.len() >= LENDING_TOKEN_PRICE_OFFSET + 8, VaultError::LendMismatch);
    require!(d[..8] == *lending::accounts::Lending::DISCRIMINATOR, VaultError::LendMismatch);
    let px = u64::from_le_bytes(d[LENDING_TOKEN_PRICE_OFFSET..LENDING_TOKEN_PRICE_OFFSET + 8].try_into().unwrap());
    require!(px > 0, VaultError::LendMismatch);
    Ok(px)
}

/// Binds `$seeds` to the vault PDA's signer seeds.
macro_rules! vault_seeds {
    ($v:expr => $seeds:ident) => {
        let nonce = $v.nonce.to_le_bytes();
        let product = [$v.product as u8];
        let bump = [$v.bump];
        let $seeds: &[&[u8]] = &[VAULT_SEED, $v.underlying_mint.as_ref(), &product, &nonce, &bump];
    };
}

fn vault_transfer<'info>(
    vault: &Account<'info, Vault>,
    from: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    amount: u64,
) -> Result<()> {
    vault_seeds!(vault => seeds);
    token::transfer(
        CpiContext::new_with_signer(token_program.key(), Transfer {
            from: from.to_account_info(),
            to: to.to_account_info(),
            authority: vault.to_account_info(),
        }, &[seeds]),
        amount,
    )
}

#[allow(clippy::too_many_arguments)]
fn lend_deposit<'info>(
    l: &LendMarket<'info>,
    vault: &Account<'info, Vault>,
    vault_usdc: &Account<'info, TokenAccount>,
    vault_f: &Account<'info, TokenAccount>,
    usdc_mint: &Account<'info, Mint>,
    f_token_mint: &UncheckedAccount<'info>,
    token_program: &Program<'info, Token>,
    ata_program: &Program<'info, AssociatedToken>,
    system_program: &Program<'info, System>,
    amount: u64,
) -> Result<()> {
    vault_seeds!(vault => seeds);
    let signer: &[&[&[u8]]] = &[seeds];
    let cpi = CpiContext::new_with_signer(
        lending::ID,
        lending::cpi::accounts::Deposit {
            signer: vault.to_account_info(),
            depositor_token_account: vault_usdc.to_account_info(),
            recipient_token_account: vault_f.to_account_info(),
            mint: usdc_mint.to_account_info(),
            lending_admin: l.lending_admin.to_account_info(),
            lending: l.lending.to_account_info(),
            f_token_mint: f_token_mint.to_account_info(),
            supply_token_reserves_liquidity: l.supply_token_reserves_liquidity.to_account_info(),
            lending_supply_position_on_liquidity: l.lending_supply_position_on_liquidity.to_account_info(),
            rate_model: l.rate_model.to_account_info(),
            vault: l.lend_vault.to_account_info(),
            liquidity: l.liquidity.to_account_info(),
            liquidity_program: l.liquidity_program.to_account_info(),
            rewards_rate_model: l.rewards_rate_model.to_account_info(),
            token_program: token_program.to_account_info(),
            associated_token_program: Some(ata_program.to_account_info()),
            system_program: system_program.to_account_info(),
        },
        signer,
    );
    lending::cpi::deposit(cpi, amount)?;
    Ok(())
}

/// Lend `withdraw`: exact USDC `amount` out, fTokens burned rounded up by Lend.
#[allow(clippy::too_many_arguments)]
fn lend_withdraw<'info>(
    l: &LendMarket<'info>,
    vault: &Account<'info, Vault>,
    vault_f: &Account<'info, TokenAccount>,
    vault_usdc: &Account<'info, TokenAccount>,
    usdc_mint: &Account<'info, Mint>,
    f_token_mint: &UncheckedAccount<'info>,
    claim_account: &UncheckedAccount<'info>,
    token_program: &Program<'info, Token>,
    ata_program: &Program<'info, AssociatedToken>,
    system_program: &Program<'info, System>,
    amount: u64,
) -> Result<()> {
    vault_seeds!(vault => seeds);
    let signer: &[&[&[u8]]] = &[seeds];
    let cpi = CpiContext::new_with_signer(
        lending::ID,
        lending::cpi::accounts::Withdraw {
            signer: vault.to_account_info(),
            owner_token_account: vault_f.to_account_info(),
            recipient_token_account: vault_usdc.to_account_info(),
            lending_admin: l.lending_admin.to_account_info(),
            lending: l.lending.to_account_info(),
            mint: usdc_mint.to_account_info(),
            f_token_mint: f_token_mint.to_account_info(),
            supply_token_reserves_liquidity: l.supply_token_reserves_liquidity.to_account_info(),
            lending_supply_position_on_liquidity: l.lending_supply_position_on_liquidity.to_account_info(),
            rate_model: l.rate_model.to_account_info(),
            vault: l.lend_vault.to_account_info(),
            claim_account: Some(claim_account.to_account_info()),
            liquidity: l.liquidity.to_account_info(),
            liquidity_program: l.liquidity_program.to_account_info(),
            rewards_rate_model: l.rewards_rate_model.to_account_info(),
            token_program: token_program.to_account_info(),
            associated_token_program: Some(ata_program.to_account_info()),
            system_program: system_program.to_account_info(),
        },
        signer,
    );
    lending::cpi::withdraw(cpi, amount)?;
    Ok(())
}

/// Lend `redeem`: burn exactly `shares` fTokens, USDC out rounded down by Lend.
#[allow(clippy::too_many_arguments)]
fn lend_redeem<'info>(
    l: &LendMarket<'info>,
    vault: &Account<'info, Vault>,
    vault_f: &Account<'info, TokenAccount>,
    vault_usdc: &Account<'info, TokenAccount>,
    usdc_mint: &Account<'info, Mint>,
    f_token_mint: &UncheckedAccount<'info>,
    claim_account: &UncheckedAccount<'info>,
    token_program: &Program<'info, Token>,
    ata_program: &Program<'info, AssociatedToken>,
    system_program: &Program<'info, System>,
    shares: u64,
) -> Result<()> {
    vault_seeds!(vault => seeds);
    let signer: &[&[&[u8]]] = &[seeds];
    let cpi = CpiContext::new_with_signer(
        lending::ID,
        lending::cpi::accounts::Redeem {
            signer: vault.to_account_info(),
            owner_token_account: vault_f.to_account_info(),
            recipient_token_account: vault_usdc.to_account_info(),
            lending_admin: l.lending_admin.to_account_info(),
            lending: l.lending.to_account_info(),
            mint: usdc_mint.to_account_info(),
            f_token_mint: f_token_mint.to_account_info(),
            supply_token_reserves_liquidity: l.supply_token_reserves_liquidity.to_account_info(),
            lending_supply_position_on_liquidity: l.lending_supply_position_on_liquidity.to_account_info(),
            rate_model: l.rate_model.to_account_info(),
            vault: l.lend_vault.to_account_info(),
            claim_account: Some(claim_account.to_account_info()),
            liquidity: l.liquidity.to_account_info(),
            liquidity_program: l.liquidity_program.to_account_info(),
            rewards_rate_model: l.rewards_rate_model.to_account_info(),
            token_program: token_program.to_account_info(),
            associated_token_program: Some(ata_program.to_account_info()),
            system_program: system_program.to_account_info(),
        },
        signer,
    );
    lending::cpi::redeem(cpi, shares)?;
    Ok(())
}

// ---------------------------------------------------------------- state

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// The only USDC mint vaults may use (pins the Lend market).
    pub usdc_mint: Pubkey,
    /// The protocol keeper: the only signer that may open and settle series, for every vault.
    pub keeper: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    /// Who created the vault (display only; no powers).
    pub creator: Pubkey,
    pub usdc_mint: Pubkey,
    pub f_token_mint: Pubkey,
    /// Jupiter Lend `lending` account for USDC (pinned at init).
    pub lending: Pubkey,
    /// The underlying token's mint (an identifier only: the vault never holds it). In the seeds.
    pub underlying_mint: Pubkey,
    /// CoinGecko coin id, ASCII, zero-padded (the spot and settlement price source).
    pub coingecko_id: [u8; 32],
    pub product: Product,
    pub nonce: u64,
    /// A contract is 10^lot_exp tokens of the underlying.
    pub lot_exp: u8,
    pub min_otm_bps: u16,
    pub ask_floor_bps: u16,
    pub spread_cap_bps: u16,
    /// Seconds after open during which `buy` is allowed (the ask is fixed, so it must not stay
    /// open while spot moves).
    pub sale_window: u32,
    pub max_epoch: u32,
    pub live: bool,
    pub paused: bool,
    pub epoch: u64,
    pub total_shares: u64,
    /// fTokens that belong to share holders (tracked, not read from the ATA).
    pub f_balance: u64,
    /// USDC in escrow owed to buyers of settled series.
    pub escrow_owed: u64,
    pub bump: u8,
    pub escrow_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct UserShares {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub shares: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Series {
    pub vault: Pubkey,
    pub epoch: u64,
    pub product: Product,
    pub k1: u64,
    pub k2: u64,
    /// CoinGecko spot posted at open, micro-USD per contract.
    pub spot_at_open: u64,
    pub opened_at: i64,
    pub sale_end: i64,
    pub expiry: i64,
    pub ask: u64,
    pub max_qty: u64,
    pub sold: u64,
    pub settle_price: u64,
    pub payout_per_contract: u64,
    pub settled: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct BuyerPosition {
    pub series: Pubkey,
    pub owner: Pubkey,
    pub qty: u64,
    pub claimed: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitParams {
    /// The underlying token's mint. An identifier only, so a mainnet mint is fine on devnet.
    pub underlying_mint: Pubkey,
    pub coingecko_id: [u8; 32],
    pub product: Product,
    pub nonce: u64,
    pub lot_exp: u8,
    pub min_otm_bps: u16,
    pub ask_floor_bps: u16,
    pub spread_cap_bps: u16,
    pub sale_window: u32,
    pub max_epoch: u32,
}

// ---------------------------------------------------------------- events

#[event]
pub struct Deposited { pub vault: Pubkey, pub user: Pubkey, pub usdc: u64, pub f_tokens: u64, pub shares: u64 }
#[event]
pub struct Withdrawn { pub vault: Pubkey, pub user: Pubkey, pub usdc: u64, pub f_tokens: u64, pub shares: u64 }
#[event]
pub struct SeriesOpened { pub vault: Pubkey, pub epoch: u64, pub k1: u64, pub k2: u64, pub spot: u64, pub expiry: i64, pub ask: u64, pub max_qty: u64 }
#[event]
pub struct Bought { pub vault: Pubkey, pub epoch: u64, pub buyer: Pubkey, pub qty: u64, pub premium: u64 }
#[event]
pub struct Settled { pub vault: Pubkey, pub epoch: u64, pub price: u64, pub coingecko_id: [u8; 32], pub hour: i64, pub payout_per_contract: u64, pub total: u64 }
#[event]
pub struct Claimed { pub vault: Pubkey, pub epoch: u64, pub buyer: Pubkey, pub amount: u64 }

// ---------------------------------------------------------------- accounts

/// Jupiter Lend USDC market. `lending` is checked against the vault; Lend validates the rest.
#[derive(Accounts)]
pub struct LendMarket<'info> {
    /// CHECK: validated by Lend.
    pub lending_admin: UncheckedAccount<'info>,
    /// CHECK: pinned in the vault (see `check`).
    #[account(mut, owner = lending::ID)]
    pub lending: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
    #[account(mut)]
    pub supply_token_reserves_liquidity: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
    #[account(mut)]
    pub lending_supply_position_on_liquidity: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
    pub rate_model: UncheckedAccount<'info>,
    /// CHECK: Lend's token vault, validated by Lend.
    #[account(mut)]
    pub lend_vault: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
    #[account(mut)]
    pub liquidity: UncheckedAccount<'info>,
    /// CHECK: writable: the deployed devnet Lend requires it (idls/lending.json is patched).
    #[account(mut)]
    pub liquidity_program: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
    pub rewards_rate_model: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = lending::ID)]
    pub lending_program: UncheckedAccount<'info>,
}

impl LendMarket<'_> {
    fn check(&self, v: &Vault) -> Result<()> {
        require_keys_eq!(self.lending.key(), v.lending, VaultError::LendMismatch);
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(p: InitParams)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        init, payer = creator, space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, p.underlying_mint.as_ref(), &[p.product as u8], &p.nonce.to_le_bytes()], bump
    )]
    pub vault: Box<Account<'info, Vault>>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(address = config.usdc_mint @ VaultError::LendMismatch)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    pub f_token_mint: Box<Account<'info, Mint>>,
    /// CHECK: owner, discriminator and mints checked in the handler.
    #[account(owner = lending::ID)]
    pub lending: UncheckedAccount<'info>,
    #[account(init, payer = creator, associated_token::mint = usdc_mint, associated_token::authority = vault)]
    pub vault_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, associated_token::mint = f_token_mint, associated_token::authority = vault)]
    pub vault_f: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, seeds = [ESCROW_SEED, vault.key().as_ref()], bump, token::mint = usdc_mint, token::authority = vault)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub usdc_mint: Account<'info, Mint>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VaultError::Unauthorized)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct AdminVault<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VaultError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        init_if_needed, payer = user, space = 8 + UserShares::INIT_SPACE,
        seeds = [SHARES_SEED, vault.key().as_ref(), user.key().as_ref()], bump
    )]
    pub user_shares: Box<Account<'info, UserShares>>,
    #[account(mut, token::mint = usdc_mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = usdc_mint, associated_token::authority = vault)]
    pub vault_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = vault.f_token_mint, associated_token::authority = vault)]
    pub vault_f: Box<Account<'info, TokenAccount>>,
    #[account(address = vault.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    /// CHECK: address pinned in the vault; Lend mints to it.
    #[account(mut, address = vault.f_token_mint)]
    pub f_token_mint: UncheckedAccount<'info>,
    pub lend: LendMarket<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut, seeds = [SHARES_SEED, vault.key().as_ref(), user.key().as_ref()], bump = user_shares.bump,
        constraint = user_shares.owner == user.key() @ VaultError::Unauthorized
    )]
    pub user_shares: Box<Account<'info, UserShares>>,
    #[account(mut, token::mint = usdc_mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = usdc_mint, associated_token::authority = vault)]
    pub vault_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = vault.f_token_mint, associated_token::authority = vault)]
    pub vault_f: Box<Account<'info, TokenAccount>>,
    #[account(address = vault.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    /// CHECK: address pinned in the vault; Lend burns from it.
    #[account(mut, address = vault.f_token_mint)]
    pub f_token_mint: UncheckedAccount<'info>,
    /// CHECK: Lend's claim account, validated by Lend.
    #[account(mut)]
    pub claim_account: UncheckedAccount<'info>,
    pub lend: LendMarket<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OpenSeries<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = keeper @ VaultError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        init, payer = keeper, space = 8 + Series::INIT_SPACE,
        seeds = [SERIES_SEED, vault.key().as_ref(), &vault.epoch.to_le_bytes()], bump
    )]
    pub series: Box<Account<'info, Series>>,
    /// CHECK: pinned in the vault; read for the exchange price.
    #[account(address = vault.lending)]
    pub lending: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(mut)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut, seeds = [SERIES_SEED, vault.key().as_ref(), &vault.epoch.to_le_bytes()], bump = series.bump)]
    pub series: Box<Account<'info, Series>>,
    #[account(
        init_if_needed, payer = buyer, space = 8 + BuyerPosition::INIT_SPACE,
        seeds = [POSITION_SEED, series.key().as_ref(), buyer.key().as_ref()], bump
    )]
    pub position: Box<Account<'info, BuyerPosition>>,
    #[account(mut, token::mint = usdc_mint, token::authority = buyer)]
    pub buyer_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = usdc_mint, associated_token::authority = vault)]
    pub vault_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = vault.f_token_mint, associated_token::authority = vault)]
    pub vault_f: Box<Account<'info, TokenAccount>>,
    #[account(address = vault.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    /// CHECK: address pinned in the vault; Lend mints to it.
    #[account(mut, address = vault.f_token_mint)]
    pub f_token_mint: UncheckedAccount<'info>,
    pub lend: LendMarket<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = keeper @ VaultError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut, seeds = [SERIES_SEED, vault.key().as_ref(), &vault.epoch.to_le_bytes()], bump = series.bump)]
    pub series: Box<Account<'info, Series>>,
    #[account(mut, associated_token::mint = usdc_mint, associated_token::authority = vault)]
    pub vault_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = vault.f_token_mint, associated_token::authority = vault)]
    pub vault_f: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [ESCROW_SEED, vault.key().as_ref()], bump = vault.escrow_bump)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(address = vault.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    /// CHECK: address pinned in the vault; Lend burns from it.
    #[account(mut, address = vault.f_token_mint)]
    pub f_token_mint: UncheckedAccount<'info>,
    /// CHECK: Lend's claim account, validated by Lend.
    #[account(mut)]
    pub claim_account: UncheckedAccount<'info>,
    pub lend: LendMarket<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub buyer: Signer<'info>,
    #[account(mut)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(seeds = [SERIES_SEED, vault.key().as_ref(), &series.epoch.to_le_bytes()], bump = series.bump, has_one = vault)]
    pub series: Box<Account<'info, Series>>,
    #[account(
        mut, seeds = [POSITION_SEED, series.key().as_ref(), buyer.key().as_ref()], bump = position.bump,
        constraint = position.owner == buyer.key() @ VaultError::Unauthorized
    )]
    pub position: Box<Account<'info, BuyerPosition>>,
    #[account(mut, seeds = [ESCROW_SEED, vault.key().as_ref()], bump = vault.escrow_bump)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = vault.usdc_mint)]
    pub buyer_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum VaultError {
    #[msg("Only the protocol admin or the protocol keeper may do this")]
    Unauthorized,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Bad vault parameters")]
    BadParams,
    #[msg("Account does not match the vault's Jupiter Lend market")]
    LendMismatch,
    #[msg("Vault is paused")]
    Paused,
    #[msg("Vault must be Open (no live series)")]
    NotOpen,
    #[msg("No live series for this epoch")]
    NotLive,
    #[msg("Strikes are invalid for this product")]
    BadStrikes,
    #[msg("Strike is closer to spot than the vault allows")]
    StrikeTooClose,
    #[msg("Ask is below the vault's floor")]
    AskBelowFloor,
    #[msg("Ask must be below the collateral per contract")]
    AskAboveCollateral,
    #[msg("Quantity exceeds the vault's capacity")]
    OverCapacity,
    #[msg("Expiry must be on the hour, in the future and within the vault's max epoch")]
    BadExpiry,
    #[msg("Sale window has closed")]
    SaleClosed,
    #[msg("Quantity must be positive")]
    BadQty,
    #[msg("Series has not expired")]
    NotExpired,
    #[msg("Settlement price is zero or more than 10x from spot at open")]
    BadSettlePrice,
    #[msg("Series is not settled")]
    NotSettled,
    #[msg("Already claimed")]
    AlreadyClaimed,
    #[msg("Deposit too small")]
    DepositTooSmall,
    #[msg("Withdrawal too small")]
    WithdrawTooSmall,
    #[msg("Bad share amount")]
    BadShares,
    #[msg("Vault has shares but no assets")]
    VaultEmpty,
    #[msg("Spot price must be positive")]
    BadSpot,
}
