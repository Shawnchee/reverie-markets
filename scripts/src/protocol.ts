// Client for the permissionless vault program, shared by `pnpm vault` (CLI) and `pnpm keeper`.
// Devnet only. Any token, any product: the vault is found by (underlying mint, product, nonce)
// and its CoinGecko coin id is resolved from the mint.
//
// Devnet demo (labelled everywhere): 1-hour epochs. The ask is the Black-Scholes model price at
// sigma = max(RV7, RV30) from the last 30 days of CoinGecko hourly closes, at the real time to
// expiry, raised to the vault's floor if needed. Settlement is the CoinGecko hourly price at expiry.
import fs from "node:fs";
import path from "node:path";
import { PublicKey, SystemProgram, Transaction, type Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import {
  ATTRIBUTION, CoinGeckoClient, VAULT_PRESETS, capacity, checkEligibility, fetchHourlyPrices, fetchSimplePrices,
  lotExpFor, pricingSigma, quoteSeries, seriesStrikes, type Eligibility, type PresetName, type ProductKind, type Series,
} from "@reverie/core";
import { ROOT, DEVNET_USDC, connection, explorer, loadKeypair, readState, writeState, send } from "./lib.js";
import { lendMarket } from "./spike-lend.js";

export const PROGRAM_ID = new PublicKey("4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4");
export const USDC = new PublicKey(DEVNET_USDC);
const H = 3600;

export const conn = connection();
export const admin = loadKeypair("deployer");
export const keeper = loadKeypair("keeper");
export const bot = loadKeypair("replay-bot");
const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/reverie_vault.json"), "utf8"));
export const programFor = (kp: Keypair) => new Program(idl, new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }));
const reader = programFor(admin);
const acc = () => reader.account as any;

export const PRODUCTS: ProductKind[] = ["put", "putSpread", "callSpread"];
const productArg = (k: ProductKind) => ({ [k]: {} });
const productOf = (p: Record<string, unknown>): ProductKind => Object.keys(p)[0] as ProductKind;

export const configPda = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID)[0];
export const vaultPda = (mint: PublicKey, kind: ProductKind, nonce: number) => PublicKey.findProgramAddressSync(
  [Buffer.from("vault"), mint.toBuffer(), Buffer.from([PRODUCTS.indexOf(kind)]), new BN(nonce).toArrayLike(Buffer, "le", 8)], PROGRAM_ID)[0];
const escrowPda = (vault: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("escrow"), vault.toBuffer()], PROGRAM_ID)[0];
export const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
export const seriesPda = (vault: PublicKey, epoch: number) => PublicKey.findProgramAddressSync([Buffer.from("series"), vault.toBuffer(), new BN(epoch).toArrayLike(Buffer, "le", 8)], PROGRAM_ID)[0];
export const sharesPda = (vault: PublicKey, u: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("shares"), vault.toBuffer(), u.toBuffer()], PROGRAM_ID)[0];
export const positionPda = (series: PublicKey, owner: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("pos"), series.toBuffer(), owner.toBuffer()], PROGRAM_ID)[0];
export const usd = (micro: number | bigint) => `$${(Number(micro) / 1e6).toFixed(6)}`;

/** Thrown when CoinGecko has not published the expiry-hour point yet (retry later). */
export class NotYet extends Error {}

export interface VaultRef {
  address: PublicKey;
  /** Decoded `Vault` account (camelCase fields). */
  v: any;
  coinId: string;
  kind: ProductKind;
  underlying: PublicKey;
  label: string;
}

function toRef(address: PublicKey, v: any): VaultRef {
  const coinId = Buffer.from(v.coingeckoId).toString("ascii").replace(/\0+$/, "");
  const kind = productOf(v.product);
  return { address, v, coinId, kind, underlying: v.underlyingMint, label: `${coinId} ${kind} #${v.nonce}` };
}

export async function loadVault(address: PublicKey): Promise<VaultRef> {
  return toRef(address, await acc().vault.fetch(address));
}

