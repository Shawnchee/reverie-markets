// Devnet setup: mock long-tail token (mBONK, MOCK, no value) + DLMM pool mBONK/USDC (Circle devnet),
// bin step 80, base fee 0.2%. Seeds two-sided liquidity from the deployer and does one test swap.
// Idempotent: each step records its result in data/devnet.json and is skipped on re-run.
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
} from "@solana/spl-token";
import BN from "bn.js";
import DLMM from "./dlmm.js";
import { ActivationType, StrategyType, deriveCustomizablePermissionlessLbPair } from "@meteora-ag/dlmm";
import { connection, loadKeypair, readState, writeState, recordTx, send, DEVNET_USDC, DLMM_PROGRAM } from "./lib.js";

const BIN_STEP = 80;
const FEE_BPS = 20; // 0.2%, same as mainnet BONK-USDC
const MOCK_DECIMALS = 5; // BONK uses 5
const START_PRICE = 0.00002; // USDC per mBONK at launch (MOCK; roughly BONK's order of magnitude)
const SEED_USDC = 10; // UI units
const SEED_BINS = 30; // each side of the active bin

async function main() {
  const conn = connection();
  const deployer = loadKeypair("deployer");
  const s = readState();
  const usdc = new PublicKey(DEVNET_USDC);
  console.log("deployer", deployer.publicKey.toBase58());

  // 1. Mock token mint
  if (!s.mockMint) {
    const mint = await createMint(conn, deployer, deployer.publicKey, null, MOCK_DECIMALS);
    s.mockMint = mint.toBase58();
    s.mockLabel = "mBONK (MOCK token, devnet only, no value)";
    writeState(s);
    console.log("mock mint", s.mockMint);
  }
  const mock = new PublicKey(s.mockMint as string);
  const deployerMock = await getOrCreateAssociatedTokenAccount(conn, deployer, mock, deployer.publicKey);
  if (deployerMock.amount === 0n) {
    const sig = await mintTo(conn, deployer, mock, deployerMock.address, deployer, 100_000_000_000n * 10n ** BigInt(MOCK_DECIMALS));
    recordTx(s, "mintMock", sig);
  }

  // 2. DLMM pool (token X = mBONK, token Y = USDC)
  if (!s.lbPair) {
    const pricePerLamport = DLMM.getPricePerLamport(MOCK_DECIMALS, 6, START_PRICE);
    const activeId = DLMM.getBinIdFromPrice(pricePerLamport, BIN_STEP, false);
    console.log("start active id", activeId);
    const tx = await DLMM.createCustomizablePermissionlessLbPair2(
      conn,
      new BN(BIN_STEP),
      mock,
      usdc,
      new BN(activeId),
      new BN(FEE_BPS),
      ActivationType.Timestamp,
      false,
      deployer.publicKey,
    );
    const sig = await send(conn, tx, [deployer]);
    recordTx(s, "createPool", sig);
    const [pair] = deriveCustomizablePermissionlessLbPair(mock, usdc, new PublicKey(DLMM_PROGRAM));
    s.lbPair = pair.toBase58();
    s.binStep = BIN_STEP;
    s.feeBps = FEE_BPS;
    writeState(s);
    console.log("lb pair", s.lbPair);
  }
  const pool = await DLMM.create(conn, new PublicKey(s.lbPair as string), { cluster: "devnet" });

  // 3. Seed two-sided liquidity (Spot, ±SEED_BINS around the active bin)
  if (!s.seedPosition) {
    const active = await pool.getActiveBin();
    const pos = Keypair.generate();
    const yAmount = new BN(SEED_USDC * 1e6);
    // Same USD value on the X side at the active price.
    const xAmount = new BN(Math.floor((SEED_USDC / START_PRICE) * 10 ** MOCK_DECIMALS).toString());
    const tx = await pool.initializePositionAndAddLiquidityByStrategy({
      positionPubKey: pos.publicKey,
      user: deployer.publicKey,
      totalXAmount: xAmount,
      totalYAmount: yAmount,
      strategy: {
        minBinId: active.binId - SEED_BINS,
        maxBinId: active.binId + SEED_BINS,
        strategyType: StrategyType.Spot,
      },
      slippage: 1,
    });
    const sig = await send(conn, tx as Transaction, [deployer, pos], 1_000_000);
    s.seedPosition = pos.publicKey.toBase58();
    recordTx(s, "seedLiquidity", sig);
  }

  // 4. Test swap: 0.5 USDC -> mBONK
  if (!s.txs?.testSwap) {
    await pool.refetchStates();
    const swapForY = false; // Y (USDC) in, X out
    const binArrays = await pool.getBinArrayForSwap(swapForY, 4);
    const inAmount = new BN(500_000);
    const q = pool.swapQuote(inAmount, swapForY, new BN(100), binArrays);
    const tx = await pool.swap({
      inToken: usdc,
      outToken: mock,
      inAmount,
      minOutAmount: q.minOutAmount,
      lbPair: pool.pubkey,
      user: deployer.publicKey,
      binArraysPubkey: q.binArraysPubkey,
    });
    const sig = await send(conn, tx, [deployer]);
    recordTx(s, "testSwap", sig);
    const acct = await getAccount(conn, deployerMock.address);
    console.log("  swap out (quoted)", q.outAmount.toString(), "deployer mBONK now", acct.amount.toString());
  }

  await pool.refetchStates();
  const active = await pool.getActiveBin();
  console.log("active bin", active.binId, "price/lamport", active.price);
  s.activeIdAtSetup = active.binId;
  writeState(s);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
