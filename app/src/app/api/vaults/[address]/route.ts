import { NextResponse } from "next/server";
import { keeperLog, parseMint, rv, vaultView } from "@/lib/server";

export const dynamic = "force-dynamic";

/** GET /api/vaults/<address>: one vault, its series and the keeper's decision log for it. */
export async function GET(_req: Request, ctx: { params: Promise<{ address: string }> }) {
  const addr = parseMint((await ctx.params).address);
  if (!addr) return NextResponse.json({ error: "not a valid address" }, { status: 400 });
  try {
    const v = await rv().vault(addr);
    return NextResponse.json({ vault: await vaultView(v), log: keeperLog(addr.toBase58()) });
  } catch {
    return NextResponse.json({ error: "no vault at this address" }, { status: 404 });
  }
}
