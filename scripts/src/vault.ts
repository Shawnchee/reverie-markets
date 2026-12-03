// Demo vault client shared by `pnpm epoch` (manual) and the keeper loop. Devnet only.
//
// Demo parameters (labelled): 1-hour epochs, so the strike rule is 1% OTM and the ask floor 5 bps;
// a weekly vault uses 10% OTM and a higher floor. The ask is the Black-Scholes model price at
// sigma = max(RV7, RV30) from cached CoinGecko hourly closes and the real time to expiry.
import fs from "node:fs";
import path from "node:path";
import { PublicKey, SystemProgram, Transaction, type Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import { ATTRIBUTION, CoinGeckoClient, MODEL_LABEL, coinBySymbol, fetchSimplePrices, pricingSigma, quoteSeries } from "@reverie/core";
import { ROOT, DEVNET_USDC, connection, explorer, loadKeypair, readState, writeState, send } from "./lib.js";
import { lendMarket } from "./spike-lend.js";

export const PROGRAM_ID = new PublicKey("4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4");
export const USDC = new PublicKey(DEVNET_USDC);
export const COIN = coinBySymbol("JUP")!;
const FEED_HEX = COIN.pythFeedId!;
const NONCE = 2; // demo vault (nonce 1 was made with the Pyth-at-open layout)
export const DEMO = { lotExp: 0, minOtmBps: 100, askFloorBps: 5, spreadCapBps: 2_500, saleWindow: 900, maxEpoch: 8 * 86_400 };
const H = 3600;

export const conn = connection();
export const deployer = loadKeypair("deployer");
export const keeper = loadKeypair("keeper");
export const bot = loadKeypair("replay-bot");
const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/reverie_vault.json"), "utf8"));
export const programFor = (kp: Keypair) => new Program(idl, new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }));

export const vault = PublicKey.findProgramAddressSync(
  [Buffer.from("vault"), Buffer.from(FEED_HEX, "hex"), Buffer.from([0]), new BN(NONCE).toArrayLike(Buffer, "le", 8)], PROGRAM_ID)[0];
export const escrow = PublicKey.findProgramAddressSync([Buffer.from("escrow"), vault.toBuffer()], PROGRAM_ID)[0];
export const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
export const seriesPda = (epoch: number) => PublicKey.findProgramAddressSync([Buffer.from("series"), vault.toBuffer(), new BN(epoch).toArrayLike(Buffer, "le", 8)], PROGRAM_ID)[0];
export const positionPda = (series: PublicKey, owner: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("pos"), series.toBuffer(), owner.toBuffer()], PROGRAM_ID)[0];
export const sharesPda = (u: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("shares"), vault.toBuffer(), u.toBuffer()], PROGRAM_ID)[0];
export const usd = (micro: number | bigint) => `$${(Number(micro) / 1e6).toFixed(6)}`;

/** Thrown when CoinGecko has not published the expiry-hour point yet (retry later). */
export class NotYet extends Error {}

export function log(label: string, sig: string) {
  const s = readState();
  s.txs = { ...(s.txs ?? {}), [`epoch.${label}`]: sig };
  s.demoVault = vault.toBase58();
  writeState(s);
  console.log(`  ${label}: ${explorer(sig)}`);
  return sig;
}

export const accounts = () => programFor(deployer).account as any;
export const fetchSeries = (epoch: number) => accounts().series.fetchNullable(seriesPda(epoch));
export const fetchPosition = (epoch: number, owner = bot.publicKey) => accounts().buyerPosition.fetchNullable(positionPda(seriesPda(epoch), owner));

