import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEnvFile } from "./src/env.js";
import { isValidSolanaAddress } from "./src/address.js";
import { SolanaRpc } from "./src/rpc.js";
import { PriceService } from "./src/prices.js";
import { describeTransaction } from "./src/activity.js";
import { collectSignatures } from "./src/collect.js";
import { DEMO_ADDRESS, demoTransactions, DEMO_PRICES } from "./fixtures/demo.js";

const root = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ rpc, prices, priceSource = "CoinGecko" } = {}) {
  const rpcClient =
    rpc || new SolanaRpc({ url: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com" });
  const priceService =
    prices || new PriceService({ demoKey: process.env.COINGECKO_DEMO_API_KEY || "" });

  async function activityFor(address) {
    // Merge signatures from the wallet and its current USDC/USDT token
    // accounts: a token transfer into an existing token account may not
    // include the owner in the transaction accountKeys at all.
    const [{ signatures, coverage }, priceResult] = await Promise.all([
      collectSignatures(rpcClient, address, { limit: 10 }),
      priceService.getPrices(),
    ]);
    if (rpcClient.coverageNote) {
      coverage.usesAssociatedAddresses = true;
      coverage.notes = [rpcClient.coverageNote, ...coverage.notes.slice(2)];
    }
    const items = new Array(signatures.length);
    let next = 0;
    async function worker() {
      while (next < signatures.length) {
        const i = next++;
        const sig = signatures[i];
        let tx = null;
        for (let attempt = 0; attempt < 2 && !tx; attempt++) {
          try {
            tx = await rpcClient.getTransaction(sig.signature);
          } catch {
            tx = null;
          }
        }
        items[i] = describeTransaction(tx, address, sig, priceResult.prices);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, signatures.length) }, worker));
    return {
      address,
      isTestData: false,
      items,
      coverage,
      prices: priceResult.prices,
      pricesFetchedAt: priceResult.fetchedAt,
      priceSource,
      pricesStale: Boolean(priceResult.stale),
      priceError: priceResult.error,
      priceStatus: priceResult.status ?? null,
      priceCooldownUntil: priceResult.cooldownUntil ?? null,
    };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (code, body) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (url.pathname === "/api/health") {
        return json(200, { ok: true, service: "solana-address-activity-reader", storesAddresses: false });
      }
      if (url.pathname === "/api/demo") {
        const items = demoTransactions().map((tx) =>
          describeTransaction(tx, DEMO_ADDRESS, { signature: tx.transaction.signatures[0] }, DEMO_PRICES, { isTestData: true })
        );
        return json(200, {
          address: DEMO_ADDRESS,
          isTestData: true,
          notice: "TEST DATA: fabricated offline sample. Signatures are fake.",
          items,
          coverage: null,
          prices: DEMO_PRICES,
          pricesFetchedAt: null,
          pricesStale: false,
          priceError: null,
          priceStatus: null,
          priceCooldownUntil: null,
        });
      }
      if (url.pathname === "/api/activity") {
        const address = (url.searchParams.get("address") || "").trim();
        if (!isValidSolanaAddress(address)) {
          return json(400, { error: "That does not look like a valid Solana address." });
        }
        // The address is used for this request only and is not stored.
        return json(200, await activityFor(address));
      }
      const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!/^[A-Za-z0-9._-]+$/.test(file)) return json(404, { error: "not found" });
      const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
      const data = await readFile(path.join(root, "public", file));
      res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
      return res.end(data);
    } catch (err) {
      return json(502, { error: `Upstream data unavailable: ${err.message || err}` });
    }
  });
  return server;
}

export function isMainModule(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  return pathToFileURL(path.resolve(argv1)).href === moduleUrl;
}

if (isMainModule()) {
  loadEnvFile(path.join(root, ".env"));
  const port = Number(process.env.PORT || 4174);
  createApp().listen(port, () => {
    console.log(`Solana Address Activity Reader: http://localhost:${port}`);
  });
}
