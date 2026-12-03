// Manual devnet keeper for one demo vault (first cut of the 9 Dec keeper). Devnet only.
//
//   pnpm epoch init                 create the demo vault (JUP cash-secured put, 1-hour epochs)
//   pnpm epoch deposit <usdc>       deployer deposits
//   pnpm epoch open                 keeper posts the live CoinGecko spot + open_series
//   pnpm epoch buy <contracts>      taker bot buys (labelled "simulated buyer (our bot)")
//   pnpm epoch settle               keeper posts the CoinGecko hourly price at expiry
//   pnpm epoch claim                taker bot claims the last settled series
//   pnpm epoch withdraw             deployer withdraws all shares
//   pnpm epoch status
//
// The actions live in vault.ts; `pnpm keeper` runs them in a loop.
import { init, deposit, open, buy, settle, claim, withdraw, status } from "./vault.js";

const [cmd, arg] = process.argv.slice(2);
const run: Record<string, () => Promise<void>> = {
  init, status, withdraw,
  open: async () => { await open(); },
  settle: async () => { await settle(); },
  claim: async () => { await claim(); },
  deposit: () => deposit(Number(arg ?? 10)),
  buy: async () => { await buy(Number(arg ?? 10)); },
};
if (!run[cmd]) {
  console.log("usage: pnpm epoch <init|deposit <usdc>|open|buy <qty>|settle|claim|withdraw|status>");
  process.exit(1);
}
run[cmd]().then(() => process.exit(0)).catch((e) => { console.error(e?.message ?? e); if (e?.logs) console.error(e.logs.join("\n")); if (e?.transactionLogs) console.error(e.transactionLogs.join("\n")); process.exit(1); });
