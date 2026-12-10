// The protocol keeper: runs every permissionless vault on the program, with the taker bot.
// Devnet only.
//
//   pnpm keeper                     run until stopped (Ctrl-C)
//   pnpm keeper --epochs 2          stop once every served vault has settled 2 series
//   pnpm keeper --no-bot            keeper only: no simulated buyer
//   pnpm keeper --vault <address>   run one vault only
//
// Each tick (60 s) it lists the vaults and, for each one it agrees to run, does at most what is due:
//   1. vault idle  -> the bot claims the last series if owed, then the keeper opens a new series
//                     (CoinGecko spot, model ask; see scripts/src/protocol.ts)
//   2. sale open   -> the bot buys BOT_QTY at the posted ask, once per series ("simulated buyer (our bot)")
//   3. expired     -> the keeper posts the CoinGecko hourly price for the expiry hour, retrying every
//                     tick until CoinGecko publishes it (seen ~32 min late)
// It refuses a vault whose stored CoinGecko id does not match CoinGecko's lookup of its mint, whose
// lot size is off, or whose token fails the eligibility policy (packages/core/src/vaults.ts), which
// includes Solana DEX pool liquidity from CoinGecko's on-chain API. Each series is also capped at a
// small fraction of that pool liquidity (maxQty = min(vault capacity, pool cap)).
// Fallback policy: if the expiry-hour price never appears, settlement waits for a person (the admin
// can replace the keeper); a missed settle blocks withdrawals until then. Stated in the README.
// Every decision is appended to data/keeper-log.jsonl (devnet runs only).
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { ELIGIBILITY_POLICY } from "@reverie/core";
import { ROOT, explorer } from "../../scripts/src/lib.js";
import {
  NotYet, bot, buy, claim, conn, fetchPosition, fetchSeries, keeper, keeperRefusal, listVaults, loadVault, open, settle, usd,
  type VaultRef,
} from "../../scripts/src/protocol.js";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const MAX_EPOCHS = Number(opt("--epochs") ?? Infinity);
const BOT = !flag("--no-bot");
const BOT_QTY = Number(opt("--bot-qty") ?? 10);
const TICK_S = Number(opt("--tick") ?? 60);
const ONLY = opt("--vault");
const LATE_WARN_S = 90 * 60;
const LOG_FILE = path.join(ROOT, "data/keeper-log.jsonl");
const LOCAL = !!process.env.RPC_URL_OVERRIDE;

const settledCount = new Map<string, number>();
const refused = new Map<string, string>();
const seen = new Map<string, number>();
let stopping = false;

function decide(ref: VaultRef | null, action: string, detail: Record<string, unknown> = {}) {
  const entry = { t: new Date().toISOString(), vault: ref?.address.toBase58(), coin: ref?.coinId, product: ref?.kind, action, ...detail };
  const { sig, t, ...rest } = entry as Record<string, unknown>;
  console.log(`[${t}] ${action} ${JSON.stringify(rest).slice(0, 320)}${sig ? `\n  ${explorer(String(sig))}` : ""}`);
  if (!LOCAL) fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
}

/** Count repeats of a key; true on the first and every `every`-th occurrence (log throttling). */
function due(key: string, every: number) {
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  return n === 1 || n % every === 0;
}

function failed(ref: VaultRef, action: string, e: any) {
  const msg = String(e?.message ?? e).slice(0, 400);
  if (due(`${ref.address}:${action}:${msg}`, 30)) decide(ref, `${action}.error`, { error: msg, logs: e?.logs?.slice(-5) });
}

