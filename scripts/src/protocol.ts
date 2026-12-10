// Node wrapper around @reverie/sdk for `pnpm vault` (CLI) and `pnpm keeper`: the SDK builds the
// instructions, this file adds keypair signing, the CoinGecko checks (server-side key) and the tx log.
// Devnet only. Any token, any product: the vault is found by (underlying mint, product, nonce)
// and its CoinGecko coin id is resolved from the mint.
//
// Devnet demo (labelled everywhere): 1-hour epochs. The ask is the Black-Scholes model price at
// sigma = max(RV7, RV30) from the last 30 days of CoinGecko hourly closes, at the real time to
// expiry, raised to the vault's floor if needed. Settlement is the CoinGecko hourly price at expiry.
import fs from "node:fs";
import path from "node:path";
import { PublicKey, SystemProgram, Transaction, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } from "@solana/spl-token";
import {
  PRODUCTS, PROGRAM_ID, Reverie, USDC_DEVNET, ata, configPda, positionPda, seriesPda, sharesPda, vaultPda, usd,
} from "@reverie/sdk";
import {
  ATTRIBUTION, CoinGeckoClient, VAULT_PRESETS, capacity, coinByMint as cgCoinByMint, eligibilityOf, fetchOnchainLiquidity, fetchSimplePrices, hourlyHistory, poolCapQty,
  type CoinInfo,
  lotExpFor, pricingSigma, quoteSeries, seriesStrikes, type Eligibility, type PresetName, type ProductKind, type Series,
} from "@reverie/core";
import { ROOT, connection, explorer, loadKeypair, readState, writeState, send } from "./lib.js";

export { PRODUCTS, PROGRAM_ID, ata, configPda, positionPda, seriesPda, sharesPda, vaultPda, usd };
export const USDC = USDC_DEVNET;
const H = 3600;

export const conn = connection();
export const admin = loadKeypair("deployer");
export const keeper = loadKeypair("keeper");
export const bot = loadKeypair("replay-bot");
export const rv = new Reverie(conn);
const reader = rv.program;
const acc = () => reader.account as any;
const productOf = (p: Record<string, unknown>): ProductKind => Object.keys(p)[0] as ProductKind;
/** Sign with `signer` and send `ixs` (the SDK adds the compute budget). */
const run = (ixs: TransactionInstruction[], signer: Keypair) => send(conn, rv.tx(ixs, signer.publicKey), [signer]);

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

export type { CoinInfo };
const coinCache = new Map<string, { at: number; info: CoinInfo }>();

/** CoinGecko coin for a Solana mint (`/coins/solana/contract/{mint}`), cached 10 minutes. */
export async function coinByMint(mint: PublicKey): Promise<CoinInfo> {
  const k = mint.toBase58();
  const hit = coinCache.get(k);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.info;
  const info = await cgCoinByMint(cg(), k);
  coinCache.set(k, { at: Date.now(), info });
  return info;
}

const closesCache = new Map<string, { at: number; c: number[]; days: number; asOf: string }>();
/** Last 31 days of CoinGecko hourly closes (RV30 needs 721), cached 1 hour per coin. */
export async function hourlyCloses(coinId: string) {
  const hit = closesCache.get(coinId);
  if (hit && Date.now() - hit.at < H * 1000) return hit;
  const h = await hourlyHistory(cg(), coinId);
  const v = { at: Date.now(), c: h.c, days: h.days, asOf: h.asOf };
  closesCache.set(coinId, v);
  return v;
}

const poolCache = new Map<string, { at: number; reserveUsd: number | null; pools: number; asOf: string | null }>();
/**
 * Counted Solana DEX pool reserves for a mint (CoinGecko on-chain API), cached 1 hour. Fails closed: if the
 * endpoint errors, a disk copy under 24 h old is used, otherwise null, which the liquidity rule refuses.
 */
export async function poolLiquidity(mint: PublicKey) {
  const k = mint.toBase58();
  const hit = poolCache.get(k);
  // A failed lookup is retried after 5 minutes, a good one after an hour.
  if (hit && Date.now() - hit.at < (hit.reserveUsd == null ? 5 * 60 : H) * 1000) return hit;
  let v: { at: number; reserveUsd: number | null; pools: number; asOf: string | null };
  try {
    const l = await fetchOnchainLiquidity(cg(), k);
    v = { at: Date.now(), reserveUsd: l.countedReserveUsd, pools: l.countedPools, asOf: l.fetchedAt };
  } catch {
    try {
      const l = await fetchOnchainLiquidity(cg(), k, 86_400_000);
      v = { at: Date.now(), reserveUsd: l.countedReserveUsd, pools: l.countedPools, asOf: l.fetchedAt };
    } catch {
      v = { at: Date.now(), reserveUsd: null, pools: 0, asOf: null };
    }
  }
  poolCache.set(k, v);
  return v;
}

