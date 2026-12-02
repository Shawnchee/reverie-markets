//! Reverie vault. Current state: 3–4 Dec risk spike.
//!
//! The question this code answers: can a PDA owned by this program
//!   (a) own a Meteora DLMM position,
//!   (b) add one-sided USDC liquidity below the active bin by CPI,
//!   (c) remove it by CPI,
//! and (d) park USDC in Jupiter Lend Earn and take it back by CPI?
//!
//! The vault PDA signs every CPI with its seeds. The full vault (shares, caps, roll queue)
//! replaces this once the spike passes.
//!
//! 3 Dec spike: `check_price` reads a Pyth `PriceUpdateV2` account with owner, feed id,
//! Full verification, age and confidence checks (see `pyth.rs`). It changes no state.
use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

declare_id!("4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4");

pub mod pyth;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

declare_program!(lb_clmm);
declare_program!(lending);

use lb_clmm::types::{
    LiquidityParameterByStrategy, RemainingAccountsInfo, StrategyParameters, StrategyType,
};

pub const VAULT_SEED: &[u8] = b"vault";

/// Byte offset of `active_id` in the DLMM `LbPair` account (8-byte discriminator +
/// StaticParameters 32 + VariableParameters 32 + bump 1 + bin_step_seed 2 + pair_type 1).
const LB_PAIR_ACTIVE_ID_OFFSET: usize = 8 + 32 + 32 + 1 + 2 + 1;
/// Offsets of token_x_mint / token_y_mint in `LbPair`.
const LB_PAIR_TOKEN_X_OFFSET: usize = LB_PAIR_ACTIVE_ID_OFFSET + 4 + 2 + 1 + 1 + 2 + 1 + 1;
const LB_PAIR_TOKEN_Y_OFFSET: usize = LB_PAIR_TOKEN_X_OFFSET + 32;

#[program]
pub mod reverie_vault {
    use super::*;

    /// Read and check a Pyth price; logs it and changes nothing. Fails with the SDK's
    /// `PriceTooOld` / `MismatchedFeedId` / `InsufficientVerificationLevel`, our
    /// `ConfidenceTooWide` / `NonPositivePrice`, or Anchor's owner/discriminator errors.
    pub fn check_price(
        ctx: Context<CheckPrice>,
        feed_id: [u8; 32],
        max_age_secs: u64,
        max_conf_bps: u16,
    ) -> Result<()> {
        let clock = Clock::get()?;
        let s = pyth::read_spot(&ctx.accounts.price_update, &clock, &feed_id, max_age_secs, max_conf_bps)?;
        let micro_usd = pyth::to_micro_usd(s.price as u64, s.exponent, pyth::Round::Down)?;
        msg!(
            "pyth ok: price={} conf={} expo={} publish_time={} age={}s micro_usd={}",
            s.price,
            s.conf,
            s.exponent,
            s.publish_time,
            clock.unix_timestamp - s.publish_time,
            micro_usd
        );
        Ok(())
    }

    /// Create the vault PDA for one DLMM pool, plus its token X, token Y and Lend fToken accounts.
    pub fn init_vault(ctx: Context<InitVault>) -> Result<()> {
        let pair = read_pair(&ctx.accounts.lb_pair)?;
        require_keys_eq!(pair.token_x, ctx.accounts.token_x_mint.key(), VaultError::PoolMismatch);
        require_keys_eq!(pair.token_y, ctx.accounts.token_y_mint.key(), VaultError::PoolMismatch);

        let v = &mut ctx.accounts.vault;
        v.authority = ctx.accounts.authority.key();
        v.lb_pair = ctx.accounts.lb_pair.key();
        v.token_x_mint = ctx.accounts.token_x_mint.key();
        v.token_y_mint = ctx.accounts.token_y_mint.key();
        v.bump = ctx.bumps.vault;
        Ok(())
    }

