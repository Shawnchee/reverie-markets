// SPIKE (2 Dec): does devnet Jupiter Lend accept WSOL? Needed for SOL covered calls (SOL collateral in Lend).
// Wallet-level deposit + withdraw (not CPI). Our vault's Lend CPI is mint-generic code, proven with USDC.
import fs from "node:fs";
import path from "node:path";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  NATIVE_MINT, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getAccount, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import { ROOT, connection, loadKeypair, readState, recordTx, send } from "./lib.js";
import { lendMarket } from "./spike-lend.js";

const AMOUNT = 100_000_000; // 0.1 SOL

async function main() {
  const conn = connection();
  const me = loadKeypair("deployer");
  const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "idls/lending.json"), "utf8"));
  const lend = new Program(idl, new AnchorProvider(conn, new Wallet(me), { commitment: "confirmed" }));
  const m = await lendMarket(conn, NATIVE_MINT);
  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, me.publicKey);
  const fsol = getAssociatedTokenAddressSync(m.fTokenMint, me.publicKey);
  const s = readState();
  console.log("fSOL mint", m.fTokenMint.toBase58(), "lending", m.accounts.lending.toBase58(), "token_exchange_price", m.tokenExchangePrice.toString());

  await send(conn, new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(me.publicKey, wsol, me.publicKey, NATIVE_MINT),
    createAssociatedTokenAccountIdempotentInstruction(me.publicKey, fsol, me.publicKey, m.fTokenMint),
    SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: wsol, lamports: AMOUNT }),
    createSyncNativeInstruction(wsol),
  ), [me]);
  const bal = async () => ({ wsol: (await getAccount(conn, wsol)).amount, fsol: (await getAccount(conn, fsol)).amount });
  console.log("before", await bal());

  const a = m.accounts;
  const common = {
    signer: me.publicKey, lendingAdmin: a.lendingAdmin, lending: a.lending, mint: NATIVE_MINT, fTokenMint: m.fTokenMint,
    supplyTokenReservesLiquidity: a.supplyTokenReservesLiquidity, lendingSupplyPositionOnLiquidity: a.lendingSupplyPositionOnLiquidity,
    tokenProgram: TOKEN_PROGRAM_ID, rateModel: a.rateModel, vault: a.lendVault, liquidity: a.liquidity, liquidityProgram: a.liquidityProgram, rewardsRateModel: a.rewardsRateModel,
  };
  const dep = await lend.methods.deposit(new BN(AMOUNT)).accountsPartial({ ...common, depositorTokenAccount: wsol, recipientTokenAccount: fsol }).rpc();
  recordTx(s, "spike.lendSolDeposit", dep);
  const mid = await bal();
  console.log("after deposit", mid);
  const wd = await lend.methods.withdraw(new BN(AMOUNT - 10)).accountsPartial({ ...common, ownerTokenAccount: fsol, recipientTokenAccount: wsol, claimAccount: m.claimAccount }).rpc();
  recordTx(s, "spike.lendSolWithdraw", wd);
  console.log("after withdraw", await bal());
}

main().catch((e) => { console.error(e?.message ?? e); if (e.logs) console.error(e.logs.join("\n")); process.exit(1); });
