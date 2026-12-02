//! LiteSVM harness: our program plus the real Jupiter Lend and Liquidity programs and the devnet
//! USDC market accounts (snapshot by `pnpm fixtures`). Test USDC is written straight into token
//! accounts; Pyth price accounts are built with the SDK's own struct.
#![allow(dead_code)]
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{prelude::*, AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas};
use base64::Engine;
use litesvm::LiteSVM;
use pyth_solana_receiver_sdk::price_update::{PriceFeedMessage, PriceUpdateV2, VerificationLevel};
use reverie_vault::{accounts as ra, instruction as ri, math::Product, InitParams, Vault};
use solana_account::Account;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use std::{fs, path::PathBuf};

pub const TOKEN_PROGRAM: Pubkey = anchor_spl::token::ID;
pub const ATA_PROGRAM: Pubkey = anchor_spl::associated_token::ID;
pub const FEED: [u8; 32] = [7u8; 32];
pub const USDC: u64 = 1_000_000;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn fixture(name: &str) -> (Pubkey, Account) {
    let p = root().join(format!("tests/fixtures/lend/accounts/{name}.json"));
    let j: serde_json::Value = serde_json::from_str(&fs::read_to_string(&p).unwrap_or_else(|_| panic!("missing {p:?}: run `pnpm fixtures`"))).unwrap();
    let key: Pubkey = j["pubkey"].as_str().unwrap().parse().unwrap();
    let acc = Account {
        lamports: j["lamports"].as_u64().unwrap(),
        data: base64::engine::general_purpose::STANDARD.decode(j["data"].as_str().unwrap()).unwrap(),
        owner: j["owner"].as_str().unwrap().parse().unwrap(),
        executable: false,
        rent_epoch: 0,
    };
    (key, acc)
}

pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[owner.as_ref(), TOKEN_PROGRAM.as_ref(), mint.as_ref()], &ATA_PROGRAM).0
}

pub struct Env {
    pub svm: LiteSVM,
    pub curator: Keypair,
    pub keeper: Keypair,
    pub usdc: Pubkey,
    pub f_mint: Pubkey,
    pub lend: ra::LendMarket,
    pub claim_account: Pubkey,
    pub pyth: Pubkey,
    pub vault: Pubkey,
    pub vault_usdc: Pubkey,
    pub vault_f: Pubkey,
    pub escrow: Pubkey,
    pub now: i64,
}

pub struct VaultCfg {
    pub product: Product,
    pub lot_exp: u8,
    pub min_otm_bps: u16,
    pub ask_floor_bps: u16,
    pub spread_cap_bps: u16,
    pub sale_window: u32,
}

impl Default for VaultCfg {
    fn default() -> Self {
        Self { product: Product::Put, lot_exp: 0, min_otm_bps: 500, ask_floor_bps: 100, spread_cap_bps: 2_500, sale_window: 600 }
    }
}

