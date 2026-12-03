//! Program tests on LiteSVM with the real Jupiter Lend programs (devnet snapshot).
//! Run: pnpm build:program && pnpm fixtures (once) && pnpm test:program
//!
//! Prices are micro-USD per contract (lot_exp 0: one JUP). The keeper posts spot $0.40.
mod common;
use common::*;
use reverie_vault::{math::{Product, DEAD_SHARES}, BuyerPosition, Series};
use anchor_lang::prelude::Pubkey;
use solana_keypair::Keypair;
use solana_signer::Signer;

const SPOT_MICRO: u64 = 400_000;

/// Alice deposits `amount`, the keeper opens a series, Bob buys `qty`. Returns (alice, bob).
fn epoch(env: &mut Env, amount: u64, k1: u64, k2: u64, ask: u64, max_qty: u64, qty: u64) -> (solana_keypair::Keypair, solana_keypair::Keypair) {
    let alice = env.user(amount);
    env.deposit(&alice, amount).expect("deposit");
    let expiry = env.expiry_in(3600);
    env.open_series(k1, k2, expiry, ask, max_qty).expect("open_series");
    let bob = env.user(1_000 * USDC);
    if qty > 0 {
        env.buy(&bob, qty).expect("buy");
    }
    env.set_time(expiry);
    (alice, bob)
}

fn withdraw_all(env: &mut Env, who: &solana_keypair::Keypair) -> u64 {
    let before = env.usdc_of(who);
    let s = env.shares_of(who);
    env.withdraw(who, s).expect("withdraw");
    env.usdc_of(who) - before
}

#[test]
fn deposit_and_withdraw_through_lend() {
    let mut env = Env::new(VaultCfg::default());
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 100 * USDC).expect("deposit");
    let v = env.vault_state();
    assert!(v.f_balance > 0);
    assert_eq!(v.total_shares, v.f_balance, "first deposit: shares = fTokens");
    assert_eq!(env.shares_of(&alice), v.f_balance - DEAD_SHARES);
    assert_eq!(env.token_balance(&env.vault_f), v.f_balance);
    assert_eq!(env.usdc_of(&alice), 900 * USDC);

    let back = withdraw_all(&mut env, &alice);
    // Slightly less than 100 USDC: the dead shares and Lend rounding stay in the vault.
    assert!(back < 100 * USDC && back > 99_990_000, "back {back}");
    assert_eq!(env.shares_of(&alice), 0);
    assert_eq!(env.vault_state().total_shares, DEAD_SHARES);
}

#[test]
fn put_expires_worthless_premium_goes_to_depositors() {
    let mut env = Env::new(VaultCfg::default());
    // Put K = $0.36, ask $0.005239 (≈ the model price at σ 90%, 7 days), 1,000 contracts.
    let (alice, bob) = epoch(&mut env, 1_000 * USDC, 360_000, 0, 5_239, 2_000, 1_000);
    assert_eq!(env.usdc_of(&bob), 1_000 * USDC - 5_239_000);
    env.settle(SPOT_MICRO).expect("settle");
    let v = env.vault_state();
    assert!(!v.live);
    assert_eq!(v.epoch, 1);
    assert_eq!(env.token_balance(&env.escrow), 0);
    let s: Series = env.account(&env.series_pda(0));
    assert!(s.settled && s.payout_per_contract == 0 && s.settle_price == SPOT_MICRO);
    // Bob's claim pays nothing.
    env.claim(&bob, 0).expect("claim");
    assert_eq!(env.usdc_of(&bob), 1_000 * USDC - 5_239_000);
    // Alice gets her deposit plus the premium, less the dead shares' cut and Lend rounding.
    let back = withdraw_all(&mut env, &alice);
    assert!(back > 1_005_200_000 && back <= 1_005_239_000, "back {back}");
}

