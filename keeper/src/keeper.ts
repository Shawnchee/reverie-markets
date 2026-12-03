// Devnet keeper loop for the demo vault, with the taker bot. Devnet only.
//
//   pnpm keeper                     run until stopped (Ctrl-C)
//   pnpm keeper --epochs 3          stop after 3 series have settled (and the bot has claimed)
//   pnpm keeper --no-bot            keeper only: no simulated buyer
//
// Each tick (60 s) it looks at the vault and does at most what is due:
//   1. vault idle  -> the bot claims the last series if it is owed a payout, then the keeper opens a new series
//                     (CoinGecko spot, model ask; see scripts/src/vault.ts)
//   2. sale open   -> the bot buys BOT_QTY at the posted ask, once per series ("simulated buyer (our bot)")
//   3. expired     -> the keeper posts the CoinGecko hourly price for the expiry hour; if CoinGecko has not
//                     published it yet (seen ~32 min late), it retries every tick
// Every decision is appended to data/keeper-log.jsonl (devnet runs only), so the run can be audited.
import fs from "node:fs";
import path from "node:path";
import { ROOT, connection, explorer } from "../../scripts/src/lib.js";
import { NotYet, bot, buy, claim, fetchPosition, fetchSeries, keeper, open, settle, usd, vault, vaultState } from "../../scripts/src/vault.js";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const MAX_EPOCHS = Number(opt("--epochs") ?? Infinity);
const BOT = !flag("--no-bot");
const BOT_QTY = Number(opt("--bot-qty") ?? 10);
const TICK_S = Number(opt("--tick") ?? 60);
const LATE_WARN_S = 90 * 60; // past this, settlement needs a person (the curator can rotate the keeper)
const LOG_FILE = path.join(ROOT, "data/keeper-log.jsonl");
const LOCAL = !!process.env.RPC_URL_OVERRIDE;

let settledCount = 0;
let stopping = false;
const errorsSeen = new Map<string, number>();

function decide(action: string, detail: Record<string, unknown> = {}) {
  const entry = { t: new Date().toISOString(), vault: vault.toBase58(), action, ...detail };
  const { sig, ...rest } = entry as Record<string, unknown>;
  console.log(`[${entry.t}] ${action} ${JSON.stringify(rest).slice(0, 300)}${sig ? `\n  ${explorer(String(sig))}` : ""}`);
  if (!LOCAL) fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
}

/** Log a failure once per distinct message so a stuck state does not flood the log. */
function failed(action: string, e: any) {
  const msg = String(e?.message ?? e).slice(0, 400);
  const key = `${action}:${msg}`;
  const n = (errorsSeen.get(key) ?? 0) + 1;
  errorsSeen.set(key, n);
  if (n === 1 || n % 30 === 0) decide(`${action}.error`, { error: msg, repeats: n, logs: e?.logs?.slice(-5) });
}

async function tick() {
  const v = await vaultState();
  const epoch = Number(v.epoch);
  const now = Date.now() / 1000;
  if (v.paused) return decide("idle.paused", { epoch });

  if (!v.live) {
    // Vault idle. First let the bot collect the last series, then open the next one.
    if (BOT && epoch > 0) {
      const [s, pos] = await Promise.all([fetchSeries(epoch - 1), fetchPosition(epoch - 1)]);
      if (s && pos && !pos.claimed && Number(s.payoutPerContract) > 0) {
        try {
          const sig = await claim(epoch - 1);
          decide("bot.claim", { epoch: epoch - 1, qty: Number(pos.qty), amount: usd(Number(pos.qty) * Number(s.payoutPerContract)), sig });
        } catch (e) { failed("bot.claim", e); }
      }
    }
    if (settledCount >= MAX_EPOCHS) { stopping = true; return decide("stop", { reason: `${settledCount} series settled` }); }
    try {
      const o = await open();
      decide("keeper.open", {
        epoch: o.epoch, spotCoinGecko: usd(o.spot), strike: usd(o.k1), expiry: new Date(o.expiry * 1000).toISOString(),
        ask: usd(o.ask), modelPremium: usd(o.model), floor: usd(o.floor), floorBinds: o.ask > o.model,
        sigma: +o.sigma.toFixed(4), probItm: +o.probItm.toFixed(4), maxQty: o.maxQty, sig: o.sig,
      });
    } catch (e) { failed("keeper.open", e); }
    return;
  }

  const s = await fetchSeries(epoch);
  const expiry = Number(s.expiry);
  if (now < Number(s.saleEnd)) {
    const left = Number(s.maxQty) - Number(s.sold);
    const pos = BOT ? await fetchPosition(epoch) : null;
    if (BOT && !pos && left > 0) {
      const qty = Math.min(BOT_QTY, left);
      try {
        const sig = await buy(qty, epoch);
        decide("bot.buy", { epoch, qty, premium: usd(qty * Number(s.ask)), buyer: "simulated buyer (our bot)", botWallet: bot.publicKey.toBase58(), sig });
      } catch (e) { failed("bot.buy", e); }
    }
    return;
  }
  if (now < expiry) return; // sale closed, waiting for expiry

  try {
    const r = await settle(epoch);
    settledCount++;
    decide("keeper.settle", {
      epoch, coingeckoHour: new Date(r.cgTime * 1000).toISOString(), price: usd(r.price), strike: usd(r.k1),
      inTheMoney: r.payoutPerContract > 0, payoutPerContract: usd(r.payoutPerContract), sold: r.sold,
      buyersOwed: usd(r.payoutPerContract * r.sold), minutesAfterExpiry: +((Date.now() / 1000 - expiry) / 60).toFixed(1), sig: r.sig,
    });
  } catch (e) {
    if (e instanceof NotYet) {
      const late = now - expiry;
      const key = `settle.wait:${epoch}`;
      const n = (errorsSeen.get(key) ?? 0) + 1;
      errorsSeen.set(key, n);
      if (n === 1 || n % 10 === 0) decide("keeper.settle.waiting", { epoch, minutesAfterExpiry: +(late / 60).toFixed(1), reason: "CoinGecko hourly point not published yet" });
      if (late > LATE_WARN_S && n % 10 === 0) decide("keeper.settle.late", { epoch, note: "over 90 min; curator may need to step in" });
    } else failed("keeper.settle", e);
  }
}

async function main() {
  const conn = connection();
  const [kSol, bSol] = await Promise.all([conn.getBalance(keeper.publicKey), conn.getBalance(bot.publicKey)]);
  console.log(`keeper ${keeper.publicKey.toBase58()} (${(kSol / 1e9).toFixed(3)} SOL), bot ${BOT ? `${bot.publicKey.toBase58()} (${(bSol / 1e9).toFixed(3)} SOL), ${BOT_QTY}/series` : "off"}`);
  console.log(`vault ${vault.toBase58()}, tick ${TICK_S}s, epochs ${MAX_EPOCHS}${LOCAL ? " (localnet: no log file)" : `, log ${path.relative(ROOT, LOG_FILE)}`}`);
  if (kSol < 0.05e9) console.warn("warning: keeper SOL is low");
  decide("start", { bot: BOT, botQty: BOT_QTY, maxEpochs: Number.isFinite(MAX_EPOCHS) ? MAX_EPOCHS : null });
  process.on("SIGINT", () => { stopping = true; console.log("stopping after this tick"); });
  while (!stopping) {
    try { await tick(); } catch (e) { failed("tick", e); }
    if (stopping) break;
    await new Promise((r) => setTimeout(r, TICK_S * 1000));
  }
  process.exit(0);
}

main();
