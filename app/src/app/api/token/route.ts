import { NextResponse } from "next/server";
import { CoinGeckoError } from "@reverie/core";
import { NoKeyError, checkToken, parseMint } from "@/lib/server";

export const dynamic = "force-dynamic";

/** GET /api/token?mint=<SPL mint>: CoinGecko coin, eligibility and a quote preview. Server-side key. */
export async function GET(req: Request) {
  const mint = parseMint(new URL(req.url).searchParams.get("mint"));
  if (!mint) return NextResponse.json({ error: "not a valid Solana mint address" }, { status: 400 });
  try {
    return NextResponse.json(await checkToken(mint));
  } catch (e) {
    if (e instanceof NoKeyError) return NextResponse.json({ error: e.message }, { status: 503 });
    if (e instanceof CoinGeckoError && e.status === 404) {
      return NextResponse.json({ error: "CoinGecko has no coin for this mint, so it cannot be priced or settled" }, { status: 404 });
    }
    console.error("token check failed:", e instanceof Error ? e.message : "unknown error");
    return NextResponse.json({ error: "CoinGecko lookup failed; try again shortly" }, { status: 502 });
  }
}
