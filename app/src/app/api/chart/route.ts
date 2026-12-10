import { NextResponse } from "next/server";
import { parseMint, priceChart, rv, vaultView } from "@/lib/server";

export const dynamic = "force-dynamic";

/** GET /api/chart?vault=<address>: CoinGecko hourly price with the vault's recent strikes and settlement prices. */
export async function GET(req: Request) {
  const addr = parseMint(new URL(req.url).searchParams.get("vault"));
  if (!addr) return NextResponse.json({ error: "needs vault=<address>" }, { status: 400 });
  try {
    const c = await priceChart(await vaultView(await rv().vault(addr)));
    return c ? NextResponse.json(c) : NextResponse.json({ error: "vault has no series yet" }, { status: 404 });
  } catch (e) {
    console.error("chart failed:", e instanceof Error ? e.message : "unknown error");
    return NextResponse.json({ error: "chart unavailable" }, { status: 502 });
  }
}
