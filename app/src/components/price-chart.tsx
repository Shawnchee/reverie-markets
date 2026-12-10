import type { PriceChart as Data } from "@/lib/server";

const hm = (s: number) => new Date(s * 1000).toISOString().slice(11, 16);
const md = (s: number) => new Date(s * 1000).toISOString().slice(5, 10);
const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumSignificantDigits: 5 })}`;

/** CoinGecko hourly price with each series' strike (during its hour) and the price it settled on. Server-rendered SVG. */
export function PriceChart({ d }: { d: Data }) {
  if (d.points.length < 2) return null;
  const W = 720, H = 220, L = 58, R = 12, T = 12, B = 26;
  const t0 = Math.min(d.points[0][0], ...d.series.map((s) => s.start));
  const t1 = Math.max(d.points[d.points.length - 1][0], ...d.series.map((s) => s.expiry));
  const ys = [...d.points.map((p) => p[1]), ...d.series.flatMap((s) => [s.k1, ...(s.k2 ? [s.k2] : []), ...(s.settled ? [s.settlePrice] : [])])];
  const pad = (Math.max(...ys) - Math.min(...ys)) * 0.08 || Math.max(...ys) * 0.01;
  const lo = Math.min(...ys) - pad, hi = Math.max(...ys) + pad;
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const settled = d.series.filter((s) => s.settled);
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad];

  return (
    <section className="mt-4 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-medium">Settled on CoinGecko&apos;s price</h2>
        <p className="font-mono text-[11px] text-black/45">/coins/{d.coinId}/market_chart/range · hourly</p>
      </div>
      <p className="mt-1 text-sm text-black/55">
        The line is CoinGecko&apos;s hourly {d.coinId} price. Each amber bar is a series&apos; strike during its hour; each dot is
        the CoinGecko price the keeper posted on chain at expiry. Anyone can re-fetch the same point and check it.
      </p>
      {d.cached && <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-xs text-amber-900">Cached snapshot of CoinGecko prices (this server has no API key).</p>}
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-4 w-full" role="img" aria-label={`CoinGecko hourly ${d.coinId} price with series strikes and settlement prices`}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-black/[0.06]" />
            <text x={L - 6} y={y(v) + 3} textAnchor="end" className="fill-black/40 text-[10px]">{usd(v)}</text>
          </g>
        ))}
        <text x={L} y={H - 8} className="fill-black/40 text-[10px]">{md(t0)} {hm(t0)} UTC</text>
        <text x={W - R} y={H - 8} textAnchor="end" className="fill-black/40 text-[10px]">{md(t1)} {hm(t1)} UTC</text>
        {d.series.map((s) => (
          <g key={s.epoch}>
            <rect x={x(s.start)} y={T} width={Math.max(1, x(s.expiry) - x(s.start))} height={H - T - B} className="fill-black/[0.025]" />
            {[s.k1, ...(s.k2 ? [s.k2] : [])].map((k, i) => (
              <line key={i} x1={x(s.start)} x2={x(s.expiry)} y1={y(k)} y2={y(k)} strokeWidth={2.5} className={i ? "stroke-amber-300" : "stroke-amber-500"} />
            ))}
          </g>
        ))}
        <polyline fill="none" strokeWidth={1.75} className="stroke-sky-600" points={d.points.map(([t, p]) => `${x(t).toFixed(1)},${y(p).toFixed(1)}`).join(" ")} />
        {settled.map((s) => (
          <circle key={s.epoch} cx={x(s.expiry)} cy={y(s.settlePrice)} r={4.5} strokeWidth={2} className={`stroke-white ${s.paid ? "fill-red-500" : "fill-emerald-500"}`}>
            <title>{`#${s.epoch} settled ${usd(s.settlePrice)} vs strike ${usd(s.k1)}`}</title>
          </circle>
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-black/55">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-sky-600" />CoinGecko hourly price</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-amber-500" />strike, during the series</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-emerald-500" />expired worthless: vault keeps the premium</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-red-500" />in the money: vault paid the buyer</span>
      </div>
      <p className="mt-3 text-[11px] text-black/40">{d.attribution} · prices as of {new Date(d.asOf).toUTCString()} · last {d.series.length} series</p>
    </section>
  );
}
