// SPIKE (3 Dec): can our program read a Pyth PriceUpdateV2 account on devnet with owner, feed id,
// Full verification, age and confidence checks? One real transaction on the JUP feed, then each
// rejection case by simulation (no fee). Devnet only. Run: pnpm --filter @reverie/scripts spike:pyth
import fs from "node:fs";
import path from "node:path";
import { PublicKey, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { AnchorProvider, Program, Wallet, BN } from "@anchor-lang/core";
import { ROOT, connection, loadKeypair, readState, recordTx, send, DEVNET_USDC } from "./lib.js";

const RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
const FEEDS = {
  JUP: { account: new PublicKey("7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5"), id: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996" },
  SOL: { account: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"), id: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d" },
};
const idBytes = (hex: string) => Array.from(Buffer.from(hex, "hex"));

/** Off-chain decode of PriceUpdateV2 (Borsh; the verification enum is 1 byte for Full, 2 for Partial). */
function decode(data: Buffer) {
  let o = 8 + 32;
  const full = data[o] === 1;
  o += full ? 1 : 2;
  const feedId = data.subarray(o, o + 32).toString("hex"); o += 32;
  const price = data.readBigInt64LE(o); o += 8;
  const conf = data.readBigUInt64LE(o); o += 8;
  const expo = data.readInt32LE(o); o += 4;
  const publishTime = Number(data.readBigInt64LE(o));
  return { verification: full ? "Full" : `Partial(${data[41]})`, feedId, price, conf, expo, publishTime };
}

async function main() {
  const conn = connection();
  const me = loadKeypair("deployer");
  const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/reverie_vault.json"), "utf8"));
  const program = new Program(idl, new AnchorProvider(conn, new Wallet(me), { commitment: "confirmed" }));
  const s = readState();

  for (const [name, f] of Object.entries(FEEDS)) {
    const acc = await conn.getAccountInfo(f.account);
    if (!acc) throw new Error(`${name} feed account missing`);
    const d = decode(acc.data);
    const now = Math.floor(Date.now() / 1000);
    const usd = Number(d.price) * 10 ** d.expo;
    const confBps = (Number(d.conf) / Number(d.price)) * 10_000;
    console.log(`${name}: owner=${acc.owner.toBase58() === RECEIVER.toBase58() ? "receiver" : acc.owner.toBase58()} ` +
      `verification=${d.verification} feedIdMatches=${d.feedId === f.id} price=$${usd.toFixed(6)} conf=${confBps.toFixed(1)}bps age≈${now - d.publishTime}s`);
  }

  const ix = (account: PublicKey, feedHex: string, maxAge: number, maxConfBps: number) =>
    program.methods.checkPrice(idBytes(feedHex), new BN(maxAge), maxConfBps).accounts({ priceUpdate: account }).instruction();

  // 1. Real transaction: JUP, its own feed id, age ≤ 1 h (the sponsored devnet JUP feed updates every few
  //    minutes; the keeper will post fresh Hermes updates for the 60 s rule), confidence ≤ 200 bps.
  const okSig = await send(conn, new Transaction().add(await ix(FEEDS.JUP.account, FEEDS.JUP.id, 3600, 200)), [me], 50_000);
  recordTx(s, "spike.pythCheckJup", okSig);
  const tx = await conn.getTransaction(okSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  console.log("  log:", tx?.meta?.logMessages?.find((l) => l.includes("pyth ok")));

  // 2. Rejections, by simulation.
  const expectFail = async (label: string, account: PublicKey, feedHex: string, maxAge: number, maxConfBps: number, expect: string) => {
    const t = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 50_000 }), await ix(account, feedHex, maxAge, maxConfBps));
    t.feePayer = me.publicKey;
    t.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const sim = await conn.simulateTransaction(t);
    const logs = sim.value.logs ?? [];
    const hit = logs.find((l) => l.includes(expect));
    const pass = sim.value.err !== null && hit !== undefined;
    console.log(`${pass ? "PASS" : "FAIL"} ${label}: ${hit ?? JSON.stringify(sim.value.err)}`);
    if (!pass) { console.log(logs.join("\n")); process.exitCode = 1; }
  };
  await expectFail("wrong feed id (SOL id on JUP account)", FEEDS.JUP.account, FEEDS.SOL.id, 3600, 200, "MismatchedFeedId");
  await expectFail("too old (max age 1 s)", FEEDS.JUP.account, FEEDS.JUP.id, 1, 200, "PriceTooOld");
  await expectFail("confidence cap 0 bps", FEEDS.JUP.account, FEEDS.JUP.id, 3600, 0, "ConfidenceTooWide");
  await expectFail("account not owned by the receiver (USDC mint)", new PublicKey(DEVNET_USDC), FEEDS.JUP.id, 3600, 200, "AccountOwnedByWrongProgram");
  await expectFail("receiver-owned but not a PriceUpdateV2 (receiver config)", PublicKey.findProgramAddressSync([Buffer.from("config")], RECEIVER)[0], FEEDS.JUP.id, 3600, 200, "AccountDiscriminatorMismatch");
}

main()
  .then(() => process.exit(process.exitCode ?? 0)) // web3.js keeps a websocket open
  .catch((e) => { console.error(e?.message ?? e); if (e.logs) console.error(e.logs.join("\n")); process.exit(1); });
