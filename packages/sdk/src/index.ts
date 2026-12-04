// @reverie/sdk: the client for the permissionless vault program. Devnet only.
//
// It builds instructions and reads accounts; it never holds a key. The caller signs: a browser
// wallet in the app, a keypair file in the CLI and the keeper. CoinGecko calls are not here,
// because the API key stays server-side: eligibility and coin lookups run in the app's API
// route or in Node (see @reverie/core).
//
//   const rv = new Reverie(connection);
//   const { ix, vault } = await rv.createVaultIx({ creator, mint, coinId, spotUsd, kind: "put", preset: "demo" });
//   await wallet.sendTransaction(rv.tx([ix], creator), connection);
//   await wallet.sendTransaction(rv.tx([await rv.depositIx({ user: creator, vault, usdc: 5 })], creator), connection);
import { Buffer } from "buffer";
import {
  ComputeBudgetProgram, PublicKey, SystemProgram, Transaction,
  type Connection, type TransactionInstruction,
} from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AnchorProvider, BN, Program, type Idl } from "@anchor-lang/core";
import { VAULT_PRESETS, lotExpFor, type PresetName, type ProductKind } from "@reverie/core/vaults";
import idlJson from "../../../idls/reverie_vault.json" with { type: "json" };

export { VAULT_PRESETS, type PresetName, type ProductKind };
export const IDL = idlJson as Idl;
export const PROGRAM_ID = new PublicKey("4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4");
/** Circle's devnet USDC (faucet.circle.com), the only collateral the program accepts (pinned in Config). */
export const USDC_DEVNET = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
/** Jupiter Lend Earn on devnet. Idle vault USDC is supplied here. */
export const LEND_DEVNET = {
  lendingProgram: new PublicKey("7tjE28izRUjzmxC1QNXnNwcc4N82CNYCexf3k8mw67s3"),
  liquidityProgram: new PublicKey("5uDkCoM96pwGYhAUucvCzLfm5UcjVRuxz6gH81RnRBmL"),
};
export const PRODUCTS: ProductKind[] = ["put", "putSpread", "callSpread"];

// ---------------------------------------------------------------- addresses

const pda = (seeds: (Buffer | Uint8Array)[], prog = PROGRAM_ID) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const le8 = (n: number | bigint) => new BN(n.toString()).toArrayLike(Buffer, "le", 8);

export const configPda = () => pda([Buffer.from("config")]);
export const vaultPda = (mint: PublicKey, kind: ProductKind, nonce: number) =>
  pda([Buffer.from("vault"), mint.toBuffer(), Buffer.from([PRODUCTS.indexOf(kind)]), le8(nonce)]);
export const escrowPda = (vault: PublicKey) => pda([Buffer.from("escrow"), vault.toBuffer()]);
export const seriesPda = (vault: PublicKey, epoch: number) => pda([Buffer.from("series"), vault.toBuffer(), le8(epoch)]);
export const sharesPda = (vault: PublicKey, user: PublicKey) => pda([Buffer.from("shares"), vault.toBuffer(), user.toBuffer()]);
export const positionPda = (series: PublicKey, owner: PublicKey) => pda([Buffer.from("pos"), series.toBuffer(), owner.toBuffer()]);
export const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);