#[test]
fn put_in_the_money_pays_the_buyer_from_escrow() {
    let mut env = Env::new(VaultCfg::default());
    let (alice, bob) = epoch(&mut env, 1_000 * USDC, 360_000, 0, 5_239, 2_000, 1_000);
    // Settles at $0.30: payout $0.06 × 1,000 = 60 USDC.
    env.settle(300_000).expect("settle");
    assert_eq!(env.token_balance(&env.escrow), 60 * USDC);
    assert_eq!(env.vault_state().escrow_owed, 60 * USDC);
    env.claim(&bob, 0).expect("claim");
    assert_eq!(env.usdc_of(&bob), 1_000 * USDC - 5_239_000 + 60 * USDC);
    assert_eq!(env.token_balance(&env.escrow), 0);
    assert_eq!(env.vault_state().escrow_owed, 0);
    assert_err(env.claim(&bob, 0), "AlreadyClaimed");
    let pos: BuyerPosition = env.account(&env.position_pda(&env.series_pda(0), &bob.pubkey()));
    assert!(pos.claimed && pos.qty == 1_000);
    // Alice: 1,000 + 5.239 − 60 = 945.239 USDC, less rounding.
    let back = withdraw_all(&mut env, &alice);
    assert!(back > 945_190_000 && back <= 945_239_000, "back {back}");
}

#[test]
fn put_spread_loss_is_capped_at_the_width() {
    let mut env = Env::new(VaultCfg { product: Product::PutSpread, ..Default::default() });
    // 0.36 / 0.32 spread: collateral 0.04; 25% cap on ~$1,000 -> 6,249 contracts (the vault is
    // valued at Lend's stored price, rounded down, so $1,000 counts as $999.99…).
    assert_err({
        let a = env.user(1_000 * USDC);
        env.deposit(&a, 1_000 * USDC).unwrap();
        let e = env.expiry_in(3600);
        env.open_series(360_000, 320_000, e, 4_588, 6_250)
    }, "OverCapacity");
    let mut env = Env::new(VaultCfg { product: Product::PutSpread, ..Default::default() });
    let (alice, bob) = epoch(&mut env, 1_000 * USDC, 360_000, 320_000, 4_588, 6_249, 5_000);
    // Crash to $0.10: payout capped at 0.04 × 5,000 = 200 USDC (25% of the vault at most).
    env.settle(100_000).expect("settle");
    env.claim(&bob, 0).expect("claim");
    assert_eq!(env.usdc_of(&bob), 1_000 * USDC - 22_940_000 + 200 * USDC);
    let back = withdraw_all(&mut env, &alice);
    assert!(back > 822_890_000 && back <= 822_940_000, "back {back}");
}

#[test]
fn call_spread_pays_between_the_strikes() {
    let mut env = Env::new(VaultCfg { product: Product::CallSpread, ..Default::default() });
    let (_alice, bob) = epoch(&mut env, 1_000 * USDC, 440_000, 480_000, 4_940, 6_249, 1_000);
    // Rally to $0.46: payout 0.02 × 1,000 = 20 USDC.
    env.settle(460_000).expect("settle");
    env.claim(&bob, 0).expect("claim");
    assert_eq!(env.usdc_of(&bob), 1_000 * USDC - 4_940_000 + 20 * USDC);
}

#[test]
fn unsold_series_settles_without_touching_lend() {
    let mut env = Env::new(VaultCfg::default());
    let (_alice, _bob) = epoch(&mut env, 1_000 * USDC, 360_000, 0, 5_239, 2_000, 0);
    let f = env.vault_state().f_balance;
    env.settle(100_000).expect("settle deep in the money with nothing sold");
    assert_eq!(env.vault_state().f_balance, f);
    assert_eq!(env.vault_state().epoch, 1);
}

#[test]
fn second_epoch_runs_after_the_first() {
    let mut env = Env::new(VaultCfg::default());
    let (_alice, bob) = epoch(&mut env, 1_000 * USDC, 360_000, 0, 5_239, 2_000, 1_000);
    env.settle(300_000).expect("settle 0");
    // Epoch 1 opens while epoch 0's escrow is still unclaimed.
    let e = env.expiry_in(3600);
    env.open_series(360_000, 0, e, 5_000, 1_000).expect("open epoch 1");
    env.buy(&bob, 10).expect("buy epoch 1");
    env.set_time(e);
    env.settle(SPOT_MICRO).expect("settle 1");
    env.claim(&bob, 0).expect("claim epoch 0 later");
    assert_eq!(env.token_balance(&env.escrow), 0);
}

