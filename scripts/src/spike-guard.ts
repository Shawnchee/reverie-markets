// SPIKE: our program must reject a bid range that reaches the active bin (simulation only, no tx).
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import DLMM from "./dlmm.js";
import { deriveEventAuthority } from "@meteora-ag/dlmm";
import { ROOT, connection, loadKeypair, readState, DEVNET_USDC, DLMM_PROGRAM } from "./lib.js";

const conn = connection();
const deployer = loadKeypair("deployer");
const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/reverie_vault.json"), "utf8"));
const program = new Program(idl, new AnchorProvider(conn, new Wallet(deployer), {}));
const s = readState();
const lbPair = new PublicKey(s.lbPair as string), mock = new PublicKey(s.mockMint as string), usdc = new PublicKey(DEVNET_USDC);
const dlmm = new PublicKey(DLMM_PROGRAM);
const pool = await DLMM.create(conn, lbPair, { cluster: "devnet" });
const vault = new PublicKey((s.spike as { vault: string }).vault);
const active = pool.lbPair.activeId;
for (const [lo, hi] of [[active - 5, active], [active - 2, active + 3]]) {
  try {
    await program.methods.addBid(new BN(1), lo, hi).accountsPartial({
      vault, authority: deployer.publicKey, position: new PublicKey((s.spike as { position: string }).position), lbPair,
      vaultX: getAssociatedTokenAddressSync(mock, vault, true), vaultY: getAssociatedTokenAddressSync(usdc, vault, true),
      reserveX: pool.lbPair.reserveX, reserveY: pool.lbPair.reserveY, tokenXMint: mock, tokenYMint: usdc,
      tokenProgram: TOKEN_PROGRAM_ID, memoProgram: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
      eventAuthority: deriveEventAuthority(dlmm)[0], dlmmProgram: dlmm,
    }).simulate();
    console.log(`[${lo}, ${hi}] active ${active}: NOT rejected (bad)`);
  } catch (e) {
    const err = e as { message?: string; simulationResponse?: { logs?: string[] } };
    const all = [err.message, ...(err.simulationResponse?.logs ?? [])].join(" ");
    console.log(`[${lo}, ${hi}] active ${active}:`, /RangeNotBelowPrice/.test(all) ? "rejected RangeNotBelowPrice ✓" : all.slice(0, 300));
  }
}
