// Pricing engine: realised vol from CoinGecko history, Black-Scholes, Greeks, series quotes.
// Every output is a model value: "model: Black-Scholes at realised vol, not a market price".
export const MODEL_LABEL = "model: Black-Scholes at realised vol, not a market price";
export * from "./normal.ts";
export * from "./vol.ts";
export * from "./blackScholes.ts";
export * from "./series.ts";
