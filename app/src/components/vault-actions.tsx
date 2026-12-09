"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Reverie, USDC_DEVNET, ata } from "@reverie/sdk";
import { ConnectButton } from "@/components/wallet";
import { friendly, txUrl, useSend } from "@/lib/wallet-tx";

/** Deposit and withdraw for any wallet. Both are closed by the program while a series is live. */
export function VaultActions({ vault, live, totalShares, valueUsd }: { vault: string; live: boolean; totalShares: string; valueUsd: number }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const send = useSend();
  const rv = useMemo(() => new Reverie(connection), [connection]);
  const v = useMemo(() => new PublicKey(vault), [vault]);
  const [shares, setShares] = useState<bigint | null>(null);
  const [usdc, setUsdc] = useState<number | null>(null);
  const [amount, setAmount] = useState("1");
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<{ what: string; sig: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!publicKey) return;
    setShares(await rv.sharesOf(v, publicKey));
    const bal = await connection.getTokenAccountBalance(ata(publicKey, USDC_DEVNET)).catch(() => null);
    setUsdc(bal ? Number(bal.value.uiAmount ?? 0) : 0);
  }, [publicKey, rv, v, connection]);
  useEffect(() => { refresh(); }, [refresh]);

  async function run(what: string, build: () => Promise<Parameters<typeof rv.tx>[0]>) {
    if (!publicKey) return;
    setBusy(what); setErr(null); setDone(null);
    try {
      const sig = await send(rv.tx(await build(), publicKey));
      setDone({ what, sig });
      await refresh();
    } catch (e) { setErr(friendly(e)); } finally { setBusy(null); }
  }

  const total = BigInt(totalShares || "0");
  const mine = shares && total > 0n ? (Number(shares) / Number(total)) * valueUsd : 0;

  return (
    <section className="mt-4 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">Deposit or withdraw</h2>
        {!publicKey && <ConnectButton />}
      </div>
      <p className="mt-1 text-sm text-black/55">
        Devnet USDC only (faucet.circle.com). Anyone can deposit; your shares are yours alone. The program closes deposits and withdrawals while a series is live.
      </p>
      {live && <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">A series is live now. Deposits and withdrawals reopen after it settles.</p>}
      {publicKey && (
        <>
          <p className="mt-3 text-sm text-black/60">
            Your wallet: {usdc === null ? "…" : `${usdc.toLocaleString()} USDC`} · your share of this vault: {shares === null ? "…" : `about $${mine.toFixed(4)}`}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal"
              className="w-28 rounded-full bg-black/5 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-black/15" aria-label="USDC to deposit" />
            <button disabled={!!busy || live || !(Number(amount) > 0)} onClick={() => run("Deposit", async () => [await rv.depositIx({ user: publicKey, vault: v, usdc: Number(amount) })])}
              className="rounded-full bg-ink px-5 py-3 text-sm text-white transition-transform hover:scale-105 disabled:opacity-40 disabled:hover:scale-100">
              {busy === "Deposit" ? "Depositing…" : "Deposit USDC"}
            </button>
            <button disabled={!!busy || live || !shares} onClick={() => run("Withdraw", async () => [await rv.withdrawIx({ user: publicKey, vault: v })])}
              className="rounded-full bg-black/5 px-5 py-3 text-sm transition-colors hover:bg-black/10 disabled:opacity-40">
              {busy === "Withdraw" ? "Withdrawing…" : "Withdraw all"}
            </button>
          </div>
          {total === 0n && <p className="mt-2 text-xs text-black/45">The first deposit into a vault must be at least 1 USDC.</p>}
        </>
      )}
      {done && <p className="mt-3 text-sm text-emerald-700">{done.what} confirmed · <a className="underline" href={txUrl(done.sig)} target="_blank" rel="noreferrer">tx</a></p>}
      {err && <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{err}</p>}
    </section>
  );
}