impl Env {
    pub fn new(cfg: VaultCfg) -> Self {
        let mut svm = LiteSVM::new();
        let r = root();
        svm.add_program_from_file(reverie_vault::ID, r.join("target/deploy/reverie_vault.so")).expect("build the program first: pnpm build:program");
        svm.add_program_from_file(reverie_vault::lending::ID, r.join("tests/fixtures/lend/programs/lending.so")).expect("run `pnpm fixtures`");
        let liq_program: Pubkey = "5uDkCoM96pwGYhAUucvCzLfm5UcjVRuxz6gH81RnRBmL".parse().unwrap();
        svm.add_program_from_file(liq_program, r.join("tests/fixtures/lend/programs/liquidity.so")).unwrap();

        let mut keys = std::collections::HashMap::new();
        for n in ["usdc_mint", "f_token_mint", "claim_account", "lending_admin", "lending", "supply_token_reserves_liquidity",
                  "lending_supply_position_on_liquidity", "rate_model", "lend_vault", "liquidity", "rewards_rate_model"] {
            let (k, a) = fixture(n);
            svm.set_account(k, a.clone()).unwrap();
            keys.insert(n, (k, a));
        }
        // Clock just after the snapshot's last Lend update, so interest math moves forward.
        let lending_data = &keys["lending"].1.data;
        let last = u64::from_le_bytes(lending_data[8 + 32 + 32 + 2 + 1 + 32 + 16..][..8].try_into().unwrap()) as i64;
        let now = (last / 3600 + 1) * 3600 + 60;

        let curator = Keypair::new();
        let keeper = Keypair::new();
        svm.airdrop(&curator.pubkey(), 100_000_000_000).unwrap();
        svm.airdrop(&keeper.pubkey(), 100_000_000_000).unwrap();
        let usdc = keys["usdc_mint"].0;
        let f_mint = keys["f_token_mint"].0;
        let lend = ra::LendMarket {
            lending_admin: keys["lending_admin"].0,
            lending: keys["lending"].0,
            supply_token_reserves_liquidity: keys["supply_token_reserves_liquidity"].0,
            lending_supply_position_on_liquidity: keys["lending_supply_position_on_liquidity"].0,
            rate_model: keys["rate_model"].0,
            lend_vault: keys["lend_vault"].0,
            liquidity: keys["liquidity"].0,
            liquidity_program: liq_program,
            rewards_rate_model: keys["rewards_rate_model"].0,
            lending_program: reverie_vault::lending::ID,
        };
        let (vault, _) = Pubkey::find_program_address(
            &[reverie_vault::VAULT_SEED, &FEED, &[cfg.product as u8], &0u64.to_le_bytes()], &reverie_vault::ID);
        let (escrow, _) = Pubkey::find_program_address(&[reverie_vault::ESCROW_SEED, vault.as_ref()], &reverie_vault::ID);
        let mut env = Env {
            svm, curator, keeper, usdc, f_mint, lend, claim_account: keys["claim_account"].0,
            pyth: Pubkey::new_unique(), vault, vault_usdc: ata(&vault, &usdc), vault_f: ata(&vault, &f_mint), escrow, now,
        };
        env.set_time(now);
        let mut cg = [0u8; 32];
        cg[..23].copy_from_slice(b"jupiter-exchange-solana");
        let p = InitParams {
            keeper: env.keeper.pubkey(), pyth_feed_id: FEED, coingecko_id: cg, product: cfg.product, nonce: 0,
            lot_exp: cfg.lot_exp, min_otm_bps: cfg.min_otm_bps, ask_floor_bps: cfg.ask_floor_bps, max_conf_bps: 200,
            spread_cap_bps: cfg.spread_cap_bps, max_price_age: 60, sale_window: cfg.sale_window, max_epoch: 8 * 86_400,
        };
        let accs = ra::InitVault {
            curator: env.curator.pubkey(), vault, usdc_mint: usdc, f_token_mint: f_mint, lending: env.lend.lending,
            vault_usdc: env.vault_usdc, vault_f: env.vault_f, escrow,
            token_program: TOKEN_PROGRAM, associated_token_program: ATA_PROGRAM, system_program: anchor_lang::system_program::ID,
        };
        let curator = env.curator.insecure_clone();
        env.send(accs.to_account_metas(None), ri::InitVault { p }.data(), &[&curator]).expect("init_vault");
        env
    }

    pub fn set_time(&mut self, t: i64) {
        self.now = t;
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp = t;
        c.slot += 10;
        self.svm.set_sysvar(&c);
        self.svm.expire_blockhash();
    }