export async function lendAccounts() {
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

export async function vaultState(p = programFor(deployer)) {
  return (p.account as any).vault.fetch(vault);
}

export async function init() {
  const { m } = await lendAccounts();
  const cg = Buffer.alloc(32);
  cg.write(COIN.coinId, "ascii");
  const p = programFor(deployer);
  const sig = await p.methods.initVault({
    keeper: keeper.publicKey, pythFeedId: Array.from(Buffer.from(FEED_HEX, "hex")), coingeckoId: Array.from(cg),
    product: { put: {} }, nonce: new BN(NONCE), lotExp: DEMO.lotExp, minOtmBps: DEMO.minOtmBps, askFloorBps: DEMO.askFloorBps,
    spreadCapBps: DEMO.spreadCapBps, saleWindow: DEMO.saleWindow, maxEpoch: DEMO.maxEpoch,
  }).accountsPartial({
    curator: deployer.publicKey, vault, usdcMint: USDC, fTokenMint: m.fTokenMint, lending: m.accounts.lending,
    vaultUsdc: ata(vault, USDC), vaultF: ata(vault, m.fTokenMint), escrow,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  log("init", sig);
  console.log(`  vault ${vault.toBase58()} (JUP put, demo 1-hour epochs, nonce ${NONCE})`);
}

export async function deposit(usdcAmount: number) {
  const { m, lend } = await lendAccounts();
  const p = programFor(deployer);
  const sig = await p.methods.deposit(new BN(Math.round(usdcAmount * 1e6))).accountsPartial({
    user: deployer.publicKey, vault, userShares: sharesPda(deployer.publicKey), userUsdc: ata(deployer.publicKey, USDC),
    vaultUsdc: ata(vault, USDC), vaultF: ata(vault, m.fTokenMint), usdcMint: USDC, fTokenMint: m.fTokenMint, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  log("deposit", sig);
}

/** Model ask from cached CoinGecko closes (keyless) at the real time to expiry. */
export function modelQuote(spot: number, strike: number, expiry: number) {
  const file = path.join(ROOT, "data/cache/coins/jup/prices-hourly.json");
  const cached = JSON.parse(fs.readFileSync(file, "utf8"));
  const { sigma, rv7, rv30 } = pricingSigma(cached.c);
  const t = (expiry - Date.now() / 1000) / (365 * 86_400);
  const q = quoteSeries({ kind: "put", strike }, { spot, t, sigma });
  return { q, sigma, rv7, rv30, t, dataAsOf: cached.fetchedTo as string };
}

export async function open() {
  const v = await vaultState();
  const cg = new CoinGeckoClient({ cacheDir: path.join(ROOT, "data/cache/raw") });
  if (!cg.hasKey) throw new Error("open needs COINGECKO_API_KEY (Pro API) for a live spot");
  const { prices } = await fetchSimplePrices(cg, [COIN.coinId]);
  const { usd: spot, last_updated_at } = prices[COIN.coinId];
  const ageS = Math.round(Date.now() / 1000 - last_updated_at);
  if (ageS > 300) throw new Error(`CoinGecko spot is ${ageS}s old; refusing to open`);
  // Expiry: the next whole hour at least 20 minutes away (sale window 15 min + margin).
  const expiry = Math.ceil((Date.now() / 1000 + 20 * 60) / H) * H;
  const spotMicro = Math.floor(spot * 10 ** (6 + DEMO.lotExp));
  const k1 = Math.floor((spotMicro * (10_000 - DEMO.minOtmBps)) / 10_000);
  const { q, sigma, rv7, rv30, t, dataAsOf } = modelQuote(spot, k1 / 1e6, expiry);
  const modelMicro = Math.ceil(q.premium * 1e6);
  const floorMicro = Math.ceil((k1 * DEMO.askFloorBps) / 10_000);
  const ask = Math.max(modelMicro, floorMicro);
  console.log(`  CoinGecko ${COIN.coinId} spot ${usd(spotMicro)} (updated ${ageS}s ago; ${ATTRIBUTION})`);
  console.log(`  strike ${usd(k1)} (1% OTM, demo), expiry ${new Date(expiry * 1000).toISOString()} (${(t * 365 * 24).toFixed(2)} h)`);
  console.log(`  ${MODEL_LABEL}: sigma ${(sigma * 100).toFixed(1)}% (RV7 ${(rv7 * 100).toFixed(1)}%, RV30 ${(rv30 * 100).toFixed(1)}%, cached CoinGecko closes to ${dataAsOf})`);
  console.log(`  model premium ${usd(modelMicro)}, floor ${usd(floorMicro)} -> ask ${usd(ask)}${ask > modelMicro ? " (floor binds: ask above model)" : ""}; P(ITM) ${(q.probPayout * 100).toFixed(1)}%`);

  const { m } = await lendAccounts();
  const value = Number(v.fBalance) * Number(m.tokenExchangePrice) / 1e12;
  const maxQty = Math.floor(value / k1);
  if (maxQty < 1) throw new Error(`vault value ${usd(value)} covers no contract at strike ${usd(k1)}; deposit first`);
  console.log(`  vault value ~${usd(value)} -> max ${maxQty} contracts`);
  const sig = await programFor(keeper).methods
    .openSeries(new BN(spotMicro), new BN(k1), new BN(0), new BN(expiry), new BN(ask), new BN(maxQty))
    .accountsPartial({ keeper: keeper.publicKey, vault, series: seriesPda(Number(v.epoch)), lending: m.accounts.lending, systemProgram: SystemProgram.programId })
    .rpc();
  log("open", sig);
  return { sig, epoch: Number(v.epoch), spot: spotMicro, k1, expiry, ask, model: modelMicro, floor: floorMicro, sigma, maxQty, probItm: q.probPayout };
}

export async function fundBot() {
  const botUsdc = ata(bot.publicKey, USDC);
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: bot.publicKey, lamports: 200_000_000 }),
    createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, botUsdc, bot.publicKey, USDC),
    createTransferInstruction(ata(deployer.publicKey, USDC), botUsdc, deployer.publicKey, 3_000_000),
  );
  log("fundBot", await send(conn, tx, [deployer]));
}

export async function buy(qty: number, epoch?: number) {
  const v = await vaultState();
  epoch ??= Number(v.epoch);
  const bal = await conn.getBalance(bot.publicKey);
  if (bal < 50_000_000 || !(await conn.getAccountInfo(ata(bot.publicKey, USDC)))) await fundBot();
  const { m, lend } = await lendAccounts();
  const series = seriesPda(epoch);
  const position = positionPda(series, bot.publicKey);
  const sig = await programFor(bot).methods.buy(new BN(qty)).accountsPartial({
    buyer: bot.publicKey, vault, series, position, buyerUsdc: ata(bot.publicKey, USDC), vaultUsdc: ata(vault, USDC),
    vaultF: ata(vault, m.fTokenMint), usdcMint: USDC, fTokenMint: m.fTokenMint, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  log("buy", sig);
  console.log("  buyer: simulated buyer (our bot), devnet USDC");
  return sig;
}

export async function settle(epoch?: number) {
  const v = await vaultState();
  epoch ??= Number(v.epoch);
  const series = seriesPda(epoch);
  const s = await (programFor(deployer).account as any).series.fetch(series);
  const expiry = Number(s.expiry);
  if (Date.now() / 1000 < expiry) throw new Error(`not expired: expiry ${new Date(expiry * 1000).toISOString()}`);
  const cg = new CoinGeckoClient({ cacheDir: path.join(ROOT, "data/cache/raw") });
  if (!cg.hasKey) throw new Error("settle needs COINGECKO_API_KEY (Pro API) for the hourly price");
  const r = await cg.get<{ prices: [number, number][] }>(`/coins/${COIN.coinId}/market_chart/range`, { vs_currency: "usd", from: expiry - H, to: expiry + H, interval: "hourly" });
  const pt = r.data.prices.find(([ms]) => Math.abs(ms / 1000 - expiry) < 60);
  if (!pt) throw new NotYet(`CoinGecko has no hourly point at ${new Date(expiry * 1000).toISOString()} yet; try again in a few minutes. Points: ${r.data.prices.map(([ms]) => new Date(ms).toISOString()).join(", ")}`);
  const price = Math.round(pt[1] * 10 ** (6 + DEMO.lotExp));
  console.log(`  CoinGecko ${COIN.coinId} at ${new Date(pt[0]).toISOString()}: $${pt[1]} -> ${price} micro-USD per contract (${ATTRIBUTION})`);
  const { m, lend } = await lendAccounts();
  const sig = await programFor(keeper).methods.settle(new BN(price)).accountsPartial({
    keeper: keeper.publicKey, vault, series, vaultUsdc: ata(vault, USDC), vaultF: ata(vault, m.fTokenMint), escrow,
    usdcMint: USDC, fTokenMint: m.fTokenMint, claimAccount: m.claimAccount, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  log("settle", sig);
  const after = await (programFor(deployer).account as any).series.fetch(series);
  console.log(`  strike ${usd(after.k1)}, settle ${usd(after.settlePrice)}, payout per contract ${usd(after.payoutPerContract)}, sold ${after.sold}`);
  return { sig, epoch, price, cgTime: pt[0] / 1000, k1: Number(after.k1), payoutPerContract: Number(after.payoutPerContract), sold: Number(after.sold) };
}

export async function claim(epoch?: number) {
  epoch ??= Number((await vaultState()).epoch) - 1;
  const series = seriesPda(epoch);
  const position = positionPda(series, bot.publicKey);
  const sig = await programFor(bot).methods.claim().accountsPartial({
    buyer: bot.publicKey, vault, series, position, escrow, buyerUsdc: ata(bot.publicKey, USDC), tokenProgram: TOKEN_PROGRAM_ID,
  }).rpc();
  log("claim", sig);
  return sig;
}

export async function withdraw() {
  const p = programFor(deployer);
  const sh = await (p.account as any).userShares.fetch(sharesPda(deployer.publicKey));
  const { m, lend } = await lendAccounts();
  const sig = await p.methods.withdraw(sh.shares).accountsPartial({
    user: deployer.publicKey, vault, userShares: sharesPda(deployer.publicKey), userUsdc: ata(deployer.publicKey, USDC),
    vaultUsdc: ata(vault, USDC), vaultF: ata(vault, m.fTokenMint), usdcMint: USDC, fTokenMint: m.fTokenMint,
    claimAccount: m.claimAccount, lend,
    tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).rpc();
  log("withdraw", sig);
}

export async function status() {
  const p = programFor(deployer);
  const v = await vaultState(p);
  const { m } = await lendAccounts();
  console.log(`vault ${vault.toBase58()} epoch ${v.epoch} live ${v.live} paused ${v.paused}`);
  console.log(`  shares ${v.totalShares} fTokens ${v.fBalance} (~${usd(Number(v.fBalance) * Number(m.tokenExchangePrice) / 1e12)}) escrow owed ${usd(v.escrowOwed)}`);
  for (let e = Math.max(0, Number(v.epoch) - 2); e <= Number(v.epoch); e++) {
    const s = await (p.account as any).series.fetchNullable(seriesPda(e));
    if (s) console.log(`  series ${e}: K ${usd(s.k1)} spot@open ${usd(s.spotAtOpen)} ask ${usd(s.ask)} sold ${s.sold}/${s.maxQty} expiry ${new Date(Number(s.expiry) * 1000).toISOString()} settled ${s.settled} price ${usd(s.settlePrice)} payout ${usd(s.payoutPerContract)}`);
  }
}

