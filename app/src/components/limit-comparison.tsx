"use client";
import { useEffect, useState } from "react";
import type { Comparison } from "@/lib/server";

const pct = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}%`;
const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

/** Put vault vs a limit buy re-placed hourly at the same strike, on CoinGecko hourly candles. */
export function LimitComparison({ coinId, otmBps }: { coinId: string; otmBps: number }) {
  const [d, setD] = useState<Comparison | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/compare?coin=${encodeURIComponent(coinId)}&otm=${otmBps}`)
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); if (live) setD(j); })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [coinId, otmBps]);

  const s = d?.summary;
  const rows = s ? [
    { name: "Put vault, buyers pay our full model price", v: s.vaultReturnPct[0], color: "bg-emerald-500" },
    { name: "Put vault, buyers pay half of it", v: s.vaultReturnPct[1], color: "bg-emerald-300" },
    { name: "Put vault, no premium at all", v: s.vaultReturnPct[2], color: "bg-black/25" },
    { name: "Limit buy at the same strike, re-placed hourly", v: s.limitReturnPct, color: "bg-sky-500" },
  ] : [];
  const best = rows.length ? Math.max(...rows.map((r) => r.v)) : 0;

  return (
    <section className="mt-4 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
      <h2 className="font-medium">Instead of a limit order?</h2>
      <p className="mt-1 text-sm text-black/55">
        Same rules as this vault (strike {otmBps / 100}% under spot, 1-hour series), replayed on {coinId} CoinGecko hourly candles,
        against a limit buy that sits at the same strike every hour. Backtest, not the devnet results above.
      </p>
      {err && <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{err}</p>}
      {!d && !err && <p className="mt-4 text-sm text-black/45">Loading CoinGecko candles…</p>}
      {s && d && (
        <>
          {d.cached && <p className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 text-xs text-amber-900">Cached snapshot of CoinGecko candles (this server has no API key).</p>}
          <p className="mt-4 text-xs text-black/45">{day(s.from)} to {day(s.to)} · {s.hours} hours · result = sum of hourly P&amp;L as % of the USDC each side sets aside (not compounded, not an APY)</p>
          <ul className="mt-2 space-y-1.5 text-sm">
            {rows.map((r) => (
              <li key={r.name} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2"><span className={`size-2.5 rounded-full ${r.color}`} />{r.name}</span>
                <span className={`font-medium tabular-nums ${r.v < 0 ? "text-red-600" : ""} ${r.v === best ? "underline decoration-2 underline-offset-4" : ""}`}>{pct(r.v)}</span>
              </li>
            ))}
          </ul>
          <Chart curve={d.curve} />
          <div className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
            <Fact n={s.vaultBetterHours} of={s.hours} line="hours the vault came out ahead: it keeps the premium, and when both lose it loses less by the premium" />
            <Fact n={s.limitBetterHours} of={s.hours} line="hours the limit order came out ahead: the price dipped to the strike and recovered by more than the premium" />
            <Fact n={s.closedBelowK} of={s.hours} line={`hours closed below the strike: both lose the same price drop, the vault offset by its premium. Worst vault hour: ${pct(s.worstVaultHourPct)}`} />
          </div>
          <p className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
            What decides it is the premium. Average model premium here: {s.avgPremiumPct.toFixed(3)}% of the strike per hour. If buyers pay much less than our model,
            the vault can do worse than the limit order: check the half-premium row.
          </p>
          <details className="mt-3 text-xs text-black/55">
            <summary className="cursor-pointer">What this leaves out</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>Real buyers. The premium is our own Black-Scholes price at max(RV7, RV30) with the 0.05% floor. Nobody paid it; that is why 50% and 0% are shown.</li>
              <li>A limit order that fills keeps the tokens. The vault pays cash and never holds the token. Here both are marked at the hour&apos;s close.</li>
              <li>Fills use CoinGecko hourly lows, an aggregate across venues. A wick on one venue may not fill a real order; a move inside the hour is only seen through the low.</li>
              <li>Fees, slippage and Jupiter Lend yield (only the vault&apos;s idle USDC earns it) are excluded. One month, one market regime.</li>
            </ul>
          </details>
          <p className="mt-3 text-[11px] text-black/40">{d.attribution} · candles as of {new Date(d.asOf).toUTCString()}</p>
        </>
      )}
    </section>
  );
}

function Chart({ curve }: { curve: Comparison["curve"] }) {
  if (curve.length < 2) return null;
  const W = 640, Hh = 160, pad = 4;
  const t0 = curve[0][0], t1 = curve[curve.length - 1][0];
  const series = [
    { i: 1, cls: "stroke-emerald-500" },
    { i: -1, cls: "stroke-emerald-300" },
    { i: 2, cls: "stroke-black/25" },
    { i: 3, cls: "stroke-sky-500" },
  ];
  const val = (p: Comparison["curve"][number], i: number) => (i === -1 ? (p[1] + p[2]) / 2 : p[i]);
  const all = curve.flatMap((p) => [p[1], p[2], p[3], 0]);
  const lo = Math.min(...all), hi = Math.max(...all);
  const x = (t: number) => pad + ((t - t0) / (t1 - t0)) * (W - 2 * pad);
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo || 1)) * (Hh - 2 * pad);
  return (
    <svg viewBox={`0 0 ${W} ${Hh}`} className="mt-4 w-full" role="img" aria-label="Cumulative result over time">
      <line x1={pad} x2={W - pad} y1={y(0)} y2={y(0)} className="stroke-black/10" strokeDasharray="3 4" />
      {series.map((s) => (
        <polyline key={s.i} fill="none" strokeWidth={s.i === 1 || s.i === 3 ? 2 : 1.5} className={s.cls}
          points={curve.map((p) => `${x(p[0]).toFixed(1)},${y(val(p, s.i)).toFixed(1)}`).join(" ")} />
      ))}
    </svg>
  );
}

const Fact = ({ n, of, line }: { n: number; of: number; line: string }) => (
  <div className="rounded-2xl bg-black/[0.03] p-3"><p className="text-lg font-medium">{n}<span className="text-sm text-black/40"> / {of}</span></p><p className="text-xs leading-snug text-black/55">{line}</p></div>
);