async function tickVault(ref: VaultRef) {
  const v = ref.v;
  const key = ref.address.toBase58();
  const epoch = Number(v.epoch);
  const now = Date.now() / 1000;
  if (v.paused) return;

  if (!v.live) {
    if (BOT && epoch > 0) {
      const [s, pos] = await Promise.all([fetchSeries(ref.address, epoch - 1), fetchPosition(ref.address, epoch - 1)]);
      if (s && pos && !pos.claimed && Number(s.payoutPerContract) > 0) {
        try {
          const sig = await claim(ref, epoch - 1);
          decide(ref, "bot.claim", { epoch: epoch - 1, qty: Number(pos.qty), amount: usd(Number(pos.qty) * Number(s.payoutPerContract)), sig });
        } catch (e) { failed(ref, "bot.claim", e); }
      }
    }
    if ((settledCount.get(key) ?? 0) >= MAX_EPOCHS) return;
    try {
      const o = await open(ref);
      decide(ref, "keeper.open", {
        epoch: o.epoch, spotCoinGecko: usd(o.spot), strike: usd(o.k1), strike2: o.k2 ? usd(o.k2) : undefined, contract: `${o.lot} tokens`,
        expiry: new Date(o.expiry * 1000).toISOString(), ask: usd(o.ask), modelPremium: usd(o.model), floor: usd(o.floor), floorBinds: o.ask > o.model,
        sigma: +o.sigma.toFixed(4), probItm: +o.probItm.toFixed(4), maxQty: o.maxQty,
        capacityQty: o.capacityQty, poolCapQty: o.poolCapQty, poolReserveUsd: Math.round(o.poolReserveUsd), capBinds: o.capBinds, sig: o.sig,
      });
    } catch (e) { failed(ref, "keeper.open", e); }
    return;
  }

  const s = await fetchSeries(ref.address, epoch);
  const expiry = Number(s.expiry);
  if (now < Number(s.saleEnd)) {
    const left = Number(s.maxQty) - Number(s.sold);
    if (BOT && left > 0 && !(await fetchPosition(ref.address, epoch))) {
      const qty = Math.min(BOT_QTY, left);
      try {
        const sig = await buy(ref, qty, epoch);
        decide(ref, "bot.buy", { epoch, qty, premium: usd(qty * Number(s.ask)), buyer: "simulated buyer (our bot)", botWallet: bot.publicKey.toBase58(), sig });
      } catch (e) { failed(ref, "bot.buy", e); }
    }
    return;
  }
  if (now < expiry) return;

  try {
    const r = await settle(ref, epoch);
    settledCount.set(key, (settledCount.get(key) ?? 0) + 1);
    decide(ref, "keeper.settle", {
      epoch, coingeckoHour: new Date(r.cgTime * 1000).toISOString(), price: usd(r.price), strike: usd(r.k1), strike2: r.k2 ? usd(r.k2) : undefined,
      inTheMoney: r.payoutPerContract > 0, payoutPerContract: usd(r.payoutPerContract), sold: r.sold,
      buyersOwed: usd(r.payoutPerContract * r.sold), minutesAfterExpiry: +((Date.now() / 1000 - expiry) / 60).toFixed(1), sig: r.sig,
    });
  } catch (e) {
    if (!(e instanceof NotYet)) return failed(ref, "keeper.settle", e);
    const late = now - expiry;
    if (due(`${key}:wait:${epoch}`, 10)) decide(ref, "keeper.settle.waiting", { epoch, minutesAfterExpiry: +(late / 60).toFixed(1), reason: "CoinGecko hourly point not published yet" });
    if (late > LATE_WARN_S && due(`${key}:late:${epoch}`, 10)) decide(ref, "keeper.settle.late", { epoch, note: "over 90 min; the admin may need to step in" });
  }
}

async function tick() {
  const all = ONLY ? [await loadVault(new PublicKey(ONLY))] : await listVaults();
  const served: VaultRef[] = [];
  for (const ref of all) {
    const key = ref.address.toBase58();
    // A live series is always seen through (settle even if the token later fails eligibility).
    const refusal = ref.v.live ? null : await keeperRefusal(ref).catch((e) => `check failed: ${e?.message ?? e}`);
    if (refusal) {
      if (refused.get(key) !== refusal) decide(ref, "keeper.skip", { reason: refusal });
      refused.set(key, refusal);
      continue;
    }
    refused.delete(key);
    if (served.length >= ELIGIBILITY_POLICY.maxVaultsServed) {
      if (due(`${key}:cap`, 60)) decide(ref, "keeper.skip", { reason: `keeper serves at most ${ELIGIBILITY_POLICY.maxVaultsServed} vaults` });
      continue;
    }
    served.push(ref);
  }
  for (const ref of served) {
    try { await tickVault(ref); } catch (e) { failed(ref, "tick", e); }
  }
  const done = served.length > 0 && served.every((r) => (settledCount.get(r.address.toBase58()) ?? 0) >= MAX_EPOCHS && !r.v.live);
  if (done) { stopping = true; decide(null, "stop", { reason: `every served vault settled ${MAX_EPOCHS} series` }); }
}

async function main() {
  const [kSol, bSol] = await Promise.all([conn.getBalance(keeper.publicKey), conn.getBalance(bot.publicKey)]);
  console.log(`protocol keeper ${keeper.publicKey.toBase58()} (${(kSol / 1e9).toFixed(3)} SOL), bot ${BOT ? `${bot.publicKey.toBase58()} (${(bSol / 1e9).toFixed(3)} SOL), ${BOT_QTY}/series` : "off"}`);
  console.log(`tick ${TICK_S}s, epochs ${MAX_EPOCHS}${LOCAL ? " (localnet: no log file)" : `, log ${path.relative(ROOT, LOG_FILE)}`}`);
  if (kSol < 0.05e9) console.warn("warning: keeper SOL is low");
  decide(null, "start", { bot: BOT, botQty: BOT_QTY, maxEpochs: Number.isFinite(MAX_EPOCHS) ? MAX_EPOCHS : null, only: ONLY ?? null });
  process.on("SIGINT", () => { stopping = true; console.log("stopping after this tick"); });
  while (!stopping) {
    try { await tick(); } catch (e: any) { if (due(`tick:${e?.message}`, 30)) decide(null, "tick.error", { error: String(e?.message ?? e).slice(0, 400) }); }
    if (stopping) break;
    await new Promise((r) => setTimeout(r, TICK_S * 1000));
  }
  process.exit(0);
}

main();
