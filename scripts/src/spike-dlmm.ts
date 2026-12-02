// SPIKE (3–4 Dec): prove the vault PDA can own a Meteora DLMM position and add/remove
// one-sided USDC liquidity below the active bin by CPI, on devnet, with real transactions.
//   1. init_vault          vault PDA ["vault", lb_pair] + its X / Y / Lend-fToken ATAs
//   2. fund vault          deployer sends USDC to the vault's USDC ATA
//   3. open_position       CPI initialize_position_pda (vault = base = owner)
//   4. add_bid             CPI add_liquidity_by_strategy2, USDC only, bins strictly below active
//   5. push price down     deployer sells mBONK through the range (fills some bins; MOCK flow)
//   6. remove_range        CPI remove_liquidity_by_range2, 100%
//   7. close_position      CPI close_position2
import fs from "node:fs";
import path from "node:path";
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, Transaction } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createTransferCheckedInstruction,
  getAccount,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import DLMM from "./dlmm.js";
import { deriveBinArray, deriveEventAuthority, binIdToBinArrayIndex } from "@meteora-ag/dlmm";
import { ROOT, connection, loadKeypair, readState, writeState, recordTx, send, DEVNET_USDC, DLMM_PROGRAM } from "./lib.js";

export const LEND_USDC_FTOKEN = new PublicKey("2Wx1tTo8PkTP95NyKoFNPTtcLnYaSowDkExwbHDKAZQu");
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const DLMM_ID = new PublicKey(DLMM_PROGRAM);
const USDC = new PublicKey(DEVNET_USDC);

export function vaultProgram(conn = connection()) {
  const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/reverie_vault.json"), "utf8"));
  const deployer = loadKeypair("deployer");
  const provider = new AnchorProvider(conn, new Wallet(deployer), { commitment: "confirmed" });
  return { program: new Program(idl, provider), deployer, conn };
}

function binArraysFor(lbPair: PublicKey, lo: number, hi: number) {
  const a = binIdToBinArrayIndex(new BN(lo)).toNumber();
  const b = binIdToBinArrayIndex(new BN(hi)).toNumber();
  const out = [];
  for (let i = a; i <= b; i++) out.push({ pubkey: deriveBinArray(lbPair, new BN(i), DLMM_ID)[0], isSigner: false, isWritable: true });
  return out;
}

function positionPda(lbPair: PublicKey, base: PublicKey, lower: number, width: number) {
  const i32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  return PublicKey.findProgramAddressSync([Buffer.from("position"), lbPair.toBuffer(), base.toBuffer(), i32(lower), i32(width)], DLMM_ID)[0];
}

