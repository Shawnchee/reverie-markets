// Meteora DLMM bin math (classic lb_clmm). Pure functions, no SDK.
//
// A bin's price per raw unit is (1 + binStep / 10_000) ^ binId (token Y raw per token X raw).
// In UI units (decimals applied): price = raw × 10^(decimalsX − decimalsY).
// Bins are constant-sum: inside one bin X trades for Y at exactly that bin's price.
// Bin arrays hold 70 bins; array index = floor(binId / 70).

export const BINS_PER_ARRAY = 70;
export const BPS = 10_000;

export interface PairDecimals {
  /** Base token (X) decimals, e.g. BONK 5. */
  x: number;
  /** Quote token (Y) decimals, e.g. USDC 6. */
  y: number;
}

/** Price per raw unit (Y raw per X raw). */
export function rawPriceOfBin(binId: number, binStep: number): number {
  return Math.exp(binId * Math.log1p(binStep / BPS));
}

/** UI price (quote per base) of a bin. */
export function priceOfBin(binId: number, binStep: number, dec: PairDecimals): number {
  return rawPriceOfBin(binId, binStep) * 10 ** (dec.x - dec.y);
}

export type Rounding = "floor" | "ceil" | "nearest";

/** Bin id whose price is closest to (or bounds) a UI price. */
export function binOfPrice(price: number, binStep: number, dec: PairDecimals, rounding: Rounding = "floor"): number {
  if (!(price > 0)) throw new Error(`price must be > 0, got ${price}`);
  const raw = price / 10 ** (dec.x - dec.y);
  const exact = Math.log(raw) / Math.log1p(binStep / BPS);
  // Guard against float noise right at a bin boundary (e.g. 1.9999999999 -> 2).
  const snapped = Math.abs(exact - Math.round(exact)) < 1e-9 ? Math.round(exact) : exact;
  return rounding === "floor" ? Math.floor(snapped) : rounding === "ceil" ? Math.ceil(snapped) : Math.round(snapped);
}

export function binArrayIndex(binId: number): number {
  return Math.floor(binId / BINS_PER_ARRAY);
}

/** Bin-array indexes covering [minBin, maxBin], ascending (what the CPI needs as remaining accounts). */
export function binArrayIndexesFor(minBin: number, maxBin: number): number[] {
  const out: number[] = [];
  for (let i = binArrayIndex(minBin); i <= binArrayIndex(maxBin); i++) out.push(i);
  return out;
}

export interface BinRange {
  minBinId: number;
  maxBinId: number;
}

export const binCount = (r: BinRange) => r.maxBinId - r.minBinId + 1;

/**
 * One-sided bid range for a price zone [lo, hi] (UI prices), entirely below the active bin.
 * Bins whose price lies inside [lo, hi]; capped at `maxBins`, keeping the bins nearest the price
 * (the top of the zone). Returns null when no bin of the zone is below the active bin.
 * Mirrors the on-chain rule: maxBinId < activeId.
 */
export function bidRangeForZone(
  zone: { lo: number; hi: number },
  activeId: number,
  binStep: number,
  dec: PairDecimals,
  maxBins: number,
): BinRange | null {
  if (!(zone.lo > 0 && zone.hi > zone.lo)) throw new Error("zone must satisfy 0 < lo < hi");
  if (maxBins < 1) throw new Error("maxBins must be >= 1");
  const top = Math.min(binOfPrice(zone.hi, binStep, dec, "floor"), activeId - 1);
  const bottomInZone = binOfPrice(zone.lo, binStep, dec, "ceil");
  const bottom = Math.max(bottomInZone, top - maxBins + 1);
  return bottom > top ? null : { minBinId: bottom, maxBinId: top };
}

/**
 * Spot (uniform) split of `totalY` raw quote units over a range. Integer amounts; the remainder
 * goes one unit each to the highest bins (nearest price), so the sum is exact.
 */
export function spotSplit(totalY: bigint, r: BinRange): Map<number, bigint> {
  const n = BigInt(binCount(r));
  if (n <= 0n) throw new Error("empty range");
  const each = totalY / n;
  let rem = totalY - each * n;
  const out = new Map<number, bigint>();
  for (let b = r.maxBinId; b >= r.minBinId; b--) {
    out.set(b, each + (rem > 0n ? 1n : 0n));
    if (rem > 0n) rem--;
  }
  return out;
}

/** Base received when a bin holding `yUi` quote is fully crossed downward (constant-sum, before fees). */
export function baseFromFilledBin(yUi: number, binId: number, binStep: number, dec: PairDecimals): number {
  return yUi / priceOfBin(binId, binStep, dec);
}

/** Price distance between adjacent bins as a fraction (binStep / 10_000). */
export const binWidthFraction = (binStep: number) => binStep / BPS;
