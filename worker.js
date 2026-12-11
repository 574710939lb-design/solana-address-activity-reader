import { httpServerHandler } from "cloudflare:node";
import { createApp } from "./server.js";
import { SolanaRpc } from "./src/rpc.js";
import { PublicDemoRpc } from "./public-demo-rpc.js";
import { PriceService } from "./src/prices.js";
import { fetchOnChainPrices } from "./public-demo-prices.js";

const apiPaths = new Set(["/api/health", "/api/demo", "/api/activity"]);
const workerFetch = (input, init) => fetch(input, init);
let handleApi;

export default {
  fetch(request, env, context) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    if (!apiPaths.has(pathname)) {
      return Response.json({ error: "not found" }, { status: 404 });
    }

    const rpc = env.SOLANA_RPC_URL
      ? new SolanaRpc({ url: env.SOLANA_RPC_URL, fetchImpl: workerFetch })
      : new PublicDemoRpc({ url: "https://solana-rpc.publicnode.com", fetchImpl: workerFetch });
    handleApi ??= httpServerHandler(createApp({
      rpc,
      prices: new PriceService({
        demoKey: env.COINGECKO_DEMO_API_KEY || "",
        fetchImpl: env.COINGECKO_DEMO_API_KEY ? workerFetch : fetchOnChainPrices,
      }),
      priceSource: env.COINGECKO_DEMO_API_KEY ? "CoinGecko" : "GeckoTerminal by CoinGecko",
    }));
    return handleApi.fetch(request, env, context);
  },
};
