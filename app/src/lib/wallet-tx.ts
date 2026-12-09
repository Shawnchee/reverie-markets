"use client";
import { useCallback } from "react";
import type { Transaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";

/** Sign with the connected wallet, send, and wait for confirmation. */
export function useSend() {
  const { connection } = useConnection();
  const { sendTransaction } = useWallet();
  return useCallback(async (tx: Transaction) => {
    const bh = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = bh.blockhash;
    const sig = await sendTransaction(tx, connection);
    const r = await connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
    if (r.value.err) throw new Error(`transaction failed: ${JSON.stringify(r.value.err)}`);
    return sig;
  }, [connection, sendTransaction]);
}

export function friendly(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/User rejected/i.test(m)) return "You rejected the transaction in your wallet.";
  if (/AccountNotFound|could not find account|insufficient lamports|0x1\b/i.test(m)) return `${m}. Check that your wallet is on devnet and has devnet SOL (and devnet USDC to deposit).`;
  if (/NotOpen|must be Open|0x1775\b/i.test(m)) return "A series is live, so deposits and withdrawals are closed until it settles (about 30 minutes after expiry, when CoinGecko publishes the hour).";
  return m;
}

export const txUrl = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
