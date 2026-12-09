import { NextResponse } from "next/server";
import { NoKeyError, comparison, isCoinId } from "@/lib/server";

export const dynamic = "force-dynamic";

/** GET /api/compare?coin=<coingecko id>&otm=<bps>: put vault vs rolling limit buy, 31 days (744 hours) of hourly candles. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const coin = q.get("coin");
  const otm = Number(q.get("otm") ?? 100);
  if (!isCoinId(coin) || !Number.isInteger(otm) || otm < 100 || otm > 3000) {
    return NextResponse.json({ error: "needs coin=<CoinGecko id> and otm=<100..3000 bps>" }, { status: 400 });
  }
  try {
    return NextResponse.json(await comparison(coin, otm));
  } catch (e) {
    if (e instanceof NoKeyError) return NextResponse.json({ error: e.message }, { status: 503 });
    console.error("comparison failed:", e instanceof Error ? e.message : "unknown error");
    return NextResponse.json({ error: "CoinGecko candles unavailable for this coin right now" }, { status: 502 });
  }
}