#[test]
fn open_series_guards() {
    let mut env = Env::new(VaultCfg::default());
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 1_000 * USDC).unwrap();
    let e = env.expiry_in(3600);
    // 5% OTM rule at $0.40: put strike must be ≤ $0.38.
    assert_err(env.open_series(380_001, 0, e, 5_000, 100), "StrikeTooClose");
    // Floor 1% of collateral: ask ≥ 3,600 for K = 0.36.
    assert_err(env.open_series(360_000, 0, e, 3_599, 100), "AskBelowFloor");
    assert_err(env.open_series(360_000, 0, e, 360_000, 100), "AskAboveCollateral");
    // Capacity: ~$1,000 / 0.36 ≈ 2,777 contracts.
    assert_err(env.open_series(360_000, 0, e, 5_000, 2_800), "OverCapacity");
    assert_err(env.open_series(360_000, 1, e, 5_000, 100), "BadStrikes");
    assert_err(env.open_series(360_000, 0, e + 1, 5_000, 100), "BadExpiry");
    assert_err(env.open_series(360_000, 0, env.expiry_in(9 * 86_400), 5_000, 100), "BadExpiry");
    let stranger = env.user(0);
    assert_err(env.open_series_as(&stranger, SPOT_MICRO, 360_000, 0, e, 5_000, 100), "Unauthorized");
    // Spot is the keeper's argument: zero is rejected, and strikes are checked against it.
    let k = env.keeper.insecure_clone();
    assert_err(env.open_series_as(&k, 0, 360_000, 0, e, 5_000, 100), "BadSpot");
    assert_err(env.open_series_as(&k, 370_000, 360_000, 0, e, 5_000, 100), "StrikeTooClose");
    // And the valid one.
    env.open_series(360_000, 0, e, 5_000, 2_777).expect("valid open");
    // A second open in the same epoch fails: the series account already exists.
    assert_err(env.open_series(360_000, 0, e, 5_000, 1), "already in use");
}

#[test]
fn buy_settle_and_state_guards() {
    let mut env = Env::new(VaultCfg::default());
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 1_000 * USDC).unwrap();
    let e = env.expiry_in(3600);
    env.open_series(360_000, 0, e, 5_000, 1_000).unwrap();
    let bob = env.user(1_000 * USDC);
    assert_err(env.buy(&bob, 0), "BadQty");
    assert_err(env.buy(&bob, 1_001), "OverCapacity");
    env.buy(&bob, 1_000).unwrap();
    assert_err(env.buy(&bob, 1), "OverCapacity");
    // No deposits or withdrawals while a series is live.
    assert_err(env.deposit(&alice, 0), "NotOpen");
    let s = env.shares_of(&alice);
    assert_err(env.withdraw(&alice, s), "NotOpen");
    assert_err(env.settle(SPOT_MICRO), "NotExpired");
    env.set_time(e);
    assert_err(env.buy(&bob, 1), "SaleClosed");
    // 10× guard against unit errors (per token vs per contract).
    assert_err(env.settle(SPOT_MICRO * 10 + 1), "BadSettlePrice");
    assert_err(env.settle(SPOT_MICRO / 10 - 1), "BadSettlePrice");
    assert_err(env.settle(0), "BadSettlePrice");
    assert_err(env.settle_as(&alice, SPOT_MICRO), "Unauthorized");
    assert_err(env.claim(&bob, 0), "NotSettled");
    env.settle(SPOT_MICRO).unwrap();
    // Settling again targets the next epoch's series, which does not exist yet.
    assert_err(env.settle(SPOT_MICRO), "AccountNotInitialized");
}

#[test]
fn sale_window_closes_before_expiry() {
    let mut env = Env::new(VaultCfg { sale_window: 600, ..Default::default() });
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 1_000 * USDC).unwrap();
    let e = env.expiry_in(3 * 3600);
    env.open_series(360_000, 0, e, 5_000, 1_000).unwrap();
    let bob = env.user(1_000 * USDC);
    let t = env.now;
    env.set_time(t + 599);
    env.buy(&bob, 1).expect("inside the window");
    env.set_time(t + 600);
    assert_err(env.buy(&bob, 1), "SaleClosed");
}

