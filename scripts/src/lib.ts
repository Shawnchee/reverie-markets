// Shared helpers for devnet scripts. Devnet only.
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Connection,
  Keypair,
  Transaction,
  VersionedTransaction,
  sendAndConfirmTransaction,
  ComputeBudgetProgram,
  type Signer,
} from "@solana/web3.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Load <repo>/.env whatever the cwd (pnpm --filter runs scripts from scripts/).
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });
export const STATE_FILE = path.join(ROOT, "data/devnet.json");

export const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const DLMM_PROGRAM = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";

export function connection(): Connection {
  const url = process.env.RPC_URL_OVERRIDE || process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
  if (/mainnet/i.test(url)) throw new Error("Refusing to run against mainnet: devnet only");
  return new Connection(url, "confirmed");
}

export function loadKeypair(name: string): Keypair {
  const p = path.join(ROOT, "keys", `${name}.json`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
}

export type DevnetState = Record<string, unknown> & { txs?: Record<string, string> };

export function readState(): DevnetState {
  return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : {};
}

export function writeState(s: DevnetState) {
  if (process.env.RPC_URL_OVERRIDE) return; // local run: do not pollute data/devnet.json
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n");
}

export function recordTx(s: DevnetState, label: string, sig: string) {
  s.txs = { ...(s.txs ?? {}), [label]: sig };
  writeState(s);
  console.log(`  ${label}: ${explorer(sig)}`);
}

export const explorer = (sig: string) =>
  process.env.RPC_URL_OVERRIDE ? `${sig} (localnet)` : `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

export async function send(conn: Connection, tx: Transaction, signers: Signer[], cu = 400_000) {
  const hasCu = tx.instructions.some((i) => i.programId.equals(ComputeBudgetProgram.programId));
  if (!hasCu) tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }));
  return sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
}

export async function sendVersioned(conn: Connection, tx: VersionedTransaction) {
  const sig = await conn.sendTransaction(tx);
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
  return sig;
}