    /// Sends one instruction (with a 1.4M CU limit) signed by `signers[0]` as fee payer.
    pub fn send(&mut self, metas: Vec<AccountMeta>, data: Vec<u8>, signers: &[&Keypair]) -> std::result::Result<Vec<String>, String> {
        let ix = Instruction { program_id: reverie_vault::ID, accounts: metas, data };
        let cu = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);
        let tx = Transaction::new_signed_with_payer(&[cu, ix], Some(&signers[0].pubkey()), signers, self.svm.latest_blockhash());
        let r = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        match r {
            Ok(m) => Ok(m.logs),
            Err(e) => Err(format!("{:?}\n{}", e.err, e.meta.logs.join("\n"))),
        }
    }

    pub fn user(&mut self, usdc: u64) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
        let a = ata(&k.pubkey(), &self.usdc);
        self.set_token(a, self.usdc, k.pubkey(), usdc);
        k
    }

    /// Writes an initialized SPL token account (165 bytes) with `amount`.
    pub fn set_token(&mut self, addr: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) {
        let mut d = vec![0u8; 165];
        d[..32].copy_from_slice(mint.as_ref());
        d[32..64].copy_from_slice(owner.as_ref());
        d[64..72].copy_from_slice(&amount.to_le_bytes());
        d[108] = 1; // AccountState::Initialized
        self.svm.set_account(addr, Account { lamports: 2_039_280, data: d, owner: TOKEN_PROGRAM, executable: false, rent_epoch: 0 }).unwrap();
    }

    pub fn token_balance(&self, addr: &Pubkey) -> u64 {
        self.svm.get_account(addr).map(|a| u64::from_le_bytes(a.data[64..72].try_into().unwrap())).unwrap_or(0)
    }

    pub fn usdc_of(&self, k: &Keypair) -> u64 {
        self.token_balance(&ata(&k.pubkey(), &self.usdc))
    }

    pub fn vault_state(&self) -> Vault {
        let a = self.svm.get_account(&self.vault).unwrap();
        Vault::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    pub fn account<T: AccountDeserialize>(&self, k: &Pubkey) -> T {
        let a = self.svm.get_account(k).unwrap();
        T::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    /// Writes a Pyth PriceUpdateV2 at `self.pyth`, owned by the receiver.
    pub fn set_pyth(&mut self, price: i64, conf: u64, expo: i32, publish_time: i64, full: bool, feed: [u8; 32]) {
        let u = PriceUpdateV2 {
            write_authority: Pubkey::new_unique(),
            verification_level: if full { VerificationLevel::Full } else { VerificationLevel::Partial { num_signatures: 5 } },
            price_message: PriceFeedMessage {
                feed_id: feed, price, conf, exponent: expo, publish_time, prev_publish_time: publish_time - 1, ema_price: price, ema_conf: conf,
            },
            posted_slot: 1,
        };
        let mut data = Vec::new();
        u.try_serialize(&mut data).unwrap();
        data.resize(PriceUpdateV2::LEN, 0);
        self.svm.set_account(self.pyth, Account { lamports: 10_000_000, data, owner: pyth_solana_receiver_sdk::ID, executable: false, rent_epoch: 0 }).unwrap();
    }

    pub fn shares_pda(&self, user: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(&[reverie_vault::SHARES_SEED, self.vault.as_ref(), user.as_ref()], &reverie_vault::ID).0
    }

    pub fn series_pda(&self, epoch: u64) -> Pubkey {
        Pubkey::find_program_address(&[reverie_vault::SERIES_SEED, self.vault.as_ref(), &epoch.to_le_bytes()], &reverie_vault::ID).0
    }

    pub fn position_pda(&self, series: &Pubkey, buyer: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(&[reverie_vault::POSITION_SEED, series.as_ref(), buyer.as_ref()], &reverie_vault::ID).0
    }

    // ------------------------------------------------------------ instruction helpers

    pub fn deposit(&mut self, user: &Keypair, amount: u64) -> std::result::Result<Vec<String>, String> {
        let a = ra::Deposit {
            user: user.pubkey(), vault: self.vault, user_shares: self.shares_pda(&user.pubkey()),
            user_usdc: ata(&user.pubkey(), &self.usdc), vault_usdc: self.vault_usdc, vault_f: self.vault_f,
            usdc_mint: self.usdc, f_token_mint: self.f_mint, lend: self.lend.clone(),
            token_program: TOKEN_PROGRAM, associated_token_program: ATA_PROGRAM, system_program: anchor_lang::system_program::ID,
        };
        self.send(a.to_account_metas(None), ri::Deposit { amount }.data(), &[user])
    }

    pub fn withdraw(&mut self, user: &Keypair, shares: u64) -> std::result::Result<Vec<String>, String> {
        let a = ra::Withdraw {
            user: user.pubkey(), vault: self.vault, user_shares: self.shares_pda(&user.pubkey()),
            user_usdc: ata(&user.pubkey(), &self.usdc), vault_usdc: self.vault_usdc, vault_f: self.vault_f,
            usdc_mint: self.usdc, f_token_mint: self.f_mint, claim_account: self.claim_account, lend: self.lend.clone(),
            token_program: TOKEN_PROGRAM, associated_token_program: ATA_PROGRAM, system_program: anchor_lang::system_program::ID,
        };
        self.send(a.to_account_metas(None), ri::Withdraw { shares }.data(), &[user])
    }

    pub fn shares_of(&self, user: &Keypair) -> u64 {
        self.svm.get_account(&self.shares_pda(&user.pubkey()))
            .map(|a| reverie_vault::UserShares::try_deserialize(&mut a.data.as_slice()).unwrap().shares).unwrap_or(0)
    }

    pub fn open_series_as(&mut self, signer: &Keypair, k1: u64, k2: u64, expiry: i64, ask: u64, max_qty: u64) -> std::result::Result<Vec<String>, String> {
        let epoch = self.vault_state().epoch;
        let a = ra::OpenSeries {
            keeper: signer.pubkey(), vault: self.vault, series: self.series_pda(epoch), price_update: self.pyth,
            lending: self.lend.lending, system_program: anchor_lang::system_program::ID,
        };
        self.send(a.to_account_metas(None), ri::OpenSeries { k1, k2, expiry, ask, max_qty }.data(), &[signer])
    }

    pub fn open_series(&mut self, k1: u64, k2: u64, expiry: i64, ask: u64, max_qty: u64) -> std::result::Result<Vec<String>, String> {
        let k = self.keeper.insecure_clone();
        self.open_series_as(&k, k1, k2, expiry, ask, max_qty)
    }

    pub fn buy(&mut self, buyer: &Keypair, qty: u64) -> std::result::Result<Vec<String>, String> {
        let epoch = self.vault_state().epoch;
        let series = self.series_pda(epoch);
        let a = ra::Buy {
            buyer: buyer.pubkey(), vault: self.vault, series, position: self.position_pda(&series, &buyer.pubkey()),
            buyer_usdc: ata(&buyer.pubkey(), &self.usdc), vault_usdc: self.vault_usdc, vault_f: self.vault_f,
            usdc_mint: self.usdc, f_token_mint: self.f_mint, lend: self.lend.clone(),
            token_program: TOKEN_PROGRAM, associated_token_program: ATA_PROGRAM, system_program: anchor_lang::system_program::ID,
        };
        self.send(a.to_account_metas(None), ri::Buy { qty }.data(), &[buyer])
    }

    pub fn settle_as(&mut self, signer: &Keypair, price: u64) -> std::result::Result<Vec<String>, String> {
        let epoch = self.vault_state().epoch;
        let a = ra::Settle {
            keeper: signer.pubkey(), vault: self.vault, series: self.series_pda(epoch), vault_usdc: self.vault_usdc,
            vault_f: self.vault_f, escrow: self.escrow, usdc_mint: self.usdc, f_token_mint: self.f_mint,
            claim_account: self.claim_account, lend: self.lend.clone(),
            token_program: TOKEN_PROGRAM, associated_token_program: ATA_PROGRAM, system_program: anchor_lang::system_program::ID,
        };
        self.send(a.to_account_metas(None), ri::Settle { price }.data(), &[signer])
    }

    pub fn settle(&mut self, price: u64) -> std::result::Result<Vec<String>, String> {
        let k = self.keeper.insecure_clone();
        self.settle_as(&k, price)
    }

    pub fn claim(&mut self, buyer: &Keypair, epoch: u64) -> std::result::Result<Vec<String>, String> {
        let series = self.series_pda(epoch);
        let a = ra::Claim {
            buyer: buyer.pubkey(), vault: self.vault, series, position: self.position_pda(&series, &buyer.pubkey()),
            escrow: self.escrow, buyer_usdc: ata(&buyer.pubkey(), &self.usdc), token_program: TOKEN_PROGRAM,
        };
        self.send(a.to_account_metas(None), ri::Claim {}.data(), &[buyer])
    }

    pub fn set_paused(&mut self, paused: bool) -> std::result::Result<Vec<String>, String> {
        let a = ra::CuratorOnly { curator: self.curator.pubkey(), vault: self.vault };
        let c = self.curator.insecure_clone();
        self.send(a.to_account_metas(None), ri::SetPaused { paused }.data(), &[&c])
    }

    /// Next whole hour at least `secs` from now.
    pub fn expiry_in(&self, secs: i64) -> i64 {
        ((self.now + secs) / 3600 + 1) * 3600
    }
}

pub fn assert_err(r: std::result::Result<Vec<String>, String>, needle: &str) {
    match r {
        Ok(logs) => panic!("expected error containing {needle:?}, got success:\n{}", logs.join("\n")),
        Err(e) => assert!(e.contains(needle), "expected {needle:?} in:\n{e}"),
    }
}