#[test]
fn pause_blocks_new_risk_but_not_exits() {
    let mut env = Env::new(VaultCfg::default());
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 500 * USDC).unwrap();
    env.set_paused(true).unwrap();
    assert_err(env.deposit(&alice, 100 * USDC), "Paused");
    let e = env.expiry_in(3600);
    assert_err(env.open_series(360_000, 0, e, 5_000, 100), "Paused");
    let back = withdraw_all(&mut env, &alice);
    assert!(back > 499 * USDC);
    // Neither a stranger nor the vault's own creator can pause or unpause: admin only.
    let stranger = env.user(0);
    assert_err(env.set_paused_as(&stranger, false), "Unauthorized");
    let creator = env.creator.insecure_clone();
    assert_err(env.set_paused_as(&creator, false), "Unauthorized");
}

#[test]
fn anyone_can_create_a_vault_but_only_the_protocol_keeper_runs_it() {
    let mut env = Env::new(VaultCfg::default());
    // A stranger creates a second vault on another token: no permission needed.
    let stranger = env.user(0);
    let other: Pubkey = Pubkey::new_from_array([9u8; 32]);
    env.init_vault_as(&stranger, params(&VaultCfg::default(), other, 0)).unwrap();
    let v: reverie_vault::Vault = env.account(&vault_pda(&other, Product::Put, 0));
    assert_eq!(v.creator, stranger.pubkey());
    assert_eq!(v.underlying_mint, other);
    // Same token, product and nonce again is taken; a new nonce is fine.
    assert_err(env.init_vault_as(&stranger, params(&VaultCfg::default(), other, 0)), "already in use");
    env.init_vault_as(&stranger, params(&VaultCfg::default(), other, 1)).unwrap();

    // The creator of the default vault cannot open or settle it: only the protocol keeper.
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 500 * USDC).unwrap();
    let e = env.expiry_in(3600);
    let creator = env.creator.insecure_clone();
    assert_err(env.open_series_as(&creator, SPOT_MICRO, 360_000, 0, e, 5_000, 100), "Unauthorized");
    env.open_series(360_000, 0, e, 5_000, 100).unwrap();
    env.set_time(e);
    assert_err(env.settle_as(&creator, SPOT_MICRO), "Unauthorized");
    env.settle(SPOT_MICRO).unwrap();
}

#[test]
fn vault_params_must_respect_protocol_bounds() {
    let mut env = Env::new(VaultCfg::default());
    let c = env.user(0);
    let mint = Pubkey::new_from_array([11u8; 32]);
    let bad = [
        VaultCfg { min_otm_bps: 99, ..Default::default() },        // strike too close to spot
        VaultCfg { ask_floor_bps: 4, ..Default::default() },       // ask floor too low
        VaultCfg { sale_window: 299, ..Default::default() },       // sale too short
        VaultCfg { sale_window: 3_601, ..Default::default() },     // stale-ask guard
        VaultCfg { spread_cap_bps: 10_001, ..Default::default() },
        VaultCfg { lot_exp: 13, ..Default::default() },
    ];
    for cfg in &bad {
        assert_err(env.init_vault_as(&c, params(cfg, mint, 0)), "BadParams");
    }
    let mut p = params(&VaultCfg::default(), mint, 0);
    p.max_epoch = 8 * 86_400 + 1;
    assert_err(env.init_vault_as(&c, p), "BadParams");
    let mut p = params(&VaultCfg::default(), mint, 0);
    p.coingecko_id = [0u8; 32];
    assert_err(env.init_vault_as(&c, p), "BadParams");
    // At the bounds it is accepted.
    let edge = VaultCfg { min_otm_bps: 100, ask_floor_bps: 5, sale_window: 3_600, ..Default::default() };
    env.init_vault_as(&c, params(&edge, mint, 0)).unwrap();
}

