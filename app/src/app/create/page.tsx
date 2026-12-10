"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Reverie, type ProductKind } from "@reverie/sdk";
import type { TokenCheck } from "@/lib/server";
import { Shell } from "@/components/shell";
import { explorerAddr } from "@/components/brand";
import { friendly, txUrl, useSend } from "@/lib/wallet-tx";

const EXAMPLES = [
  { label: "MET", mint: "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL" },
  { label: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { label: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "FWOG (too small)", mint: "A8C3xuqscfmyLrte3VmTqrAq8kgMASius9AFNANwpump" },
];

const PRODUCT_COPY: Record<ProductKind, { name: string; line: string }> = {
  put: { name: "Put", line: "Paid to wait for a lower price. Loses (strike − price) per token if it settles below the strike." },
  putSpread: { name: "Put spread", line: "Same bet, loss capped at the spread width. Less collateral per contract." },
  callSpread: { name: "Call spread", line: "Paid to bet the price won't rise past the strike. Loss capped at the width." },
};

const fmt = (n: number, d = 6) => `$${n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) })}`;

export default function Create() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const send = useSend();
  const rv = useMemo(() => new Reverie(connection), [connection]);

  const [mint, setMint] = useState("");
  const [check, setCheck] = useState<TokenCheck | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<ProductKind>("put");
  const [busy, setBusy] = useState<string | null>(null);
  const [created, setCreated] = useState<{ vault: string; sig: string } | null>(null);
  const [amount, setAmount] = useState("1");
  const [deposited, setDeposited] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

  async function lookup(m = mint) {
    setMint(m); setLoading(true); setError(null); setCheck(null); setCreated(null); setDeposited(null); setTxError(null);
    try {
      const r = await fetch(`/api/token?mint=${encodeURIComponent(m.trim())}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "lookup failed");
      setCheck(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  }

  async function createVault() {
    if (!publicKey || !check) return;
    setBusy("create"); setTxError(null);
    try {
      const { ix, vault } = await rv.createVaultIx({
        creator: publicKey, mint: new PublicKey(check.mint), coinId: check.coin.coinId, spotUsd: check.coin.spotUsd, kind, preset: "demo",
      });
      const sig = await send(rv.tx([ix], publicKey));
      setCreated({ vault: vault.toBase58(), sig });
    } catch (e) {
      setTxError(friendly(e));
    } finally { setBusy(null); }
  }

  async function deposit() {
    if (!publicKey || !created) return;
    setBusy("deposit"); setTxError(null);
    try {
      const ix = await rv.depositIx({ user: publicKey, vault: new PublicKey(created.vault), usdc: Number(amount) });
      setDeposited(await send(rv.tx([ix], publicKey)));
    } catch (e) {
      setTxError(friendly(e));
    } finally { setBusy(null); }
  }

  const preview = check?.previews.find((p) => p.kind === kind);
  const eligible = !!check?.eligibility.eligible;

  return (
    <Shell>
      <h1 className="font-serif text-[40px] leading-[1.1] sm:text-[56px]">Launch a vault</h1>
      <p className="mt-3 max-w-xl text-black/60">
        Paste any Solana token mint. CoinGecko resolves it, the protocol checks it can be priced and settled, and
        your wallet signs one transaction. After that the protocol keeper runs it, not you.
      </p>

      {/* 1. mint */}
      <section className="mt-8 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
        <Step n={1} title="Token mint" />
        <form onSubmit={(e) => { e.preventDefault(); lookup(); }} className="mt-3 flex gap-2">
          <input value={mint} onChange={(e) => setMint(e.target.value)} placeholder="SPL mint address" spellCheck={false}
            className="min-w-0 flex-1 rounded-full bg-black/5 px-4 py-3 font-mono text-sm outline-none focus:ring-2 focus:ring-black/15" />
          <button disabled={loading || !mint.trim()} className="rounded-full bg-ink px-5 py-3 text-sm text-white transition-transform hover:scale-105 disabled:opacity-40 disabled:hover:scale-100">
            {loading ? "Checking…" : "Check"}
          </button>
        </form>
        <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
          <span className="py-1.5 text-black/45">Try:</span>
          {EXAMPLES.map((x) => (
            <button key={x.mint} onClick={() => lookup(x.mint)} className="rounded-full bg-black/5 px-3 py-1.5 hover:bg-black/10">{x.label}</button>
          ))}
        </div>
        {error && <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

        {check && (
          <div className="mt-5 border-t border-black/5 pt-5">
            <div className="flex items-center gap-3">
              {check.coin.image && <img src={check.coin.image} alt="" className="size-9 rounded-full" />}
              <div>
                <p className="font-medium">{check.coin.name} <span className="text-black/45">{check.coin.symbol}</span></p>
                <p className="text-xs text-black/50">CoinGecko id <span className="font-mono">{check.coin.coinId}</span> · spot {fmt(check.coin.spotUsd)}</p>
              </div>
            </div>
            <ul className="mt-4 space-y-1.5 text-sm">
              {check.eligibility.checks.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2"><Dot ok={c.pass} />{c.label}</span>
                  <span><span className="font-medium">{c.measured}</span> <span className="text-black/45">{c.threshold}</span></span>
                </li>
              ))}
            </ul>
            {!eligible && (
              <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
                Refused. The protocol keeper will not run a vault on this token: {check.eligibility.failReasons.join("; ")}.
                Thin markets are easy to move, and the settlement price comes from CoinGecko.
              </p>
            )}
            {check.pool && eligible && (
              <p className="mt-3 text-xs text-black/50">
                Series size cap from DEX liquidity: each series sells at most ${Math.round(check.pool.maxNotionalUsd).toLocaleString()} of
                notional (0.025% of ${Math.round(check.pool.countedReserveUsd).toLocaleString()} in {check.pool.countedPools} Solana pools), about {check.pool.maxContracts.toLocaleString()} contracts.
                The protocol keeper enforces it. Source: CoinGecko on-chain API, /onchain/networks/solana/tokens/&#123;mint&#125;/pools.
              </p>
            )}
            {check.cached && (
              <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-xs text-amber-900">
                Cached CoinGecko snapshot from {new Date(check.asOf).toUTCString()}: this server has no CoinGecko API key. Prices are not current; the keeper always uses live data.
              </p>
            )}
            {check.sigma && (
              <p className="mt-3 text-xs text-black/50">
                Volatility from CoinGecko hourly closes: RV7 {(check.sigma.rv7 * 100).toFixed(0)}%, RV30 {(check.sigma.rv30 * 100).toFixed(0)}% (the higher is used). As of {new Date(check.asOf).toUTCString()}.
              </p>
            )}
          </div>
        )}
      </section>

      {/* 2. product */}
      {check && eligible && (
        <section className="mt-4 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
          <Step n={2} title="Product" />
          <p className="mt-1 text-sm text-black/55">One product per vault. Preset: demo (strike 1% from spot, spreads 2% wide, 1-hour series on devnet).</p>
          {check.previews.length === 0 && (
            <p className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">CoinGecko returned fewer than 721 hourly prices for this coin, so no series can be priced yet. Try again in an hour.</p>
          )}
          <div className="mt-4 grid gap-2 sm:grid-cols-3">
            {check.previews.map((p) => (
              <button key={p.kind} onClick={() => setKind(p.kind)}
                className={`rounded-3xl p-4 text-left transition-colors ${kind === p.kind ? "bg-ink text-white" : "bg-black/5 hover:bg-black/8"}`}>
                <p className="font-medium">{PRODUCT_COPY[p.kind].name}</p>
                <p className={`mt-1 text-xs leading-snug ${kind === p.kind ? "text-white/70" : "text-black/55"}`}>{PRODUCT_COPY[p.kind].line}</p>
              </button>
            ))}
          </div>
          {preview && (
            <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-3xl bg-black/[0.03] p-4 text-sm sm:grid-cols-4">
              <Stat k={preview.k2 ? "Strikes" : "Strike"} v={preview.k2 ? `${fmt(preview.k1)} / ${fmt(preview.k2)}` : fmt(preview.k1)} wide />
              <Stat k="Premium / contract" v={fmt(preview.premium)} />
              <Stat k="Collateral / contract" v={fmt(preview.collateral)} />
              <Stat k="Premium ÷ collateral" v={`${preview.premiumPctOfCollateral.toFixed(2)}% per hour`} />
              <Stat k="Model chance it pays the buyer" v={`${(preview.probPayout * 100).toFixed(0)}%`} />
              <Stat k="1 contract" v={`${10 ** check.lotExp} ${check.coin.symbol}`} />
            </dl>
          )}
          <p className="mt-2 text-xs text-black/45">
            Estimate only: Black-Scholes at the CoinGecko volatility above, 1 hour to expiry, raised to the 0.05% ask floor. The keeper prices each series when it opens. Premium is earned only if someone buys; on devnet the buyer is our bot (simulated).
          </p>
        </section>
      )}

      {/* 3. sign */}
      {check && eligible && (
        <section className="mt-4 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
          <Step n={3} title="Create and deposit" />
          {!publicKey && <p className="mt-2 text-sm text-black/60">Connect a devnet wallet (top right). You need a little devnet SOL for rent (<a className="underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a>).</p>}
          {publicKey && !created && (
            <button onClick={createVault} disabled={!!busy} className="mt-3 rounded-full bg-ink px-6 py-3 text-sm text-white transition-transform hover:scale-105 disabled:opacity-40">
              {busy === "create" ? "Waiting for wallet…" : `Create ${check.coin.symbol} ${PRODUCT_COPY[kind].name.toLowerCase()} vault`}
            </button>
          )}
          {created && (
            <div className="mt-3 space-y-3 text-sm">
              <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-emerald-800">
                Vault created: <a className="font-mono underline" href={explorerAddr(created.vault)} target="_blank" rel="noreferrer">{created.vault.slice(0, 8)}…</a> (<a className="underline" href={txUrl(created.sig)} target="_blank" rel="noreferrer">tx</a>).
                The protocol keeper opens series on it from its next tick, if the keeper is running. <Link className="underline" href={`/vaults/${created.vault}`}>Open the vault page</Link>.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="w-28 rounded-full bg-black/5 px-4 py-3 text-sm outline-none" />
                <span className="text-black/55">devnet USDC</span>
                <button onClick={deposit} disabled={!!busy || !(Number(amount) > 0)} className="rounded-full bg-ink px-6 py-3 text-white transition-transform hover:scale-105 disabled:opacity-40">
                  {busy === "deposit" ? "Waiting for wallet…" : "Deposit"}
                </button>
              </div>
              <p className="text-xs text-black/45">Devnet USDC is free from <a className="underline" href="https://faucet.circle.com" target="_blank" rel="noreferrer">faucet.circle.com</a> (Solana devnet). Idle USDC is supplied to Jupiter Lend.</p>
              {deposited && <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-emerald-800">Deposited. <a className="underline" href={txUrl(deposited)} target="_blank" rel="noreferrer">View tx</a></p>}
            </div>
          )}
          {txError && <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{txError}</p>}
        </section>
      )}

      {/* the same, in code */}
      {check && eligible && <SdkSnippet mint={check.mint} coinId={check.coin.coinId} spot={check.coin.spotUsd} kind={kind} />}
    </Shell>
  );
}

function SdkSnippet({ mint, coinId, spot, kind }: { mint: string; coinId: string; spot: number; kind: ProductKind }) {
  const code = `import { Reverie } from "@reverie/sdk";

const rv = new Reverie(connection);            // devnet
const { ix, vault } = await rv.createVaultIx({
  creator: wallet.publicKey,
  mint: new PublicKey("${mint}"),
  coinId: "${coinId}",                 // from CoinGecko /coins/solana/contract/{mint}
  spotUsd: ${spot},                    // sizes one contract
  kind: "${kind}",
  preset: "demo",
});
await wallet.sendTransaction(rv.tx([ix], wallet.publicKey), connection);
const dep = await rv.depositIx({ user: wallet.publicKey, vault, usdc: 5 });
await wallet.sendTransaction(rv.tx([dep], wallet.publicKey), connection);`;
  return (
    <section className="mt-4 rounded-[2rem] bg-night p-5 text-white sm:p-6">
      <p className="text-sm text-white/60">The same launch with the SDK (what the buttons above run):</p>
      <pre className="mt-3 overflow-x-auto text-[12.5px] leading-relaxed text-white/85"><code>{code}</code></pre>
      <p className="mt-3 text-xs text-white/40">Or from a terminal: <span className="font-mono">pnpm vault create {mint.slice(0, 6)}… {kind} demo</span></p>
    </section>
  );
}

const Step = ({ n, title }: { n: number; title: string }) => (
  <h2 className="flex items-center gap-2.5 font-medium"><span className="grid size-6 place-items-center rounded-full bg-black/5 text-xs">{n}</span>{title}</h2>
);
const Dot = ({ ok }: { ok: boolean }) => <span className={`size-2 rounded-full ${ok ? "bg-emerald-500" : "bg-red-500"}`} />;
const Stat = ({ k, v, wide }: { k: string; v: string; wide?: boolean }) => (
  <div className={wide ? "col-span-2" : ""}><dt className="text-xs text-black/45">{k}</dt><dd className="font-medium">{v}</dd></div>
);