/** Every vault on the program in the current layout (older-layout accounts are skipped). */
export async function listVaults(): Promise<VaultRef[]> {
  // The Program's coder uses the camelCase IDL, like `program.account.*.fetch`.
  const coder = reader.coder.accounts;
  const disc = coder.memcmp("vault");
  const size = coder.size("vault");
  const raw = await conn.getProgramAccounts(PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: disc.bytes! } }, { dataSize: size }] });
  const out: VaultRef[] = [];
  for (const { pubkey, account } of raw) {
    try { out.push(toRef(pubkey, coder.decode("vault", account.data))); } catch { /* old layout */ }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

function record(label: string, sig: string) {
  const s = readState();
  s.txs = { ...(s.txs ?? {}), [label]: sig };
  writeState(s);
  console.log(`  ${label}: ${explorer(sig)}`);
  return sig;
}

// ---------------------------------------------------------------- CoinGecko

let cgClient: CoinGeckoClient | undefined;
export function cg() {
  cgClient ??= new CoinGeckoClient({ cacheDir: path.join(ROOT, "data/cache/raw") });
  if (!cgClient.hasKey) throw new Error("needs COINGECKO_API_KEY (Pro API, server-side) for live prices");
  return cgClient;
}

export interface CoinInfo { coinId: string; symbol: string; name: string; spotUsd: number; marketCapUsd: number | null; volume24hUsd: number | null }
const coinCache = new Map<string, { at: number; info: CoinInfo }>();

/** CoinGecko coin for a Solana mint (`/coins/solana/contract/{mint}`), cached 10 minutes. */
export async function coinByMint(mint: PublicKey): Promise<CoinInfo> {
  const k = mint.toBase58();
  const hit = coinCache.get(k);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.info;
  const r = await cg().get<any>(`/coins/solana/contract/${k}`, {}, { ttlMs: 0 });
  const d = r.data;
  const info: CoinInfo = {
    coinId: d.id, symbol: String(d.symbol ?? "").toUpperCase(), name: d.name,
    spotUsd: d.market_data?.current_price?.usd, marketCapUsd: d.market_data?.market_cap?.usd ?? null, volume24hUsd: d.market_data?.total_volume?.usd ?? null,
  };
  coinCache.set(k, { at: Date.now(), info });
  return info;
}

const closesCache = new Map<string, { at: number; c: number[]; days: number; asOf: string }>();
/** Last 31 days of CoinGecko hourly closes (RV30 needs 721), cached 1 hour per coin. */
export async function hourlyCloses(coinId: string) {
  const hit = closesCache.get(coinId);
  if (hit && Date.now() - hit.at < H * 1000) return hit;
  const now = Math.floor(Date.now() / 1000);
  const s = await fetchHourlyPrices(cg(), coinId, now - 31 * 86_400, now);
  const days = s.t.length > 1 ? (s.t[s.t.length - 1] - s.t[0]) / 86_400 : 0;
  const v = { at: Date.now(), c: s.c, days, asOf: s.fetchedTo };
  closesCache.set(coinId, v);
  return v;
}

export async function eligibility(info: CoinInfo): Promise<Eligibility> {
  const { days } = await hourlyCloses(info.coinId);
  return checkEligibility({ coinId: info.coinId, marketCapUsd: info.marketCapUsd, volume24hUsd: info.volume24hUsd, historyDays: days });
}

/**
 * Why the protocol keeper refuses to run a vault, or null if it will. The creator sets the coin id;
 * the keeper only trusts CoinGecko's own lookup of the mint.
 */
export async function keeperRefusal(ref: VaultRef): Promise<string | null> {
  let info: CoinInfo;
  try { info = await coinByMint(ref.underlying); } catch (e: any) { return `CoinGecko has no coin for mint ${ref.underlying.toBase58()} (${e?.message ?? e})`; }
  if (info.coinId !== ref.coinId) return `vault says coin "${ref.coinId}" but CoinGecko maps the mint to "${info.coinId}"`;
  const want = lotExpFor(info.spotUsd);
  if (Math.abs(want - ref.v.lotExp) > 1) return `lot_exp ${ref.v.lotExp} is far from ${want} for a $${info.spotUsd} token`;
  const el = await eligibility(info);
  if (!el.eligible) return `not eligible: ${el.failReasons.join("; ")}`;
  return null;
}

// ---------------------------------------------------------------- admin and creator

export async function initConfig() {
  const sig = await programFor(admin).methods.initConfig(keeper.publicKey)
    .accountsPartial({ admin: admin.publicKey, config: configPda, usdcMint: USDC, systemProgram: SystemProgram.programId }).rpc();
  record("config.init", sig);
}

async function lendAccounts() {
  const m = await lendMarket(conn, USDC);
  const a = m.accounts;
  return {
    m,
    lend: {
      lendingAdmin: a.lendingAdmin, lending: a.lending, supplyTokenReservesLiquidity: a.supplyTokenReservesLiquidity,
      lendingSupplyPositionOnLiquidity: a.lendingSupplyPositionOnLiquidity, rateModel: a.rateModel, lendVault: a.lendVault,
      liquidity: a.liquidity, liquidityProgram: a.liquidityProgram, rewardsRateModel: a.rewardsRateModel, lendingProgram: a.lendingProgram,
    },
  };
}

/** Permissionless: `creator` makes a vault on `mint`. Refuses tokens the keeper would not run. */
export async function createVault(mint: PublicKey, kind: ProductKind, preset: PresetName, creator: Keypair, nonce = 0, force = false) {
  const info = await coinByMint(mint);
  const el = await eligibility(info);
  console.log(`  ${info.name} (${info.symbol}) -> CoinGecko "${info.coinId}", spot $${info.spotUsd} (${ATTRIBUTION})`);
  for (const c of el.checks) console.log(`  ${c.pass ? "pass" : "FAIL"}  ${c.label}: ${c.measured} (${c.threshold})`);
  if (!el.eligible && !force) throw new Error(`the protocol keeper will not run this token: ${el.failReasons.join("; ")}`);
  const p = VAULT_PRESETS[preset];
  const lotExp = lotExpFor(info.spotUsd);
  const cgId = Buffer.alloc(32);
  if (info.coinId.length > 32) throw new Error("CoinGecko id longer than 32 bytes");
  cgId.write(info.coinId, "ascii");
  const vault = vaultPda(mint, kind, nonce);
  const { m } = await lendAccounts();
  const sig = await programFor(creator).methods.initVault({
    underlyingMint: mint, coingeckoId: Array.from(cgId), product: productArg(kind), nonce: new BN(nonce), lotExp,
    minOtmBps: p.minOtmBps, askFloorBps: p.askFloorBps, spreadCapBps: p.spreadCapBps, saleWindow: p.saleWindow, maxEpoch: p.maxEpoch,
  }).accountsPartial({
    creator: creator.publicKey, vault, config: configPda, usdcMint: USDC, fTokenMint: m.fTokenMint, lending: m.accounts.lending,
    vaultUsdc: ata(vault, USDC), vaultF: ata(vault, m.fTokenMint), escrow: escrowPda(vault),
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  record(`create.${info.coinId}.${kind}.${nonce}`, sig);
  console.log(`  vault ${vault.toBase58()}: ${info.symbol} ${kind}, preset ${preset} (strike ${p.minOtmBps / 100}% from spot), 1 contract = ${10 ** lotExp} ${info.symbol}`);
  return vault;
}

// ---------------------------------------------------------------- depositors

export async function deposit(ref: VaultRef, usdcAmount: number, user: Keypair = admin) {
  const { m, lend } = await lendAccounts();
  const v = ref.address;
  const sig = await programFor(user).methods.deposit(new BN(Math.round(usdcAmount * 1e6))).accountsPartial({
    user: user.publicKey, vault: v, userShares: sharesPda(v, user.publicKey), userUsdc: ata(user.publicKey, USDC),
    vaultUsdc: ata(v, USDC), vaultF: ata(v, m.fTokenMint), usdcMint: USDC, fTokenMint: m.fTokenMint, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  return record(`deposit.${ref.coinId}`, sig);
}

export async function withdraw(ref: VaultRef, user: Keypair = admin) {
  const v = ref.address;
  const p = programFor(user);
  const sh = await (p.account as any).userShares.fetch(sharesPda(v, user.publicKey));
  const { m, lend } = await lendAccounts();
  const sig = await p.methods.withdraw(sh.shares).accountsPartial({
    user: user.publicKey, vault: v, userShares: sharesPda(v, user.publicKey), userUsdc: ata(user.publicKey, USDC),
    vaultUsdc: ata(v, USDC), vaultF: ata(v, m.fTokenMint), usdcMint: USDC, fTokenMint: m.fTokenMint, claimAccount: m.claimAccount, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  return record(`withdraw.${ref.coinId}`, sig);
}

// ---------------------------------------------------------------- keeper

export const fetchSeries = (vault: PublicKey, epoch: number) => acc().series.fetchNullable(seriesPda(vault, epoch));
export const fetchPosition = (vault: PublicKey, epoch: number, owner = bot.publicKey) => acc().buyerPosition.fetchNullable(positionPda(seriesPda(vault, epoch), owner));

function seriesFor(kind: ProductKind, k1: number, k2: number): Series {
  return kind === "put" ? { kind: "put", strike: k1 } : { kind, k1, k2 };
}

/** Protocol keeper opens this epoch's series at the live CoinGecko spot and the model ask. */
export async function open(ref: VaultRef) {
  const v = await acc().vault.fetch(ref.address);
  const { prices } = await fetchSimplePrices(cg(), [ref.coinId]);
  const { usd: spot, last_updated_at } = prices[ref.coinId];
  const ageS = Math.round(Date.now() / 1000 - last_updated_at);
  if (ageS > 300) throw new Error(`CoinGecko ${ref.coinId} spot is ${ageS}s old; refusing to open`);
  const lot = 10 ** v.lotExp;
  const expiry = Math.ceil((Date.now() / 1000 + v.saleWindow + 5 * 60) / H) * H;
  const spotMicro = Math.floor(spot * lot * 1e6);
  const preset = Object.values(VAULT_PRESETS).find((p) => p.minOtmBps === v.minOtmBps) ?? VAULT_PRESETS.demo;
  const { k1, k2 } = seriesStrikes(ref.kind, spotMicro, v.minOtmBps, preset.widthBps);

  const { c, asOf } = await hourlyCloses(ref.coinId);
  const { sigma } = pricingSigma(c);
  const t = (expiry - Date.now() / 1000) / (365 * 86_400);
  // Model in USD per token; strikes per contract / lot.
  const q = quoteSeries(seriesFor(ref.kind, k1 / lot / 1e6, k2 / lot / 1e6), { spot, t, sigma });
  const modelMicro = Math.ceil(q.premium * lot * 1e6);
  const collateral = ref.kind === "put" ? k1 : Math.abs(k2 - k1);
  const floorMicro = Math.ceil((collateral * v.askFloorBps) / 10_000);
  const ask = Math.max(modelMicro, floorMicro);

  const { m } = await lendAccounts();
  const value = Math.floor(Number(v.fBalance) * Number(m.tokenExchangePrice) / 1e12);
  const maxQty = capacity(ref.kind, value, k1, k2, v.spreadCapBps);
  if (maxQty < 1) throw new Error(`vault value ${usd(value)} covers no contract (collateral ${usd(collateral)}); needs deposits`);
  const sig = await programFor(keeper).methods
    .openSeries(new BN(spotMicro), new BN(k1), new BN(k2), new BN(expiry), new BN(ask), new BN(maxQty))
    .accountsPartial({ keeper: keeper.publicKey, config: configPda, vault: ref.address, series: seriesPda(ref.address, Number(v.epoch)), lending: m.accounts.lending, systemProgram: SystemProgram.programId })
    .rpc();
  record(`open.${ref.coinId}.${v.epoch}`, sig);
  return { sig, epoch: Number(v.epoch), spot: spotMicro, k1, k2, expiry, ask, model: modelMicro, floor: floorMicro, sigma, maxQty, probItm: q.probPayout, lot, volAsOf: asOf, spotAgeS: ageS };
}

/** Protocol keeper posts the CoinGecko hourly price at expiry. Throws NotYet until it exists. */
export async function settle(ref: VaultRef, epoch: number) {
  const series = seriesPda(ref.address, epoch);
  const s = await acc().series.fetch(series);
  const expiry = Number(s.expiry);
  if (Date.now() / 1000 < expiry) throw new Error(`not expired: ${new Date(expiry * 1000).toISOString()}`);
  const r = await cg().get<{ prices: [number, number][] }>(`/coins/${ref.coinId}/market_chart/range`, { vs_currency: "usd", from: expiry - H, to: expiry + H, interval: "hourly" }, { ttlMs: 0 });
  const pt = r.data.prices.find(([ms]) => Math.abs(ms / 1000 - expiry) < 60);
  if (!pt) throw new NotYet(`CoinGecko has no ${ref.coinId} hourly point at ${new Date(expiry * 1000).toISOString()} yet`);
  const v = await acc().vault.fetch(ref.address);
  const price = Math.round(pt[1] * 10 ** v.lotExp * 1e6);
  const { m, lend } = await lendAccounts();
  const sig = await programFor(keeper).methods.settle(new BN(price)).accountsPartial({
    keeper: keeper.publicKey, config: configPda, vault: ref.address, series, vaultUsdc: ata(ref.address, USDC), vaultF: ata(ref.address, m.fTokenMint),
    escrow: escrowPda(ref.address), usdcMint: USDC, fTokenMint: m.fTokenMint, claimAccount: m.claimAccount, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  record(`settle.${ref.coinId}.${epoch}`, sig);
  const after = await acc().series.fetch(series);
  return { sig, epoch, price, cgTime: pt[0] / 1000, k1: Number(after.k1), k2: Number(after.k2), payoutPerContract: Number(after.payoutPerContract), sold: Number(after.sold) };
}

// ---------------------------------------------------------------- taker bot (simulated buyer)

async function fundBot() {
  const botUsdc = ata(bot.publicKey, USDC);
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: bot.publicKey, lamports: 200_000_000 }),
    createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, botUsdc, bot.publicKey, USDC),
    createTransferInstruction(ata(admin.publicKey, USDC), botUsdc, admin.publicKey, 1_000_000),
  );
  record("fundBot", await send(conn, tx, [admin]));
}

export async function buy(ref: VaultRef, qty: number, epoch: number) {
  const bal = await conn.getBalance(bot.publicKey);
  if (bal < 50_000_000 || !(await conn.getAccountInfo(ata(bot.publicKey, USDC)))) await fundBot();
  const { m, lend } = await lendAccounts();
  const series = seriesPda(ref.address, epoch);
  const sig = await programFor(bot).methods.buy(new BN(qty)).accountsPartial({
    buyer: bot.publicKey, vault: ref.address, series, position: positionPda(series, bot.publicKey), buyerUsdc: ata(bot.publicKey, USDC),
    vaultUsdc: ata(ref.address, USDC), vaultF: ata(ref.address, m.fTokenMint), usdcMint: USDC, fTokenMint: m.fTokenMint, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  return record(`buy.${ref.coinId}.${epoch}`, sig);
}

export async function claim(ref: VaultRef, epoch: number) {
  const series = seriesPda(ref.address, epoch);
  const sig = await programFor(bot).methods.claim().accountsPartial({
    buyer: bot.publicKey, vault: ref.address, series, position: positionPda(series, bot.publicKey), escrow: escrowPda(ref.address),
    buyerUsdc: ata(bot.publicKey, USDC), tokenProgram: TOKEN_PROGRAM_ID,
  }).rpc();
  return record(`claim.${ref.coinId}.${epoch}`, sig);
}

// ---------------------------------------------------------------- read

export async function status(ref: VaultRef) {
  const v = await acc().vault.fetch(ref.address);
  const { m } = await lendAccounts();
  console.log(`${ref.label}  ${ref.address.toBase58()}`);
  console.log(`  creator ${v.creator.toBase58()}  mint ${ref.underlying.toBase58()}  1 contract = ${10 ** v.lotExp} tokens`);
  console.log(`  epoch ${v.epoch} live ${v.live} paused ${v.paused}  value ~${usd(Number(v.fBalance) * Number(m.tokenExchangePrice) / 1e12)}  escrow owed ${usd(v.escrowOwed)}`);
  for (let e = Math.max(0, Number(v.epoch) - 2); e <= Number(v.epoch); e++) {
    const s = await acc().series.fetchNullable(seriesPda(ref.address, e));
    if (s) console.log(`  series ${e}: K ${usd(s.k1)}${Number(s.k2) ? `/${usd(s.k2)}` : ""} spot@open ${usd(s.spotAtOpen)} ask ${usd(s.ask)} sold ${s.sold}/${s.maxQty} expiry ${new Date(Number(s.expiry) * 1000).toISOString()}${s.settled ? ` settled ${usd(s.settlePrice)} payout ${usd(s.payoutPerContract)}` : ""}`);
  }
}