#[test]
fn keeper_and_config_are_admin_controlled() {
    let mut env = Env::new(VaultCfg::default());
    use anchor_lang::{InstructionData, ToAccountMetas};
    // Only the hard-coded ADMIN may create the Config (no front-running init_config).
    let creator = env.creator.insecure_clone();
    let fresh = anchor_lang::prelude::Pubkey::find_program_address(&[reverie_vault::CONFIG_SEED], &reverie_vault::ID).0;
    env.svm.set_account(fresh, solana_account::Account::default()).unwrap();
    let a = reverie_vault::accounts::InitConfig { admin: creator.pubkey(), config: fresh, usdc_mint: env.usdc, system_program: anchor_lang::system_program::ID };
    assert_err(env.send(a.to_account_metas(None), reverie_vault::instruction::InitConfig { keeper: creator.pubkey() }.data(), &[&creator]), "Unauthorized");
    let mut env = Env::new(VaultCfg::default());
    let creator = env.creator.insecure_clone();
    // Only the admin replaces the keeper; the new keeper then runs vaults and the old one cannot.
    let set = |env: &mut Env, signer: &Keypair, k: Pubkey| {
        let a = reverie_vault::accounts::AdminOnly { admin: signer.pubkey(), config: env.config };
        env.send(a.to_account_metas(None), reverie_vault::instruction::SetKeeper { keeper: k }.data(), &[signer])
    };
    assert_err(set(&mut env, &creator, creator.pubkey()), "Unauthorized");
    let new_keeper = env.user(0);
    let admin = env.admin.insecure_clone();
    set(&mut env, &admin, new_keeper.pubkey()).unwrap();
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 500 * USDC).unwrap();
    let e = env.expiry_in(3600);
    assert_err(env.open_series(360_000, 0, e, 5_000, 100), "Unauthorized");
    env.open_series_as(&new_keeper, SPOT_MICRO, 360_000, 0, e, 5_000, 100).unwrap();
}

#[test]
fn many_depositors_never_get_back_more_than_they_put_in() {
    let mut env = Env::new(VaultCfg::default());
    let amounts = [1_234_567u64, 98_765_432, 3_000_001, 777_777_777];
    let users: Vec<_> = amounts.iter().map(|a| env.user(*a)).collect();
    for (u, a) in users.iter().zip(amounts) {
        env.deposit(u, a).unwrap();
    }
    for (i, (u, a)) in users.iter().zip(amounts).enumerate() {
        let back = withdraw_all(&mut env, u);
        assert!(back <= a, "deposited {a}, got {back}");
        // Loss is rounding only, plus ~1,010 micro-USDC for the first depositor (the dead shares).
        let allowed = if i == 0 { 1_100 } else { 10 };
        assert!(back + allowed >= a, "deposited {a}, got {back}");
    }
}

#[test]
fn first_deposit_minimum_and_dust() {
    let mut env = Env::new(VaultCfg::default());
    let alice = env.user(10 * USDC);
    assert_err(env.deposit(&alice, USDC - 1), "DepositTooSmall");
    env.deposit(&alice, USDC).unwrap();
    assert_err(env.withdraw(&alice, 0), "BadShares");
    let s = env.shares_of(&alice);
    assert_err(env.withdraw(&alice, s + 1), "BadShares");
}

#[test]
fn donated_ftokens_do_not_change_the_share_price() {
    let mut env = Env::new(VaultCfg::default());
    let alice = env.user(1_000 * USDC);
    env.deposit(&alice, 100 * USDC).unwrap();
    let v0 = env.vault_state();
    // Someone sends 1,000,000 fTokens straight to the vault's fToken account.
    let (vf, f_mint, vault) = (env.vault_f, env.f_mint, env.vault);
    env.set_token(vf, f_mint, vault, v0.f_balance + 1_000_000_000_000);
    let bob = env.user(1_000 * USDC);
    env.deposit(&bob, 100 * USDC).unwrap();
    let v1 = env.vault_state();
    // Bob's shares are priced on the tracked balance, so he gets about what Alice got.
    let (a, b) = (env.shares_of(&alice) as i128, env.shares_of(&bob) as i128);
    assert!((a + DEAD_SHARES as i128 - b).abs() < 1_000, "alice {a} bob {b}");
    assert!(v1.f_balance < v0.f_balance * 2 + 10_000, "donation not counted");
}
