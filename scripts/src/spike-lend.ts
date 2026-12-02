// SPIKE (3–4 Dec): the vault PDA deposits USDC into Jupiter Lend Earn (devnet) and withdraws it, by CPI.
// The @jup-ag/lend SDK only knows mainnet ids, so the market accounts are derived here with the
// devnet program ids; Lending-account fields supply the rest.
import fs from "node:fs";
import path from "node:path";
import { PublicKey, ComputeBudgetProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getAccount } from "@solana/spl-token";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import { ROOT, connection, loadKeypair, readState, writeState, recordTx, DEVNET_USDC } from "./lib.js";

export const LEND = {
  lendingProgram: new PublicKey("7tjE28izRUjzmxC1QNXnNwcc4N82CNYCexf3k8mw67s3"),
  liquidityProgram: new PublicKey("5uDkCoM96pwGYhAUucvCzLfm5UcjVRuxz6gH81RnRBmL"),
  usdcFToken: new PublicKey("2Wx1tTo8PkTP95NyKoFNPTtcLnYaSowDkExwbHDKAZQu"),
  usdcLending: new PublicKey("98Uy7eonumvRbhQvP5Jt7B3WjNqpndioMF99xvR7sDVa"),
};

const pda = (seeds: Buffer[], prog: PublicKey) => PublicKey.findProgramAddressSync(seeds, prog)[0];

/** Lend market accounts for `mint` on devnet. Cross-checks derived ids against the known ones. */
export async function lendMarket(conn: ReturnType<typeof connection>, mint: PublicKey) {
  const fTokenMint = pda([Buffer.from("f_token_mint"), mint.toBuffer()], LEND.lendingProgram);
  const lending = pda([Buffer.from("lending"), mint.toBuffer(), fTokenMint.toBuffer()], LEND.lendingProgram);
  if (mint.toBase58() === DEVNET_USDC && (!fTokenMint.equals(LEND.usdcFToken) || !lending.equals(LEND.usdcLending))) throw new Error("Lend PDA derivation mismatch");
  const info = await conn.getAccountInfo(lending);
  if (!info) throw new Error("Lending account missing");
  // Lending layout: disc 8 | mint 32 | f_token_mint 32 | lending_id 2 | decimals 1 | rewards_rate_model 32 |
  // liquidity_exchange_price 8 | token_exchange_price 8 | last_update 8 | token_reserves_liquidity 32 | supply_position 32 | bump 1
  const d = info.data;
  const at = (o: number) => new PublicKey(d.subarray(o, o + 32));
  const rewardsRateModel = at(8 + 32 + 32 + 2 + 1);
  const tokenExchangePrice = d.readBigUInt64LE(8 + 32 + 32 + 2 + 1 + 32 + 8);
  const supplyTokenReservesLiquidity = at(8 + 32 + 32 + 2 + 1 + 32 + 24);
  const lendingSupplyPositionOnLiquidity = at(8 + 32 + 32 + 2 + 1 + 32 + 24 + 32);
  const liquidity = pda([Buffer.from("liquidity")], LEND.liquidityProgram);
  const lendingAdmin = pda([Buffer.from("lending_admin")], LEND.lendingProgram);
  // Cross-check the two fields we read against their PDA derivations.
  const expReserve = pda([Buffer.from("reserve"), mint.toBuffer()], LEND.liquidityProgram);
  const expSupply = pda([Buffer.from("user_supply_position"), mint.toBuffer(), lending.toBuffer()], LEND.liquidityProgram);
  if (!expReserve.equals(supplyTokenReservesLiquidity) || !expSupply.equals(lendingSupplyPositionOnLiquidity)) throw new Error("Lending layout mismatch");
  return {
    fTokenMint,
    tokenExchangePrice,
    claimAccount: pda([Buffer.from("user_claim"), lendingAdmin.toBuffer(), mint.toBuffer()], LEND.liquidityProgram),
    accounts: {
      lendingAdmin,
      lending,
      supplyTokenReservesLiquidity,
      lendingSupplyPositionOnLiquidity,
      rateModel: pda([Buffer.from("rate_model"), mint.toBuffer()], LEND.liquidityProgram),
      lendVault: getAssociatedTokenAddressSync(mint, liquidity, true),
      liquidity,
      liquidityProgram: LEND.liquidityProgram,
      rewardsRateModel,
      lendingProgram: LEND.lendingProgram,
    },
  };
}

async function main() {
  const conn = connection();
  const deployer = loadKeypair("deployer");
  const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/reverie_vault.json"), "utf8"));
  const program = new Program(idl, new AnchorProvider(conn, new Wallet(deployer), { commitment: "confirmed" }));
  const s = readState();
  const sp = s.spike as Record<string, unknown>;
  const usdc = new PublicKey(DEVNET_USDC);
  const vault = new PublicKey(sp.vault as string);
  const vaultY = getAssociatedTokenAddressSync(usdc, vault, true);
  const vaultF = getAssociatedTokenAddressSync(LEND.usdcFToken, vault, true);
  const m = await lendMarket(conn, usdc);
  const bal = async () => ({ usdc: (await getAccount(conn, vaultY)).amount, fUsdc: (await getAccount(conn, vaultF)).amount });
  const cu = ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 });
  console.log("before", await bal(), "token_exchange_price", m.tokenExchangePrice.toString());

  const base = { vault, authority: deployer.publicKey, vaultY, vaultF, tokenYMint: usdc, fTokenMint: m.fTokenMint, lend: m.accounts };
  if (!s.txs?.["spike.lendDeposit"]) {
    const sig = await program.methods.lendDeposit(new BN(1_000_000)).accountsPartial(base).preInstructions([cu]).rpc();
    recordTx(s, "spike.lendDeposit", sig);
    console.log("after deposit", await bal());
  }
  if (!s.txs?.["spike.lendWithdraw"]) {
    // Withdraw slightly less than deposited: Lend rounds shares burned up, so the full amount can be 1 short.
    const sig = await program.methods.lendWithdraw(new BN(999_990)).accountsPartial({ ...base, claimAccount: m.claimAccount }).preInstructions([cu]).rpc();
    recordTx(s, "spike.lendWithdraw", sig);
    const b = await bal();
    sp.lendAfter = { usdc: b.usdc.toString(), fUsdc: b.fUsdc.toString() };
    writeState(s);
    console.log("after withdraw", b);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e?.message ?? e); if (e.logs) console.error(e.logs.join("\n")); process.exit(1); });
