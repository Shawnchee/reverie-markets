import { NextResponse } from "next/server";
import { rv, vaultView } from "@/lib/server";

export const dynamic = "force-dynamic";

/** GET /api/vaults: every vault on the program, with its series history. Read from devnet. */
export async function GET() {
  try {
    const vaults = await rv().listVaults();
    const views = await Promise.all(vaults.map((v) => vaultView(v)));
    return NextResponse.json({ vaults: views.sort((a, b) => b.valueUsd - a.valueUsd) });
  } catch (e) {
    console.error("vault list failed:", e instanceof Error ? e.message : "unknown error");
    return NextResponse.json({ error: "could not read vaults from devnet" }, { status: 502 });
  }
}