/** Jupiter Lend market accounts for `mint` on devnet (the Lend SDK only knows mainnet ids). */
export async function lendMarket(conn: Connection, mint: PublicKey = USDC_DEVNET) {
  const L = LEND_DEVNET;
  const fTokenMint = pda([Buffer.from("f_token_mint"), mint.toBuffer()], L.lendingProgram);
  const lending = pda([Buffer.from("lending"), mint.toBuffer(), fTokenMint.toBuffer()], L.lendingProgram);
  const info = await conn.getAccountInfo(lending);
  if (!info) throw new Error("Jupiter Lend market account missing on this cluster");
  // Lending layout: disc 8 | mint 32 | f_token_mint 32 | lending_id 2 | decimals 1 | rewards_rate_model 32 |
  // liquidity_exchange_price 8 | token_exchange_price 8 | last_update 8 | token_reserves_liquidity 32 | supply_position 32 | bump 1
  const d = Buffer.from(info.data);
  const o = 8 + 32 + 32 + 2 + 1;
  const at = (x: number) => new PublicKey(d.subarray(x, x + 32));
  const supplyTokenReservesLiquidity = at(o + 32 + 24);
  const lendingSupplyPositionOnLiquidity = at(o + 32 + 24 + 32);
  if (!pda([Buffer.from("reserve"), mint.toBuffer()], L.liquidityProgram).equals(supplyTokenReservesLiquidity)
    || !pda([Buffer.from("user_supply_position"), mint.toBuffer(), lending.toBuffer()], L.liquidityProgram).equals(lendingSupplyPositionOnLiquidity)) {
    throw new Error("Jupiter Lend account layout mismatch");
  }
  const liquidity = pda([Buffer.from("liquidity")], L.liquidityProgram);
  const lendingAdmin = pda([Buffer.from("lending_admin")], L.lendingProgram);
  return {
    fTokenMint,
    lending,
    tokenExchangePrice: d.readBigUInt64LE(o + 32 + 8),
    claimAccount: pda([Buffer.from("user_claim"), lendingAdmin.toBuffer(), mint.toBuffer()], L.liquidityProgram),
    /** The `lend` account group the program's deposit/withdraw/settle/buy instructions take. */
    lend: {
      lendingAdmin, lending, supplyTokenReservesLiquidity, lendingSupplyPositionOnLiquidity,
      rateModel: pda([Buffer.from("rate_model"), mint.toBuffer()], L.liquidityProgram),
      lendVault: getAssociatedTokenAddressSync(mint, liquidity, true),
      liquidity, liquidityProgram: L.liquidityProgram, rewardsRateModel: at(o), lendingProgram: L.lendingProgram,
    },
  };
}
export type LendMarket = Awaited<ReturnType<typeof lendMarket>>;

// ---------------------------------------------------------------- decoded accounts

export interface VaultInfo {
  address: PublicKey;
  creator: PublicKey;
  underlying: PublicKey;
  coinId: string;
  kind: ProductKind;
  nonce: number;
  /** One contract = 10^lotExp tokens. */
  lotExp: number;
  minOtmBps: number;
  askFloorBps: number;
  spreadCapBps: number;
  saleWindow: number;
  epoch: number;
  live: boolean;
  paused: boolean;
  totalShares: bigint;
  fBalance: bigint;
  escrowOwed: bigint;
}

export interface SeriesInfo {
  address: PublicKey;
  epoch: number;
  /** Micro-USDC per contract. */
  spotAtOpen: number;
  k1: number;
  k2: number;
  ask: number;
  sold: number;
  maxQty: number;
  expiry: number;
  settled: boolean;
  settlePrice: number;
  payoutPerContract: number;
}

const num = (x: any) => Number(x?.toString?.() ?? x);
const big = (x: any) => BigInt(x?.toString?.() ?? x);

function toVault(address: PublicKey, v: any): VaultInfo {
  return {
    address, creator: v.creator, underlying: v.underlyingMint,
    coinId: Buffer.from(v.coingeckoId).toString("ascii").replace(/\0+$/, ""),
    kind: Object.keys(v.product)[0] as ProductKind, nonce: num(v.nonce), lotExp: v.lotExp,
    minOtmBps: v.minOtmBps, askFloorBps: v.askFloorBps, spreadCapBps: v.spreadCapBps, saleWindow: num(v.saleWindow),
    epoch: num(v.epoch), live: v.live, paused: v.paused,
    totalShares: big(v.totalShares), fBalance: big(v.fBalance), escrowOwed: big(v.escrowOwed),
  };
}

function toSeries(address: PublicKey, s: any): SeriesInfo {
  return {
    address, epoch: num(s.epoch), spotAtOpen: num(s.spotAtOpen), k1: num(s.k1), k2: num(s.k2), ask: num(s.ask),
    sold: num(s.sold), maxQty: num(s.maxQty), expiry: num(s.expiry), settled: s.settled,
    settlePrice: num(s.settlePrice), payoutPerContract: num(s.payoutPerContract),
  };
}

// ---------------------------------------------------------------- client

/** A wallet-less provider: the SDK only builds instructions, the caller signs. */
const readOnlyWallet = {
  publicKey: PublicKey.default,
  signTransaction: async () => { throw new Error("@reverie/sdk does not sign; send the instructions with your wallet"); },
  signAllTransactions: async () => { throw new Error("@reverie/sdk does not sign; send the instructions with your wallet"); },
};

export interface CreateVaultArgs {
  creator: PublicKey;
  mint: PublicKey;
  /** CoinGecko coin id for `mint`, from `/coins/solana/contract/{mint}`. The keeper re-checks it. */
  coinId: string;
  /** CoinGecko spot in USD, used to size one contract (lot) so it is worth at least $0.10. */
  spotUsd: number;
  kind: ProductKind;
  preset?: PresetName;
  /** Omit to take the next free nonce for (mint, kind). */
  nonce?: number;
}

