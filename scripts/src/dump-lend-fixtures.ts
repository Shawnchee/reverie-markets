// pnpm fixtures: snapshot the devnet Jupiter Lend USDC market for the LiteSVM program tests.
// Writes tests/fixtures/lend/accounts/*.json (committed) and tests/fixtures/lend/programs/*.so
// (gitignored: Jupiter's deployed bytecode is fetched, not redistributed). Read-only, devnet.
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { ROOT, connection, DEVNET_USDC } from "./lib.js";
import { LEND, lendMarket } from "./spike-lend.js";

const OUT = path.join(ROOT, "tests/fixtures/lend");
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const PROGRAMDATA_HEADER = 45; // u32 tag + u64 slot + Option<Pubkey>

async function main() {
  const conn = connection();
  const m = await lendMarket(conn, new PublicKey(DEVNET_USDC));
  const accounts: Record<string, PublicKey> = {
    usdc_mint: new PublicKey(DEVNET_USDC),
    f_token_mint: m.fTokenMint,
    claim_account: m.claimAccount,
    lending_admin: m.accounts.lendingAdmin,
    lending: m.accounts.lending,
    supply_token_reserves_liquidity: m.accounts.supplyTokenReservesLiquidity,
    lending_supply_position_on_liquidity: m.accounts.lendingSupplyPositionOnLiquidity,
    rate_model: m.accounts.rateModel,
    lend_vault: m.accounts.lendVault,
    liquidity: m.accounts.liquidity,
    rewards_rate_model: m.accounts.rewardsRateModel,
  };
  fs.mkdirSync(path.join(OUT, "accounts"), { recursive: true });
  fs.mkdirSync(path.join(OUT, "programs"), { recursive: true });
  const slot = await conn.getSlot();
  const index: Record<string, string> = {};
  for (const [name, key] of Object.entries(accounts)) {
    const a = await conn.getAccountInfo(key);
    if (!a) {
      console.log(`  ${name} ${key.toBase58()}: not found (skipped)`);
      continue;
    }
    fs.writeFileSync(path.join(OUT, "accounts", `${name}.json`), JSON.stringify({
      pubkey: key.toBase58(), lamports: a.lamports, owner: a.owner.toBase58(), executable: a.executable,
      data: a.data.toString("base64"),
    }) + "\n");
    index[name] = key.toBase58();
    console.log(`  ${name} ${key.toBase58()} (${a.data.length} bytes)`);
  }
  for (const [name, id] of [["lending", LEND.lendingProgram], ["liquidity", LEND.liquidityProgram]] as const) {
    const prog = await conn.getAccountInfo(id);
    if (!prog?.owner.equals(UPGRADEABLE_LOADER)) throw new Error(`${name} is not an upgradeable program`);
    const programData = new PublicKey(prog.data.subarray(4, 36));
    const pd = await conn.getAccountInfo(programData);
    if (!pd) throw new Error(`${name} programdata missing`);
    fs.writeFileSync(path.join(OUT, "programs", `${name}.so`), pd.data.subarray(PROGRAMDATA_HEADER));
    index[`program_${name}`] = id.toBase58();
    console.log(`  program ${name} ${id.toBase58()} (${pd.data.length - PROGRAMDATA_HEADER} bytes)`);
  }
  fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ cluster: "devnet", slot, fetchedAt: new Date().toISOString(), accounts: index }, null, 1) + "\n");
  console.log(`Wrote ${OUT} at slot ${slot}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e?.message ?? e); process.exit(1); });