    /// (a) The vault PDA creates a DLMM position it owns. It is both `base` and `owner`,
    /// so the position address is deterministic: ["position", lb_pair, vault, lower, width].
    pub fn open_position(ctx: Context<OpenPosition>, lower_bin_id: i32, width: i32) -> Result<()> {
        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let cpi = CpiContext::new_with_signer(
            lb_clmm::ID,
            lb_clmm::cpi::accounts::InitializePositionPda {
                payer: ctx.accounts.payer.to_account_info(),
                base: v.to_account_info(),
                position: ctx.accounts.position.to_account_info(),
                lb_pair: ctx.accounts.lb_pair.to_account_info(),
                owner: v.to_account_info(),
                system_program: ctx.accounts.system_program.to_account_info(),
                rent: ctx.accounts.rent.to_account_info(),
                event_authority: ctx.accounts.event_authority.to_account_info(),
                program: ctx.accounts.dlmm_program.to_account_info(),
            },
            signer,
        );
        lb_clmm::cpi::initialize_position_pda(cpi, lower_bin_id, width)
    }

    /// (b) Add one-sided token Y (USDC) liquidity strictly below the active bin.
    /// Remaining accounts: the bin arrays covering [min_bin_id, max_bin_id], ascending.
    pub fn add_bid<'info>(
        ctx: Context<'info, Liquidity<'info>>,
        amount_y: u64,
        min_bin_id: i32,
        max_bin_id: i32,
    ) -> Result<()> {
        let pair = read_pair(&ctx.accounts.lb_pair)?;
        require!(min_bin_id <= max_bin_id, VaultError::BadRange);
        require!(max_bin_id < pair.active_id, VaultError::RangeNotBelowPrice);

        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let cpi = CpiContext::new_with_signer(
            lb_clmm::ID,
            lb_clmm::cpi::accounts::AddLiquidityByStrategy2 {
                position: ctx.accounts.position.to_account_info(),
                lb_pair: ctx.accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: None,
                user_token_x: ctx.accounts.vault_x.to_account_info(),
                user_token_y: ctx.accounts.vault_y.to_account_info(),
                reserve_x: ctx.accounts.reserve_x.to_account_info(),
                reserve_y: ctx.accounts.reserve_y.to_account_info(),
                token_x_mint: ctx.accounts.token_x_mint.to_account_info(),
                token_y_mint: ctx.accounts.token_y_mint.to_account_info(),
                sender: v.to_account_info(),
                token_x_program: ctx.accounts.token_program.to_account_info(),
                token_y_program: ctx.accounts.token_program.to_account_info(),
                event_authority: ctx.accounts.event_authority.to_account_info(),
                program: ctx.accounts.dlmm_program.to_account_info(),
            },
            signer,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        lb_clmm::cpi::add_liquidity_by_strategy2(
            cpi,
            LiquidityParameterByStrategy {
                amount_x: 0,
                amount_y,
                active_id: pair.active_id,
                max_active_bin_slippage: 0,
                strategy_parameters: StrategyParameters {
                    min_bin_id,
                    max_bin_id,
                    // The current SDK sends one-sided deposits as *ImBalanced with
                    // parameteres[0] = favour side (0 = Y). SpotOneSide is rejected (6054).
                    strategy_type: StrategyType::SpotImBalanced,
                    parameteres: [0u8; 64],
                },
            },
            RemainingAccountsInfo { slices: vec![] },
        )
    }

    /// (c) Remove `bps` of liquidity from bins [from_bin_id, to_bin_id] back to the vault.
    /// Filled bins come back as token X, unfilled ones as token Y.
    pub fn remove_range<'info>(
        ctx: Context<'info, Liquidity<'info>>,
        from_bin_id: i32,
        to_bin_id: i32,
        bps: u16,
    ) -> Result<()> {
        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let cpi = CpiContext::new_with_signer(
            lb_clmm::ID,
            lb_clmm::cpi::accounts::RemoveLiquidityByRange2 {
                position: ctx.accounts.position.to_account_info(),
                lb_pair: ctx.accounts.lb_pair.to_account_info(),
                bin_array_bitmap_extension: None,
                user_token_x: ctx.accounts.vault_x.to_account_info(),
                user_token_y: ctx.accounts.vault_y.to_account_info(),
                reserve_x: ctx.accounts.reserve_x.to_account_info(),
                reserve_y: ctx.accounts.reserve_y.to_account_info(),
                token_x_mint: ctx.accounts.token_x_mint.to_account_info(),
                token_y_mint: ctx.accounts.token_y_mint.to_account_info(),
                sender: v.to_account_info(),
                token_x_program: ctx.accounts.token_program.to_account_info(),
                token_y_program: ctx.accounts.token_program.to_account_info(),
                memo_program: ctx.accounts.memo_program.to_account_info(),
                event_authority: ctx.accounts.event_authority.to_account_info(),
                program: ctx.accounts.dlmm_program.to_account_info(),
            },
            signer,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        lb_clmm::cpi::remove_liquidity_by_range2(
            cpi,
            from_bin_id,
            to_bin_id,
            bps,
            RemainingAccountsInfo { slices: vec![] },
        )
    }

    /// Claim swap fees earned by bins [min_bin_id, max_bin_id] into the vault's token accounts.
    pub fn claim_fees<'info>(
        ctx: Context<'info, Liquidity<'info>>,
        min_bin_id: i32,
        max_bin_id: i32,
    ) -> Result<()> {
        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let cpi = CpiContext::new_with_signer(
            lb_clmm::ID,
            lb_clmm::cpi::accounts::ClaimFee2 {
                lb_pair: ctx.accounts.lb_pair.to_account_info(),
                position: ctx.accounts.position.to_account_info(),
                sender: v.to_account_info(),
                reserve_x: ctx.accounts.reserve_x.to_account_info(),
                reserve_y: ctx.accounts.reserve_y.to_account_info(),
                user_token_x: ctx.accounts.vault_x.to_account_info(),
                user_token_y: ctx.accounts.vault_y.to_account_info(),
                token_x_mint: ctx.accounts.token_x_mint.to_account_info(),
                token_y_mint: ctx.accounts.token_y_mint.to_account_info(),
                token_program_x: ctx.accounts.token_program.to_account_info(),
                token_program_y: ctx.accounts.token_program.to_account_info(),
                memo_program: ctx.accounts.memo_program.to_account_info(),
                event_authority: ctx.accounts.event_authority.to_account_info(),
                program: ctx.accounts.dlmm_program.to_account_info(),
            },
            signer,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        lb_clmm::cpi::claim_fee2(cpi, min_bin_id, max_bin_id, RemainingAccountsInfo { slices: vec![] })
    }

    /// Close an empty position; rent goes back to the vault authority.
    pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let cpi = CpiContext::new_with_signer(
            lb_clmm::ID,
            lb_clmm::cpi::accounts::ClosePosition2 {
                position: ctx.accounts.position.to_account_info(),
                sender: v.to_account_info(),
                rent_receiver: ctx.accounts.authority.to_account_info(),
                event_authority: ctx.accounts.event_authority.to_account_info(),
                program: ctx.accounts.dlmm_program.to_account_info(),
            },
            signer,
        );
        lb_clmm::cpi::close_position2(cpi)
    }

    /// (d1) Move `amount` USDC from the vault into Jupiter Lend Earn (vault gets fTokens).
    pub fn lend_deposit(ctx: Context<LendDeposit>, amount: u64) -> Result<()> {
        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let l = &ctx.accounts.lend;
        let cpi = CpiContext::new_with_signer(
            lending::ID,
            lending::cpi::accounts::Deposit {
                signer: v.to_account_info(),
                depositor_token_account: ctx.accounts.vault_y.to_account_info(),
                recipient_token_account: ctx.accounts.vault_f.to_account_info(),
                mint: ctx.accounts.token_y_mint.to_account_info(),
                lending_admin: l.lending_admin.to_account_info(),
                lending: l.lending.to_account_info(),
                f_token_mint: ctx.accounts.f_token_mint.to_account_info(),
                supply_token_reserves_liquidity: l.supply_token_reserves_liquidity.to_account_info(),
                lending_supply_position_on_liquidity: l
                    .lending_supply_position_on_liquidity
                    .to_account_info(),
                rate_model: l.rate_model.to_account_info(),
                vault: l.lend_vault.to_account_info(),
                liquidity: l.liquidity.to_account_info(),
                liquidity_program: l.liquidity_program.to_account_info(),
                rewards_rate_model: l.rewards_rate_model.to_account_info(),
                token_program: ctx.accounts.token_program.to_account_info(),
                associated_token_program: Some(ctx.accounts.associated_token_program.to_account_info()),
                system_program: ctx.accounts.system_program.to_account_info(),
            },
            signer,
        );
        lending::cpi::deposit(cpi, amount)?;
        Ok(())
    }

    /// (d2) Withdraw `amount` USDC (underlying) from Lend back to the vault.
    pub fn lend_withdraw(ctx: Context<LendWithdraw>, amount: u64) -> Result<()> {
        let v = &ctx.accounts.vault;
        let seeds: &[&[u8]] = &[VAULT_SEED, v.lb_pair.as_ref(), &[v.bump]];
        let signer = &[seeds];
        let l = &ctx.accounts.lend;
        let cpi = CpiContext::new_with_signer(
            lending::ID,
            lending::cpi::accounts::Withdraw {
                signer: v.to_account_info(),
                owner_token_account: ctx.accounts.vault_f.to_account_info(),
                recipient_token_account: ctx.accounts.vault_y.to_account_info(),
                lending_admin: l.lending_admin.to_account_info(),
                lending: l.lending.to_account_info(),
                mint: ctx.accounts.token_y_mint.to_account_info(),
                f_token_mint: ctx.accounts.f_token_mint.to_account_info(),
                supply_token_reserves_liquidity: l.supply_token_reserves_liquidity.to_account_info(),
                lending_supply_position_on_liquidity: l
                    .lending_supply_position_on_liquidity
                    .to_account_info(),
                rate_model: l.rate_model.to_account_info(),
                vault: l.lend_vault.to_account_info(),
                claim_account: Some(ctx.accounts.claim_account.to_account_info()),
                liquidity: l.liquidity.to_account_info(),
                liquidity_program: l.liquidity_program.to_account_info(),
                rewards_rate_model: l.rewards_rate_model.to_account_info(),
                token_program: ctx.accounts.token_program.to_account_info(),
                associated_token_program: Some(ctx.accounts.associated_token_program.to_account_info()),
                system_program: ctx.accounts.system_program.to_account_info(),
            },
            signer,
        );
        lending::cpi::withdraw(cpi, amount)?;
        Ok(())
    }
}