export class Reverie {
  readonly program: Program;
  private lendCache?: { at: number; m: LendMarket };

  constructor(readonly connection: Connection) {
    this.program = new Program(IDL, new AnchorProvider(connection, readOnlyWallet as any, { commitment: "confirmed" }));
  }

  private get acc() { return this.program.account as any; }

  /** Lend accounts, cached 30 s (the exchange price moves slowly). */
  async lend(): Promise<LendMarket> {
    if (!this.lendCache || Date.now() - this.lendCache.at > 30_000) this.lendCache = { at: Date.now(), m: await lendMarket(this.connection) };
    return this.lendCache.m;
  }

  // ---- reads

  /** Every vault in the current account layout, newest layout only. */
  async listVaults(): Promise<VaultInfo[]> {
    const coder = this.program.coder.accounts;
    const raw = await this.connection.getProgramAccounts(PROGRAM_ID, {
      filters: [{ memcmp: { offset: 0, bytes: coder.memcmp("vault").bytes! } }, { dataSize: coder.size("vault") }],
    });
    const out: VaultInfo[] = [];
    for (const { pubkey, account } of raw) {
      try { out.push(toVault(pubkey, coder.decode("vault", account.data))); } catch { /* older layout */ }
    }
    return out;
  }

  async vault(address: PublicKey): Promise<VaultInfo> {
    return toVault(address, await this.acc.vault.fetch(address));
  }

  /** Series 0..epoch (or the last `n`), oldest first. */
  async seriesHistory(v: VaultInfo, n = Infinity): Promise<SeriesInfo[]> {
    const from = Math.max(0, v.epoch - (Number.isFinite(n) ? n : v.epoch + 1) + 1);
    const addrs = Array.from({ length: v.epoch - from + 1 }, (_, i) => seriesPda(v.address, from + i));
    const accs = await this.acc.series.fetchMultiple(addrs);
    return accs.flatMap((s: any, i: number) => (s ? [toSeries(addrs[i], s)] : []));
  }

  /** Vault value in micro-USDC: its Lend fTokens at the current exchange price. */
  async valueMicro(v: VaultInfo): Promise<number> {
    const m = await this.lend();
    return Number((v.fBalance * m.tokenExchangePrice) / 1_000_000_000_000n);
  }

  async sharesOf(vault: PublicKey, user: PublicKey): Promise<bigint> {
    const s = await this.acc.userShares.fetchNullable(sharesPda(vault, user));
    return s ? big(s.shares) : 0n;
  }

  /** The first nonce with no vault yet for (mint, kind). */
  async nextNonce(mint: PublicKey, kind: ProductKind): Promise<number> {
    for (let n = 0; n < 64; n++) if (!(await this.connection.getAccountInfo(vaultPda(mint, kind, n)))) return n;
    throw new Error("no free nonce below 64");
  }

  // ---- instruction builders (anyone)