export async function eligibility(info: CoinInfo, mint: PublicKey): Promise<Eligibility> {
  const [closes, pool] = await Promise.all([hourlyCloses(info.coinId), poolLiquidity(mint)]);
  return eligibilityOf(info, closes.days, pool.reserveUsd);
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
  const el = await eligibility(info, ref.underlying);
  if (!el.eligible) return `not eligible: ${el.failReasons.join("; ")}`;
  return null;
}

// ---------------------------------------------------------------- admin and creator

export async function initConfig() {
  const sig = await run([await rv.initConfigIx({ admin: admin.publicKey, keeper: keeper.publicKey })], admin);
  record("config.init", sig);
}

async function lendAccounts() {
  const m = await rv.lend();
  return { m };
}

/** Permissionless: `creator` makes a vault on `mint`. Refuses tokens the keeper would not run. */
export async function createVault(mint: PublicKey, kind: ProductKind, preset: PresetName, creator: Keypair, nonce = 0, force = false) {
  const info = await coinByMint(mint);
  const el = await eligibility(info, mint);
  console.log(`  ${info.name} (${info.symbol}) -> CoinGecko "${info.coinId}", spot $${info.spotUsd} (${ATTRIBUTION})`);
  for (const c of el.checks) console.log(`  ${c.pass ? "pass" : "FAIL"}  ${c.label}: ${c.measured} (${c.threshold})`);
  if (!el.eligible && !force) throw new Error(`the protocol keeper will not run this token: ${el.failReasons.join("; ")}`);
  const p = VAULT_PRESETS[preset];
  const { ix, vault, lotExp } = await rv.createVaultIx({ creator: creator.publicKey, mint, coinId: info.coinId, spotUsd: info.spotUsd, kind, preset, nonce });
  const sig = await run([ix], creator);
  record(`create.${info.coinId}.${kind}.${nonce}`, sig);
  console.log(`  vault ${vault.toBase58()}: ${info.symbol} ${kind}, preset ${preset} (strike ${p.minOtmBps / 100}% from spot), 1 contract = ${10 ** lotExp} ${info.symbol}`);
  return vault;
}

// ---------------------------------------------------------------- depositors

export async function deposit(ref: VaultRef, usdcAmount: number, user: Keypair = admin) {
  const sig = await run([await rv.depositIx({ user: user.publicKey, vault: ref.address, usdc: usdcAmount })], user);
  return record(`deposit.${ref.coinId}`, sig);
}

export async function withdraw(ref: VaultRef, user: Keypair = admin) {
  const sig = await run([await rv.withdrawIx({ user: user.publicKey, vault: ref.address })], user);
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
  const capacityQty = capacity(ref.kind, value, k1, k2, v.spreadCapBps);
  if (capacityQty < 1) throw new Error(`vault value ${usd(value)} covers no contract (collateral ${usd(collateral)}); needs deposits`);
  // Liquidity cap: a series' notional (spot × contracts) stays under a small fraction of DEX pool reserves.
  const pool = await poolLiquidity(ref.underlying);
  if (pool.reserveUsd == null) throw new Error("CoinGecko on-chain pool liquidity unavailable; refusing to open (fails closed)");
  const poolCap = poolCapQty(pool.reserveUsd, spotMicro / 1e6);
  if (poolCap < 1) throw new Error(`pool liquidity $${Math.round(pool.reserveUsd)} allows no contract`);
  const maxQty = Math.min(capacityQty, poolCap);
  const vi = await rv.vault(ref.address);
  const sig = await run([await rv.openSeriesIx({ keeper: keeper.publicKey, vault: vi, spot: spotMicro, k1, k2, expiry, ask, maxQty })], keeper);
  record(`open.${ref.coinId}.${v.epoch}`, sig);
  return { sig, epoch: Number(v.epoch), spot: spotMicro, k1, k2, expiry, ask, model: modelMicro, floor: floorMicro, sigma, maxQty, capacityQty, poolCapQty: poolCap, poolReserveUsd: pool.reserveUsd, capBinds: poolCap < capacityQty, probItm: q.probPayout, lot, volAsOf: asOf, spotAgeS: ageS };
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
  const sig = await run([await rv.settleIx({ keeper: keeper.publicKey, vault: ref.address, epoch, price })], keeper);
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
  const sig = await run([await rv.buyIx({ buyer: bot.publicKey, vault: ref.address, epoch, qty })], bot);
  return record(`buy.${ref.coinId}.${epoch}`, sig);
}

export async function claim(ref: VaultRef, epoch: number) {
  const sig = await run([await rv.claimIx({ buyer: bot.publicKey, vault: ref.address, epoch })], bot);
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
