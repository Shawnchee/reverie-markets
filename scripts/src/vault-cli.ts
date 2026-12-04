// Permissionless vaults from the command line. Devnet only.
//
//   pnpm vault init-config                          admin, once: names the protocol keeper
//   pnpm vault create <mint> [put|putSpread|callSpread] [demo|wide] [nonce]
//                                                   anyone: a vault on any eligible token (--as <keys/name> picks the creator wallet)
//   pnpm vault list                                 every vault and whether the keeper runs it
//   pnpm vault status <vault>
//   pnpm vault deposit <vault> <usdc>               deployer deposits
//   pnpm vault withdraw <vault>                     deployer withdraws all shares
//
// Example: pnpm vault create METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL put demo
// The mint is the mainnet mint: an identifier only (settlement is in USDC, the vault never holds it).
import { PublicKey } from "@solana/web3.js";
import type { PresetName, ProductKind } from "@reverie/core";
import { loadKeypair } from "./lib.js";
import { PRODUCTS, admin, createVault, deposit, initConfig, keeperRefusal, listVaults, loadVault, status, withdraw } from "./protocol.js";

const argv = process.argv.slice(2);
// Positional args only: drop "--" and flags with their values (--as <key>).
const [cmd, a1, a2, a3, a4] = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--as");

const run: Record<string, () => Promise<void>> = {
  "init-config": initConfig,
  create: async () => {
    if (!a1) throw new Error("usage: pnpm vault create <mint> [put|putSpread|callSpread] [demo|wide] [nonce]");
    const kind = (a2 ?? "put") as ProductKind;
    if (!PRODUCTS.includes(kind)) throw new Error(`product must be one of ${PRODUCTS.join(", ")}`);
    const preset = (a3 ?? "demo") as PresetName;
    const i = process.argv.indexOf("--as");
    const creator = i >= 0 ? loadKeypair(process.argv[i + 1]) : admin; // any wallet can create
    await createVault(new PublicKey(a1), kind, preset, creator, Number(a4 ?? 0), process.argv.includes("--force"));
  },
  list: async () => {
    const vaults = await listVaults();
    if (!vaults.length) return console.log("no vaults yet: pnpm vault create <mint>");
    for (const r of vaults) {
      const refusal = await keeperRefusal(r).catch((e) => `check failed: ${e?.message ?? e}`);
      console.log(`${r.address.toBase58()}  ${r.label.padEnd(32)} epoch ${r.v.epoch} ${r.v.live ? "live" : "open"}  ${refusal ? `NOT RUN: ${refusal}` : "run by protocol keeper"}`);
    }
  },
  status: async () => { for (const r of a1 ? [await loadVault(new PublicKey(a1))] : await listVaults()) await status(r); },
  deposit: async () => { await deposit(await loadVault(new PublicKey(a1)), Number(a2 ?? 5)); },
  withdraw: async () => { await withdraw(await loadVault(new PublicKey(a1))); },
};

if (!run[cmd]) {
  console.log("usage: pnpm vault <init-config|create <mint> [product] [preset] [nonce]|list|status [vault]|deposit <vault> <usdc>|withdraw <vault>>");
  process.exit(1);
}
run[cmd]().then(() => process.exit(0)).catch((e) => {
  console.error(e?.message ?? e);
  if (e?.logs) console.error(e.logs.join("\n"));
  if (e?.transactionLogs) console.error(e.transactionLogs.join("\n"));
  process.exit(1);
});