  async createVaultIx(a: CreateVaultArgs): Promise<{ ix: TransactionInstruction; vault: PublicKey; lotExp: number; nonce: number }> {
    const p = VAULT_PRESETS[a.preset ?? "demo"];
    const nonce = a.nonce ?? (await this.nextNonce(a.mint, a.kind));
    if (a.coinId.length === 0 || a.coinId.length > 32) throw new Error("CoinGecko id must be 1-32 bytes");
    const cgId = Buffer.alloc(32);
    cgId.write(a.coinId, "ascii");
    const lotExp = lotExpFor(a.spotUsd);
    const vault = vaultPda(a.mint, a.kind, nonce);
    const m = await this.lend();
    const ix = await this.program.methods.initVault({
      underlyingMint: a.mint, coingeckoId: Array.from(cgId), product: { [a.kind]: {} }, nonce: new BN(nonce), lotExp,
      minOtmBps: p.minOtmBps, askFloorBps: p.askFloorBps, spreadCapBps: p.spreadCapBps, saleWindow: p.saleWindow, maxEpoch: p.maxEpoch,
    }).accountsPartial({
      creator: a.creator, vault, config: configPda(), usdcMint: USDC_DEVNET, fTokenMint: m.fTokenMint, lending: m.lending,
      vaultUsdc: ata(vault, USDC_DEVNET), vaultF: ata(vault, m.fTokenMint), escrow: escrowPda(vault),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
    return { ix, vault, lotExp, nonce };
  }

  async depositIx(a: { user: PublicKey; vault: PublicKey; usdc: number }): Promise<TransactionInstruction> {
    const m = await this.lend();
    return this.program.methods.deposit(new BN(Math.round(a.usdc * 1e6))).accountsPartial({
      user: a.user, vault: a.vault, userShares: sharesPda(a.vault, a.user), userUsdc: ata(a.user, USDC_DEVNET),
      vaultUsdc: ata(a.vault, USDC_DEVNET), vaultF: ata(a.vault, m.fTokenMint), usdcMint: USDC_DEVNET, fTokenMint: m.fTokenMint, lend: m.lend,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
  }

  /** Withdraw `shares` (default: all of the user's shares). Refused by the program while a series is live. */
  async withdrawIx(a: { user: PublicKey; vault: PublicKey; shares?: bigint }): Promise<TransactionInstruction> {
    const shares = a.shares ?? (await this.sharesOf(a.vault, a.user));
    const m = await this.lend();
    return this.program.methods.withdraw(new BN(shares.toString())).accountsPartial({
      user: a.user, vault: a.vault, userShares: sharesPda(a.vault, a.user), userUsdc: ata(a.user, USDC_DEVNET),
      vaultUsdc: ata(a.vault, USDC_DEVNET), vaultF: ata(a.vault, m.fTokenMint), usdcMint: USDC_DEVNET, fTokenMint: m.fTokenMint,
      claimAccount: m.claimAccount, lend: m.lend,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
  }

  async buyIx(a: { buyer: PublicKey; vault: PublicKey; epoch: number; qty: number }): Promise<TransactionInstruction> {
    const m = await this.lend();
    const series = seriesPda(a.vault, a.epoch);
    return this.program.methods.buy(new BN(a.qty)).accountsPartial({
      buyer: a.buyer, vault: a.vault, series, position: positionPda(series, a.buyer), buyerUsdc: ata(a.buyer, USDC_DEVNET),
      vaultUsdc: ata(a.vault, USDC_DEVNET), vaultF: ata(a.vault, m.fTokenMint), usdcMint: USDC_DEVNET, fTokenMint: m.fTokenMint, lend: m.lend,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
  }

  async claimIx(a: { buyer: PublicKey; vault: PublicKey; epoch: number }): Promise<TransactionInstruction> {
    const series = seriesPda(a.vault, a.epoch);
    return this.program.methods.claim().accountsPartial({
      buyer: a.buyer, vault: a.vault, series, position: positionPda(series, a.buyer), escrow: escrowPda(a.vault),
      buyerUsdc: ata(a.buyer, USDC_DEVNET), tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction();
  }

  // ---- instruction builders (protocol keeper / admin only; the program checks the signer)

  async openSeriesIx(a: { keeper: PublicKey; vault: VaultInfo; spot: number; k1: number; k2: number; expiry: number; ask: number; maxQty: number }) {
    const m = await this.lend();
    return this.program.methods
      .openSeries(new BN(a.spot), new BN(a.k1), new BN(a.k2), new BN(a.expiry), new BN(a.ask), new BN(a.maxQty))
      .accountsPartial({ keeper: a.keeper, config: configPda(), vault: a.vault.address, series: seriesPda(a.vault.address, a.vault.epoch), lending: m.lending, systemProgram: SystemProgram.programId })
      .instruction();
  }

  async settleIx(a: { keeper: PublicKey; vault: PublicKey; epoch: number; price: number }) {
    const m = await this.lend();
    return this.program.methods.settle(new BN(a.price)).accountsPartial({
      keeper: a.keeper, config: configPda(), vault: a.vault, series: seriesPda(a.vault, a.epoch),
      vaultUsdc: ata(a.vault, USDC_DEVNET), vaultF: ata(a.vault, m.fTokenMint), escrow: escrowPda(a.vault),
      usdcMint: USDC_DEVNET, fTokenMint: m.fTokenMint, claimAccount: m.claimAccount, lend: m.lend,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
  }

  async initConfigIx(a: { admin: PublicKey; keeper: PublicKey }) {
    return this.program.methods.initConfig(a.keeper)
      .accountsPartial({ admin: a.admin, config: configPda(), usdcMint: USDC_DEVNET, systemProgram: SystemProgram.programId })
      .instruction();
  }

  /** A transaction with a compute budget, ready for a wallet to sign and send. */
  tx(ixs: TransactionInstruction[], feePayer: PublicKey, cu = 400_000): Transaction {
    const t = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
    t.feePayer = feePayer;
    return t;
  }
}

export const usd = (micro: number | bigint) => `$${(Number(micro) / 1e6).toFixed(6)}`;
