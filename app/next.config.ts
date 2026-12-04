import path from "node:path";
import type { NextConfig } from "next";

const root = path.resolve(import.meta.dirname, "..");
// Server-side secrets (COINGECKO_API_KEY, SOLANA_RPC_URL) are read from the repo-root .env by
// src/lib/server.ts. Nothing is NEXT_PUBLIC_*, so neither value reaches the browser bundle.
const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@reverie/core", "@reverie/sdk"],
  turbopack: { root },
  outputFileTracingRoot: root,
};
export default config;