// ---------------------------------------------------------------- state

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub authority: Pubkey,
    pub lb_pair: Pubkey,
    pub token_x_mint: Pubkey,
    pub token_y_mint: Pubkey,
    pub bump: u8,
}

struct PairView {
    active_id: i32,
    token_x: Pubkey,
    token_y: Pubkey,
}

fn read_pair(acc: &AccountInfo) -> Result<PairView> {
    require_keys_eq!(*acc.owner, lb_clmm::ID, VaultError::PoolMismatch);
    let d = acc.try_borrow_data()?;
    require!(d.len() >= LB_PAIR_TOKEN_Y_OFFSET + 32, VaultError::PoolMismatch);
    require!(
        d[..8] == *lb_clmm::accounts::LbPair::DISCRIMINATOR,
        VaultError::PoolMismatch
    );
    let rd = |o: usize| Pubkey::new_from_array(d[o..o + 32].try_into().unwrap());
    Ok(PairView {
        active_id: i32::from_le_bytes(
            d[LB_PAIR_ACTIVE_ID_OFFSET..LB_PAIR_ACTIVE_ID_OFFSET + 4].try_into().unwrap(),
        ),
        token_x: rd(LB_PAIR_TOKEN_X_OFFSET),
        token_y: rd(LB_PAIR_TOKEN_Y_OFFSET),
    })
}

