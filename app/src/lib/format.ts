import type { ProductKind } from "@reverie/sdk";

// Kept free of server imports so client components can use it.
export interface SeriesLike { sold: number; ask: number; settled: boolean; payoutPerContract: number }

export const PRODUCT_NAME: Record<ProductKind, string> = { put: "put", putSpread: "put spread", callSpread: "call spread" };

export function money(n: number, d = 6) {
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
  return `${n < 0 ? "−" : ""}$${s}`;
}

/** Totals over settled series: premium the vault took in, payouts it owed buyers. */
export function outcome(v: { series: SeriesLike[] }) {
  const done = v.series.filter((s) => s.settled);
  const premiumIn = done.reduce((a, s) => a + s.ask * s.sold, 0);
  const paidOut = done.reduce((a, s) => a + s.payoutPerContract * s.sold, 0);
  return { settled: done.length, itm: done.filter((s) => s.payoutPerContract > 0).length, premiumIn, paidOut, net: premiumIn - paidOut };
}
