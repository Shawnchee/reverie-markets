import Link from "next/link";
import { notFound } from "next/navigation";
import { Shell } from "@/components/shell";
import { explorerAddr } from "@/components/brand";
import { keeperLog, parseMint, priceChart, rv, vaultView, type PriceChart as ChartData, type VaultView } from "@/lib/server";
import { PriceChart } from "@/components/price-chart";
import { PRODUCT_NAME, money, outcome } from "@/lib/format";
import { LimitComparison } from "@/components/limit-comparison";
import { VaultActions } from "@/components/vault-actions";

export const dynamic = "force-dynamic";

const time = (s: number) => new Date(s * 1000).toISOString().slice(5, 16).replace("T", " ") + " UTC";
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

export default async function VaultPage({ params }: { params: Promise<{ address: string }> }) {
  const addr = parseMint((await params).address);
  if (!addr) notFound();
  let v: VaultView;
  try { v = await vaultView(await rv().vault(addr)); } catch { notFound(); }
  const log = keeperLog(v.address);
  let chart: ChartData | null = null;
  try { chart = await priceChart(v); } catch (e) { console.error("price chart failed:", e instanceof Error ? e.message : "unknown error"); }
  const o = outcome(v);
  const lot = 10 ** v.lotExp;

  return (
    <Shell>
      <Link href="/vaults" className="text-sm text-black/50 hover:text-black">← Vaults</Link>
      <h1 className="mt-2 font-serif text-[40px] leading-[1.1] sm:text-[56px]">{v.coinId} <span className="text-black/40">{PRODUCT_NAME[v.kind]}</span></h1>
      <p className="mt-3 text-sm text-black/55">
        Vault <a className="font-mono underline" href={explorerAddr(v.address)} target="_blank" rel="noreferrer">{short(v.address)}</a> ·
        created by <a className="font-mono underline" href={explorerAddr(v.creator)} target="_blank" rel="noreferrer">{short(v.creator)}</a> (no powers after creation) ·
        strike {v.minOtmBps / 100}% from CoinGecko spot · 1 contract = {lot.toLocaleString()} {lot === 1 ? "token" : "tokens"}
      </p>

      <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card k="In vault (USDC)" v={money(v.valueUsd, 4)} />
        <Card k="Series settled" v={`${o.settled}`} sub={`${o.itm} paid the buyer`} />
        <Card k="Premium taken in" v={money(o.premiumIn)} />
        <Card k="Paid to buyers" v={money(o.paidOut)} />
      </dl>
      <p className="mt-2 text-xs text-black/45">Devnet. Buyers are our bot (simulated); see the Sold column. Amounts are cents: this proves the mechanism, not returns.</p>

      {chart && <PriceChart d={chart} />}

      <VaultActions vault={v.address} live={v.live} totalShares={v.totalShares} valueUsd={v.valueUsd} />

      <section className="mt-4 rounded-[2rem] bg-white p-5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.12)] sm:p-6">
        <h2 className="font-medium">Series</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs text-black/45">
              <tr><th className="py-2 font-normal">#</th><th className="font-normal">Expiry</th><th className="font-normal">Spot at open</th><th className="font-normal">Strike</th><th className="font-normal">CoinGecko at expiry</th><th className="font-normal">Sold</th><th className="font-normal">Premium in</th><th className="font-normal">Paid out</th></tr>
            </thead>
            <tbody>
              {v.series.map((s) => {
                const paid = s.payoutPerContract * s.sold;
                return (
                  <tr key={s.epoch} className="border-t border-black/5">
                    <td className="py-2.5">{s.epoch}</td>
                    <td>{time(s.expiry)}</td>
                    <td>{money(s.spotAtOpen)}</td>
                    <td>{money(s.k1)}{s.k2 ? ` / ${money(s.k2)}` : ""}</td>
                    <td>{s.settled ? money(s.settlePrice) : <span className="text-black/45">{s.expiry * 1000 > Date.now() ? "live" : "waiting for CoinGecko"}</span>}</td>
                    <td>{s.sold}/{s.maxQty}</td>
                    <td>{money(s.ask * s.sold)}</td>
                    <td className={paid > 0 ? "text-red-600" : ""}>{s.settled ? money(paid) : "–"}</td>
                  </tr>
                );
              })}
              {v.series.length === 0 && <tr><td colSpan={8} className="py-3 text-black/50">No series yet. The protocol keeper opens one each hour while it runs.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {v.kind === "put" && <LimitComparison coinId={v.coinId} otmBps={v.minOtmBps} />}

      <section className="mt-4 rounded-[2rem] bg-night p-5 text-white sm:p-6">
        <h2 className="font-medium">Keeper decision log</h2>
        <p className="mt-1 text-xs text-white/45">Every input the protocol keeper used, from CoinGecko, with the transaction it sent.</p>
        <ol className="mt-4 space-y-2 font-mono text-[12px] leading-relaxed">
          {log.filter((e) => e.action !== "keeper.settle.waiting").slice(-40).map((e, i) => <LogLine key={i} e={e} />)}
          {log.length === 0 && <li className="text-white/50">No log for this vault in this deployment.</li>}
        </ol>
      </section>
    </Shell>
  );
}

function LogLine({ e }: { e: Record<string, any> }) {
  const t = String(e.t ?? "").slice(5, 16).replace("T", " ");
  const sig = e.sig as string | undefined;
  let what = String(e.action);
  if (e.action === "keeper.open") what = `open #${e.epoch}: CoinGecko spot ${e.spotCoinGecko}, strike ${e.strike}${e.strike2 ? `/${e.strike2}` : ""}, σ ${e.sigma}, model ${e.modelPremium}${e.floorBinds ? `, floor ${e.floor} binds` : ""}, ask ${e.ask}${e.poolCapQty != null ? `, max ${e.maxQty} contracts (pool liquidity $${Number(e.poolReserveUsd).toLocaleString()} caps at ${e.poolCapQty}${e.capBinds ? ", binds" : ""})` : ""}`;
  else if (e.action === "keeper.settle") what = `settle #${e.epoch}: CoinGecko ${String(e.coingeckoHour ?? "").slice(11, 16)} UTC price ${e.price} vs strike ${e.strike} → ${e.inTheMoney ? `ITM, pays ${e.payoutPerContract}/contract` : "expired worthless"} (${e.minutesAfterExpiry} min after expiry)`;
  else if (e.action === "bot.buy") what = `bot buys ${e.qty} for ${e.premium} (simulated buyer)`;
  else if (String(e.action).endsWith(".error")) what = `${String(e.action).replace("keeper.", "").replace(".error", "")} failed, retried next tick: ${e.error}`;
  else if (e.action === "bot.claim") what = `bot claims ${e.amount ?? ""}`;
  return (
    <li className="flex gap-3">
      <span className="shrink-0 text-white/35">{t}</span>
      <span className="text-white/85">{what}{sig && <> · <a className="text-cyan underline" href={`https://explorer.solana.com/tx/${sig}?cluster=devnet`} target="_blank" rel="noreferrer">tx</a></>}</span>
    </li>
  );
}

const Card = ({ k, v, sub }: { k: string; v: string; sub?: string }) => (
  <div className="rounded-3xl bg-white p-4 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.1)]">
    <dt className="text-xs text-black/45">{k}</dt><dd className="mt-1 text-lg font-medium">{v}</dd>{sub && <p className="text-xs text-black/45">{sub}</p>}
  </div>
);