async function main() {
  const { program, deployer, conn } = vaultProgram();
  const s = readState();
  const lbPair = new PublicKey(s.lbPair as string);
  const mock = new PublicKey(s.mockMint as string);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), lbPair.toBuffer()], program.programId);
  const vaultX = getAssociatedTokenAddressSync(mock, vault, true);
  const vaultY = getAssociatedTokenAddressSync(USDC, vault, true);
  const vaultF = getAssociatedTokenAddressSync(LEND_USDC_FTOKEN, vault, true);
  const [eventAuthority] = deriveEventAuthority(DLMM_ID);
  const pool = await DLMM.create(conn, lbPair, { cluster: "devnet" });
  const sp = (s.spike ??= {}) as Record<string, unknown>;
  console.log("vault PDA", vault.toBase58());

  // 1. init_vault
  if (!(await conn.getAccountInfo(vault))) {
    const sig = await program.methods.initVault().accountsPartial({
      authority: deployer.publicKey, lbPair, tokenXMint: mock, tokenYMint: USDC, fTokenMint: LEND_USDC_FTOKEN,
      vault, vaultX, vaultY, vaultF,
    }).rpc();
    sp.vault = vault.toBase58();
    recordTx(s, "spike.initVault", sig);
  }

  // 2. fund the vault with 3 USDC
  const vy = await getAccount(conn, vaultY);
  if (vy.amount < 2_000_000n && !s.txs?.["spike.addBid"]) {
    const src = getAssociatedTokenAddressSync(USDC, deployer.publicKey);
    const sig = await send(conn, new Transaction().add(createTransferCheckedInstruction(src, USDC, vaultY, deployer.publicKey, 3_000_000, 6)), [deployer]);
    recordTx(s, "spike.fundVault", sig);
  }

  // 3. open_position: 8 bins, from active-10 to active-3
  await pool.refetchStates();
  const active = pool.lbPair.activeId;
  const lower = (sp.lower as number) ?? active - 10;
  const width = 8;
  const upper = lower + width - 1;
  const position = positionPda(lbPair, vault, lower, width);
  const common = {
    vault, authority: deployer.publicKey, position, lbPair, vaultX, vaultY,
    reserveX: pool.lbPair.reserveX, reserveY: pool.lbPair.reserveY,
    tokenXMint: mock, tokenYMint: USDC, tokenProgram: TOKEN_PROGRAM_ID,
    memoProgram: MEMO, eventAuthority, dlmmProgram: DLMM_ID,
  };
  if (!s.txs?.["spike.openPosition"]) {
    const sig = await program.methods.openPosition(lower, width).accountsPartial({
      payer: deployer.publicKey, vault, authority: deployer.publicKey, position, lbPair,
      systemProgram: SystemProgram.programId, rent: SYSVAR_RENT_PUBKEY, eventAuthority, dlmmProgram: DLMM_ID,
    }).rpc();
    Object.assign(sp, { position: position.toBase58(), lower, width, activeAtOpen: active });
    recordTx(s, "spike.openPosition", sig);
    const info = await conn.getAccountInfo(position);
    console.log("  position owner program:", info?.owner.toBase58(), "size", info?.data.length);
  }

  // 4. add_bid: 2 USDC spread over [lower, upper], all strictly below the active bin
  if (!s.txs?.["spike.addBid"]) {
    const sig = await program.methods.addBid(new BN(2_000_000), lower, upper)
      .accountsPartial(common).remainingAccounts(binArraysFor(lbPair, lower, upper))
      .preInstructions([ (await import("@solana/web3.js")).ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }) ])
      .rpc();
    recordTx(s, "spike.addBid", sig);
  }
  const pos1 = await pool.getPosition(position);
  console.log("  position X/Y after add:", pos1.positionData.totalXAmount, pos1.positionData.totalYAmount,
    "bins", pos1.positionData.positionBinData.filter((b: { positionLiquidity: string }) => b.positionLiquidity !== "0").map((b: { binId: number }) => b.binId).join(","));

  // 4b. guard check: a range touching the active bin must be rejected by OUR program
  if (!sp.guardChecked && !s.txs?.["spike.pushDown"]) {
    try {
      await program.methods.addBid(new BN(1), lower, active).accountsPartial(common)
        .remainingAccounts(binArraysFor(lbPair, lower, active)).simulate();
      console.log("  !! guard did NOT reject a range touching the active bin");
    } catch (e) {
      const err = e as { message?: string; simulationResponse?: { logs?: string[] }; logs?: string[] };
      const msg = [err.message ?? "", ...(err.simulationResponse?.logs ?? err.logs ?? [])].join(" | ");
      console.log("  guard rejects range at/above active bin:", /RangeNotBelowPrice/.test(msg) ? "RangeNotBelowPrice ✓" : msg.slice(0, 200));
      sp.guardChecked = /RangeNotBelowPrice/.test(msg);
    }
    writeState(s);
  }

  // 5. push the price down through part of the range (sell mBONK; simulated/MOCK order flow)
  if (!s.txs?.["spike.pushDown"]) {
    await pool.refetchStates();
    const swapForY = true; // X in, Y out
    const binArrays = await pool.getBinArrayForSwap(swapForY, 4);
    const inAmount = new BN(400_000).mul(new BN(10).pow(new BN(5))); // 400k mBONK
    const q = pool.swapQuote(inAmount, swapForY, new BN(500), binArrays);
    const tx = await pool.swap({ inToken: mock, outToken: USDC, inAmount, minOutAmount: q.minOutAmount, lbPair, user: deployer.publicKey, binArraysPubkey: q.binArraysPubkey });
    const sig = await send(conn, tx, [deployer]);
    recordTx(s, "spike.pushDown", sig);
    await pool.refetchStates();
    console.log("  active bin after push:", pool.lbPair.activeId);
  }
  const pos2 = await pool.getPosition(position);
  console.log("  position X/Y after push:", pos2.positionData.totalXAmount, pos2.positionData.totalYAmount,
    "fees X/Y:", pos2.positionData.feeX.toString(), pos2.positionData.feeY.toString());

  // 6. remove_range 100%
  const before = { x: (await getAccount(conn, vaultX)).amount, y: (await getAccount(conn, vaultY)).amount };
  if (!s.txs?.["spike.removeRange"]) {
    const sig = await program.methods.removeRange(lower, upper, 10_000)
      .accountsPartial(common).remainingAccounts(binArraysFor(lbPair, lower, upper))
      .preInstructions([ (await import("@solana/web3.js")).ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }) ])
      .rpc();
    recordTx(s, "spike.removeRange", sig);
    const after = { x: (await getAccount(conn, vaultX)).amount, y: (await getAccount(conn, vaultY)).amount };
    sp.removed = { mBONK_raw: (after.x - before.x).toString(), usdc_raw: (after.y - before.y).toString() };
    console.log("  vault received:", sp.removed);
    writeState(s);
  }

  // 6b. claim_fees (close_position2 needs a position with no unclaimed fees)
  if (!s.txs?.["spike.claimFees"]) {
    const bx = (await getAccount(conn, vaultX)).amount;
    const sig = await program.methods.claimFees(lower, upper)
      .accountsPartial(common).remainingAccounts(binArraysFor(lbPair, lower, upper))
      .preInstructions([ (await import("@solana/web3.js")).ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }) ])
      .rpc();
    sp.feesClaimed = { mBONK_raw: ((await getAccount(conn, vaultX)).amount - bx).toString() };
    recordTx(s, "spike.claimFees", sig);
    console.log("  fees claimed:", sp.feesClaimed);
    writeState(s);
  }

  // 7. close_position
  if (!s.txs?.["spike.closePosition"]) {
    try {
      const sig = await program.methods.closePosition().accountsPartial({
        vault, authority: deployer.publicKey, position, eventAuthority, dlmmProgram: DLMM_ID,
      }).rpc();
      recordTx(s, "spike.closePosition", sig);
    } catch (e) {
      console.log("  close_position failed:", String((e as Error).message ?? e).slice(0, 300));
    }
  }
  console.log("vault balances: mBONK", (await getAccount(conn, vaultX)).amount.toString(), "USDC", (await getAccount(conn, vaultY)).amount.toString());
}

main().catch((e) => { console.error(e); if (e.logs) console.error(e.logs.join("\n")); process.exit(1); });
