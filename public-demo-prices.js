import { NATIVE_MINT, VERIFIED_TOKENS } from "./src/mints.js";

const priceIds = new Map([
  [NATIVE_MINT, "solana"],
  ...Object.entries(VERIFIED_TOKENS).map(([mint, token]) => [mint, token.coingeckoId]),
]);
const url =
  "https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/" +
  [...priceIds.keys()].join(",");

// Use CoinGecko's separate public on-chain API for the keyless hosted demo.
// Return upstream errors intact so PriceService retains its Retry-After logic.
export async function fetchOnChainPrices(_input, { signal } = {}) {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal });
  if (!response.ok) return response;

  const result = await response.json();
  const tokenPrices = result?.data?.attributes?.token_prices;
  const prices = {};
  for (const [mint, id] of priceIds) {
    const value = Number(tokenPrices?.[mint]);
    if (Number.isFinite(value) && value > 0) prices[id] = { usd: value };
  }
  return Response.json(prices);
}
