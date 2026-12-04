"use client";
import { Buffer } from "buffer";
import { useMemo, useState } from "react";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";

// Anchor and spl-token expect a global Buffer in the browser.
if (typeof window !== "undefined") (window as any).Buffer ??= Buffer;

/** Public devnet RPC for the browser. The keyed RPC stays on the server (reads go through /api). */
export const DEVNET_RPC = "https://api.devnet.solana.com";

export function Providers({ children }: { children: React.ReactNode }) {
  // Wallet Standard wallets (Phantom, Solflare, Backpack) register themselves; no adapters needed.
  const wallets = useMemo(() => [], []);
  return (
    <ConnectionProvider endpoint={DEVNET_RPC}>
      <WalletProvider wallets={wallets} autoConnect>{children}</WalletProvider>
    </ConnectionProvider>
  );
}

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

export function ConnectButton({ dark = false }: { dark?: boolean }) {
  const { wallets, select, publicKey, disconnect, connecting, wallet } = useWallet();
  const [open, setOpen] = useState(false);
  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed);
  const pill = `rounded-full px-4 py-2.5 text-sm transition-colors ${dark ? "bg-white/5 text-white hover:bg-white/10" : "bg-black/5 hover:bg-black/8"}`;
  if (publicKey) {
    return <button onClick={() => disconnect()} className={pill} title="Disconnect">{wallet?.adapter.name} · {short(publicKey.toBase58())}</button>;
  }
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className={pill}>{connecting ? "Connecting…" : "Connect wallet"}</button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-64 rounded-2xl bg-white p-2 text-sm text-ink shadow-[0_20px_50px_-15px_rgba(0,0,0,0.3)]">
          {installed.length === 0 && (
            <p className="p-3 text-black/60">No Solana wallet found. Install Phantom or Solflare and switch it to <b>devnet</b>.</p>
          )}
          {installed.map((w) => (
            <button key={w.adapter.name} onClick={() => { select(w.adapter.name); setOpen(false); }} className="flex w-full items-center gap-2 rounded-xl p-2.5 text-left hover:bg-black/5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={w.adapter.icon} alt="" className="size-5" />{w.adapter.name}
            </button>
          ))}
          <p className="px-2.5 pt-1 pb-1.5 text-xs text-black/45">Devnet only. Set your wallet to devnet.</p>
        </div>
      )}
    </div>
  );
}
