import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoinGeckoClient, PRO_BASE, PUBLIC_ONCHAIN_BASE } from "./client.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cg-test-"));
const SECRET = "CG-test-secret-do-not-leak";

function fakeFetch(responses: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const r = responses.shift() ?? { status: 500 };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

test("keyed: Pro base, key only in header, never in URL or cache", async () => {
  const dir = tmp();
  const f = fakeFetch([{ status: 200, body: { ok: 1 } }]);
  const cg = new CoinGeckoClient({ apiKey: SECRET, cacheDir: dir, fetchImpl: f.impl, minIntervalMs: 0 });
  const r = await cg.get("/onchain/networks/solana/pools/X", { a: 1 });
  assert.equal(r.source, "live");
  assert.ok(f.calls[0].url.startsWith(PRO_BASE + "/onchain/networks/solana/pools/X"));
  assert.equal(f.calls[0].headers["x-cg-pro-api-key"], SECRET);
  assert.ok(!f.calls[0].url.includes(SECRET));
  for (const file of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, file), "utf8").includes(SECRET));
});

test("keyless: maps /onchain to GeckoTerminal, sends no key header", async () => {
  const f = fakeFetch([{ status: 200, body: {} }]);
  const cg = new CoinGeckoClient({ apiKey: "", cacheDir: tmp(), fetchImpl: f.impl, minIntervalMs: 0 });
  await cg.get("/onchain/networks/solana/pools/X/ohlcv/hour", { limit: 1000 });
  assert.equal(f.calls[0].url, `${PUBLIC_ONCHAIN_BASE}/networks/solana/pools/X/ohlcv/hour?limit=1000`);
  assert.equal(f.calls[0].headers["x-cg-pro-api-key"], undefined);
});

test("retries 429 and 5xx, then succeeds", async () => {
  const f = fakeFetch([{ status: 429, headers: { "retry-after": "0.01" } }, { status: 503 }, { status: 200, body: { v: 7 } }]);
  const cg = new CoinGeckoClient({ apiKey: SECRET, cacheDir: tmp(), fetchImpl: f.impl, minIntervalMs: 0 });
  const r = await cg.get<{ v: number }>("/onchain/x");
  assert.equal(r.data.v, 7);
  assert.equal(f.calls.length, 3);
});

test("does not retry 4xx other than 429", async () => {
  const f = fakeFetch([{ status: 404 }, { status: 200 }]);
  const cg = new CoinGeckoClient({ apiKey: SECRET, cacheDir: tmp(), fetchImpl: f.impl, minIntervalMs: 0 });
  await assert.rejects(cg.get("/onchain/missing"), /404/);
  assert.equal(f.calls.length, 1);
});

test("ttl serves cache with original fetch time; offline reads cache only", async () => {
  const dir = tmp();
  const f = fakeFetch([{ status: 200, body: { n: 1 } }]);
  const cg = new CoinGeckoClient({ apiKey: SECRET, cacheDir: dir, fetchImpl: f.impl, minIntervalMs: 0 });
  const live = await cg.get("/onchain/p", {}, { ttlMs: Infinity });
  const again = await cg.get("/onchain/p", {}, { ttlMs: Infinity });
  assert.equal(again.source, "cache");
  assert.equal(again.fetchedAt, live.fetchedAt);
  assert.equal(f.calls.length, 1);

  // A keyless offline client reads the entry a keyed client wrote.
  const off = new CoinGeckoClient({ apiKey: "", cacheDir: dir, offline: true });
  const r = await off.get<{ n: number }>("/onchain/p");
  assert.equal(r.data.n, 1);
  await assert.rejects(off.get("/onchain/not-cached"), /offline/);
});
