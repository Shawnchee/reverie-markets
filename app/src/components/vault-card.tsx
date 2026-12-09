import { explorerAddr } from "./brand";

// Real devnet numbers: the MET put vault's first series (keeper log, 3 Dec 2026 17:37 UTC).
const MET = {
  vault: "ACmB9FK598G8p7HxemCp9YJoD7ngNTdEB2SLihEwJMbX",
  mint: "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL",
  checks: [
    ["Market cap", "$91.5M", "≥ $10M"],
    ["24h volume", "$12.7M", "≥ $1M"],
    ["Hourly history", "30 days", "≥ 30 days"],
  ],
  spot: "$0.160272",
  strike: "$0.158669",
  ask: "$0.000080",
  model: "$0.000039",
  sold: "10 / 31",
};

const Check = () => (
  <svg viewBox="0 0 16 16" className="size-3.5 text-emerald-300" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="m3.5 8.5 3 3 6-7" />
  </svg>
);

/** The hero visual: a vault being created from a mint, with its first live series. */
export function VaultCard() {
  return (
    <div className="relative w-[320px] rounded-[2.75rem] bg-[#0f1729] p-2.5 shadow-[0_30px_80px_-20px_rgba(20,40,90,0.45)] ring-1 ring-black/10 sm:w-[360px]">
      <div className="overflow-hidden rounded-[2.25rem] bg-gradient-to-b from-[#5f86c9] via-[#3f63a6] to-[#1b2338] px-5 pt-6 pb-5 text-white">
        <p className="text-center text-[15px] leading-snug font-medium">Which token should get<br />an options market?</p>

        <div className="mt-4 flex items-center gap-2 rounded-full bg-white/12 px-3 py-2 text-[11px] text-white/80 [box-shadow:var(--glass-shadow)]">
          <span className="text-white/50">mint</span>
          <span className="truncate font-mono">{MET.mint}</span>
        </div>

        <div className="mt-3 flex items-center justify-center gap-2 text-[12px] text-white/85">
          <span className="grid size-4 place-items-center rounded-full bg-white text-[8px] font-bold text-[#3f63a6]">M</span>
          Meteora (MET) · CoinGecko <span className="font-mono">meteora</span>
        </div>

        <ul className="mt-3 space-y-1.5 rounded-2xl bg-black/15 px-3.5 py-3 text-[11.5px]">
          {MET.checks.map(([k, v, t]) => (
            <li key={k} className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-white/75"><Check />{k}</span>
              <span><span className="font-medium">{v}</span> <span className="text-white/45">{t}</span></span>
            </li>
          ))}
        </ul>

        <div className="mt-3 grid grid-cols-3 gap-1.5 text-center text-[11px]">
          <span className="rounded-full bg-white/90 py-1.5 font-medium text-[#1b2338]">Put</span>
          <span className="rounded-full bg-white/10 py-1.5 text-white/60">Put spread</span>
          <span className="rounded-full bg-white/10 py-1.5 text-white/60">Call spread</span>
        </div>

        <div className="mt-4 rounded-3xl bg-gradient-to-b from-emerald-500/80 to-emerald-700/80 px-4 py-3 [box-shadow:var(--glass-shadow)]">
          <p className="text-center font-serif text-[13px] text-emerald-100 italic">First series · devnet</p>
          <p className="mt-0.5 text-center text-[22px] font-semibold tracking-tight">Strike {MET.strike}</p>
          <p className="text-center text-[11px] text-emerald-100/90">1% below CoinGecko spot {MET.spot}</p>
          <div className="mt-2.5 grid grid-cols-2 gap-y-1 text-[11px]">
            <span className="text-emerald-50/70">Ask / contract</span><span className="text-right">{MET.ask} <span className="text-emerald-50/60">(floor)</span></span>
            <span className="text-emerald-50/70">Model price</span><span className="text-right">{MET.model}</span>
            <span className="text-emerald-50/70">Sold</span><span className="text-right">{MET.sold}</span>
          </div>
        </div>

        <a href={explorerAddr(MET.vault)} target="_blank" rel="noreferrer" className="mt-4 block rounded-full bg-gradient-to-b from-emerald-600 to-emerald-800 py-2.5 text-center text-[13px] font-medium ring-1 ring-white/15 transition-colors hover:from-emerald-500">
          View vault on explorer
        </a>
        <p className="mt-2.5 text-center text-[10px] leading-tight text-white/45">Devnet, 3 Dec 2026 snapshot. The buyer is our bot (simulated). Data by CoinGecko API.</p>
      </div>
    </div>
  );
}