// ---------------------------------------------------------------- accounts

#[derive(Accounts)]
pub struct CheckPrice<'info> {
    /// Owner (Pyth receiver) and discriminator are checked by `Account`.
    pub price_update: Account<'info, PriceUpdateV2>,
}

#[derive(Accounts)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: owner and discriminator checked in read_pair.
    pub lb_pair: UncheckedAccount<'info>,
    pub token_x_mint: Account<'info, Mint>,
    pub token_y_mint: Account<'info, Mint>,
    pub f_token_mint: Account<'info, Mint>,
    #[account(
        init, payer = authority, space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, lb_pair.key().as_ref()], bump
    )]
    pub vault: Account<'info, Vault>,
    #[account(init, payer = authority, associated_token::mint = token_x_mint, associated_token::authority = vault)]
    pub vault_x: Account<'info, TokenAccount>,
    #[account(init, payer = authority, associated_token::mint = token_y_mint, associated_token::authority = vault)]
    pub vault_y: Account<'info, TokenAccount>,
    #[account(init, payer = authority, associated_token::mint = f_token_mint, associated_token::authority = vault)]
    pub vault_f: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(has_one = authority @ VaultError::Unauthorized, has_one = lb_pair)]
    pub vault: Account<'info, Vault>,
    pub authority: Signer<'info>,
    /// CHECK: created by DLMM at its PDA; DLMM checks the seeds.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: bound to the vault by has_one.
    pub lb_pair: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: DLMM event authority PDA, checked by DLMM.
    pub event_authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = lb_clmm::ID)]
    pub dlmm_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Liquidity<'info> {
    #[account(has_one = authority @ VaultError::Unauthorized, has_one = lb_pair)]
    pub vault: Account<'info, Vault>,
    pub authority: Signer<'info>,
    /// CHECK: DLMM checks position owner == vault (the signer).
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: bound to the vault by has_one; owner checked in read_pair.
    #[account(mut)]
    pub lb_pair: UncheckedAccount<'info>,
    #[account(mut, associated_token::mint = token_x_mint, associated_token::authority = vault)]
    pub vault_x: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = token_y_mint, associated_token::authority = vault)]
    pub vault_y: Account<'info, TokenAccount>,
    /// CHECK: DLMM checks reserves against lb_pair.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,
    /// CHECK: DLMM checks reserves against lb_pair.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,
    #[account(address = vault.token_x_mint)]
    pub token_x_mint: Account<'info, Mint>,
    #[account(address = vault.token_y_mint)]
    pub token_y_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    /// CHECK: SPL memo program (remove_liquidity2 needs it).
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM event authority PDA, checked by DLMM.
    pub event_authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = lb_clmm::ID)]
    pub dlmm_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(has_one = authority @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: DLMM checks owner == vault.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: DLMM event authority PDA, checked by DLMM.
    pub event_authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = lb_clmm::ID)]
    pub dlmm_program: UncheckedAccount<'info>,
}

