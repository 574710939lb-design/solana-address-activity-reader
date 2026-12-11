// Verified stablecoin mints on Solana mainnet.
// USDC mint is published by Circle (USDC contract addresses page) and the
// USDT mint by Tether (supported protocols page); both are also the mints
// recognised by Solana explorers. Matching is by mint address, never by
// token name/symbol, so look-alike tokens cannot impersonate them.
export const VERIFIED_TOKENS = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: {
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    coingeckoId: "usd-coin",
    source: "Circle, USDC contract addresses (Solana)",
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
    coingeckoId: "tether",
    source: "Tether, supported protocols (Solana)",
  },
};

// Native mint for wrapped SOL. Verified by mint address like the
// stablecoins; used to separate wSOL principal from the rent reserve
// when a wrapped-SOL token account is closed.
export const NATIVE_MINT = "So11111111111111111111111111111111111111112";

export const SOL = { symbol: "SOL", name: "Solana", decimals: 9, coingeckoId: "solana" };
export const LAMPORTS_PER_SOL = 1_000_000_000;
