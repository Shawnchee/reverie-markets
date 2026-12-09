import Link from "next/link";
import { Shell } from "@/components/shell";
import { rv, vaultView, type VaultView } from "@/lib/server";
import { PRODUCT_NAME, money, outcome } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function Vaults() {
  let vaults: VaultView[] = [];
  let error: string | null = null;
  try {
    vaults = (await Promise.all((await rv().listVaults()).map((v) => vaultView(v)))).sort((a, b) => b.valueUsd - a.valueUsd);
  } catch { error = "Could not read vaults from devnet right now."; }

  return (
    <Shell>
      <div className="flex items-end justify-between gap-4">
        <h1 className="font-serif text-[40px] leading-[1.1] sm:text-[56px]">Vaults</h1>
        <Link href="/create" className="rounded-full bg-ink px-5 py-3 text-sm text-white transition-transform hover:scale-105">Launch a vault</Link>
      </div>
      <p className="mt-3 text-black/60">Vaults on the program, read live from Solana devnet (one early vault in an older account format is not listed). Anyone made them; the protocol keeper runs them.</p>
      {error && <p className="mt-6 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      <ul className="mt-8 space-y-3">
        {vaults.map((v) => {
          const o = outcome(v);
          return (
            <li key={v.address}>
              <Link href={`/vaults/${v.address}`} className="block rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] transition-transform hover:scale-[1.01] sm:p-6">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-lg font-medium">{v.coinId} <span className="text-black/45">{PRODUCT_NAME[v.kind]}</span></p>
                  <p className="font-medium">{money(v.valueUsd, 2)} <span className="text-sm font-normal text-black/45">in vault</span></p>
                </div>
                <p className="mt-1 text-sm text-black/55">
                  {o.settled} series settled · {o.itm} paid the buyer · premium in {money(o.premiumIn)} · paid out {money(o.paidOut)}
                  {v.live ? " · series live now" : ""}
                </p>
              </Link>
            </li>
          );
        })}
        {!error && vaults.length === 0 && <li className="text-black/55">No vaults yet.</li>}
      </ul>
    </Shell>
  );
}