/// Jupiter Lend market accounts for the vault's token Y (USDC). Lend validates them.
#[derive(Accounts)]
pub struct LendMarket<'info> {
    /// CHECK: validated by Lend.
    pub lending_admin: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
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
    /// CHECK: validated by Lend. Writable: the deployed devnet Lend requires it
    /// (the published IDL says read-only; our idls/lending.json is patched to match chain).
    #[account(mut)]
    pub liquidity_program: UncheckedAccount<'info>,
    /// CHECK: validated by Lend.
    pub rewards_rate_model: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = lending::ID)]
    pub lending_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct LendDeposit<'info> {
    #[account(mut, has_one = authority @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
    pub authority: Signer<'info>,
    #[account(mut, associated_token::mint = token_y_mint, associated_token::authority = vault)]
    pub vault_y: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = f_token_mint, associated_token::authority = vault)]
    pub vault_f: Account<'info, TokenAccount>,
    #[account(address = vault.token_y_mint)]
    pub token_y_mint: Account<'info, Mint>,
    #[account(mut)]
    pub f_token_mint: Account<'info, Mint>,
    pub lend: LendMarket<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct LendWithdraw<'info> {
    #[account(mut, has_one = authority @ VaultError::Unauthorized)]
    pub vault: Account<'info, Vault>,
    pub authority: Signer<'info>,
    #[account(mut, associated_token::mint = token_y_mint, associated_token::authority = vault)]
    pub vault_y: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = f_token_mint, associated_token::authority = vault)]
    pub vault_f: Account<'info, TokenAccount>,
    #[account(address = vault.token_y_mint)]
    pub token_y_mint: Account<'info, Mint>,
    #[account(mut)]
    pub f_token_mint: Account<'info, Mint>,
    /// CHECK: Lend's claim account, validated by Lend.
    #[account(mut)]
    pub claim_account: UncheckedAccount<'info>,
    pub lend: LendMarket<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum VaultError {
    #[msg("Account does not match the vault's DLMM pool")]
    PoolMismatch,
    #[msg("Only the vault authority may do this")]
    Unauthorized,
    #[msg("min_bin_id must be <= max_bin_id")]
    BadRange,
    #[msg("Range must sit entirely below the active bin")]
    RangeNotBelowPrice,
    #[msg("Pyth price is zero or negative")]
    NonPositivePrice,
    #[msg("Pyth confidence interval is wider than the allowed bps of price")]
    ConfidenceTooWide,
    #[msg("Pyth exponent is outside the supported range")]
    UnsupportedExponent,
    #[msg("Price conversion overflowed")]
    PriceOverflow,
}
