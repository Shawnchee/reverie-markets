// CoinGecko API client. SERVER-SIDE ONLY: the key is read from the environment, sent only in the
// `x-cg-pro-api-key` header, and never logged, cached or returned.
//
// - With COINGECKO_API_KEY: Pro API (https://pro-api.coingecko.com/api/v3), paths as documented.
// - Without a key: the public GeckoTerminal API (same on-chain shapes, lower limits), so judges can
//   run keyless. `/onchain/...` paths map to GeckoTerminal by dropping the `/onchain` prefix.
// - Every response is written to a disk cache with its fetch time; `offline` reads only the cache.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
export const PUBLIC_ONCHAIN_BASE = "https://api.geckoterminal.com/api/v2";
export const ATTRIBUTION = "Data by CoinGecko API";

export type Source = "live" | "cache";

export interface CgResult<T> {
  data: T;
  /** ISO time the response was fetched from CoinGecko (from the cache entry when source = cache). */
  fetchedAt: string;
  source: Source;
  /** Request URL without any credentials. */
  url: string;
}

export interface CgClientOptions {
  apiKey?: string;
  /** Raw response cache directory. Default: <repo>/data/cache/raw */
  cacheDir?: string;
  /** Never hit the network; throw if a response is not cached. */
  offline?: boolean;
  maxRetries?: number;
  /** Minimum gap between requests. Default 130 ms with a key (500 rpm), 2.1 s keyless. */
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
  log?: (msg: string) => void;
}

export interface GetOptions {
  /** Serve from cache when the entry is younger than this. 0 = always refetch (still writes cache).
   * Infinity = immutable data (e.g. a closed historical window). Default 0. */
  ttlMs?: number;
}

type CacheEntry<T> = { fetchedAt: string; url: string; base: string; data: T };

export class CoinGeckoError extends Error {
  constructor(message: string, readonly status?: number, readonly url?: string) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CoinGeckoClient {
  readonly hasKey: boolean;
  readonly base: string;
  private readonly key?: string;
  private readonly cacheDir: string;
  private readonly offline: boolean;
  private readonly maxRetries: number;
  private readonly minIntervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (msg: string) => void;
  private nextSlot = 0;
  calls = 0;

  constructor(opts: CgClientOptions = {}) {
    this.key = opts.apiKey ?? process.env.COINGECKO_API_KEY ?? undefined;
    if (this.key === "") this.key = undefined;
    this.hasKey = !!this.key;
    this.base = this.hasKey ? PRO_BASE : PUBLIC_ONCHAIN_BASE;
    this.cacheDir = opts.cacheDir ?? path.resolve(process.cwd(), "data/cache/raw");
    this.offline = opts.offline ?? false;
    this.maxRetries = opts.maxRetries ?? 6;
    this.minIntervalMs = opts.minIntervalMs ?? (this.hasKey ? 130 : 2100);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.log = opts.log ?? (() => {});
  }

  /** Build the credential-free URL for a documented Pro API path such as `/onchain/networks/...`. */
  url(apiPath: string, params: Record<string, string | number | undefined> = {}): string {
    let p = apiPath;
    if (!this.hasKey) {
      if (!p.startsWith("/onchain/")) throw new CoinGeckoError(`Keyless mode supports only /onchain paths: ${p}`);
      p = p.slice("/onchain".length);
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    const q = qs.toString();
    return `${this.base}${p}${q ? `?${q}` : ""}`;
  }

  private cachePath(url: string): string {
    // Cache key ignores which base served it, so a keyed fetch can serve a later keyless run.
    const norm = url.replace(PRO_BASE + "/onchain", "ONCHAIN").replace(PUBLIC_ONCHAIN_BASE, "ONCHAIN").replace(PRO_BASE, "PRO");
    const h = crypto.createHash("sha256").update(norm).digest("hex").slice(0, 24);
    const slug = norm.replace(/^(ONCHAIN|PRO)/, "").replace(/[^a-zA-Z0-9]+/g, "_").slice(1, 80);
    return path.join(this.cacheDir, `${slug}__${h}.json`);
  }

  readCache<T>(url: string): CacheEntry<T> | undefined {
    const p = this.cachePath(url);
    if (!fs.existsSync(p)) return undefined;
    return JSON.parse(fs.readFileSync(p, "utf8")) as CacheEntry<T>;
  }

  private writeCache<T>(url: string, data: T, fetchedAt: string) {
    const p = this.cachePath(url);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const entry: CacheEntry<T> = { fetchedAt, url, base: this.base, data };
    fs.writeFileSync(p, JSON.stringify(entry));
  }

  async get<T = unknown>(apiPath: string, params: Record<string, string | number | undefined> = {}, opts: GetOptions = {}): Promise<CgResult<T>> {
    const url = this.url(apiPath, params);
    const ttl = opts.ttlMs ?? 0;
    const cached = this.readCache<T>(url);
    if (cached && (this.offline || Date.now() - Date.parse(cached.fetchedAt) < ttl)) {
      return { data: cached.data, fetchedAt: cached.fetchedAt, source: "cache", url };
    }
    if (this.offline) throw new CoinGeckoError(`Not cached (offline mode): ${url}`, undefined, url);
    const data = await this.fetchWithRetry<T>(url);
    const fetchedAt = new Date().toISOString();
    this.writeCache(url, data, fetchedAt);
    return { data, fetchedAt, source: "live", url };
  }

  private async throttle() {
    const now = Date.now();
    const wait = Math.max(0, this.nextSlot - now);
    this.nextSlot = Math.max(now, this.nextSlot) + this.minIntervalMs;
    if (wait) await sleep(wait);
  }

  private async fetchWithRetry<T>(url: string): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.key) headers["x-cg-pro-api-key"] = this.key;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.throttle();
      try {
        this.calls++;
        const res = await this.fetchImpl(url, { headers });
        if (res.ok) return (await res.json()) as T;
        const retryable = res.status === 429 || res.status >= 500;
        const body = (await res.text()).slice(0, 200);
        lastErr = new CoinGeckoError(`CoinGecko ${res.status} for ${url}: ${body}`, res.status, url);
        if (!retryable) throw lastErr;
        const ra = Number(res.headers.get("retry-after"));
        const backoff = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30_000, 1000 * 2 ** attempt) * (0.75 + Math.random() / 2);
        this.log(`  CoinGecko ${res.status}, retry ${attempt + 1}/${this.maxRetries} in ${Math.round(backoff)} ms`);
        await sleep(backoff);
      } catch (e) {
        if (e instanceof CoinGeckoError && e.status && e.status < 500 && e.status !== 429) throw e;
        lastErr = e;
        if (attempt === this.maxRetries) break;
        const backoff = Math.min(30_000, 1000 * 2 ** attempt);
        this.log(`  network error, retry ${attempt + 1}/${this.maxRetries} in ${backoff} ms`);
        await sleep(backoff);
      }
    }
    throw lastErr instanceof Error ? lastErr : new CoinGeckoError(String(lastErr));
  }
}
