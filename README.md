# Solana Address Activity Reader

Paste a public Solana address and see up to ten recent activities in plain English. The reader shows original SOL and token amounts, explains who paid the network fee, and distinguishes refundable rent from ordinary transfers when the transaction supports that conclusion. Each mainnet item links to Solscan. The lookup requires no wallet connection or signature.

[Live app](https://solana-address-activity-reader-demo.holdoutradar.workers.dev/) · [USDC live example](https://solana-address-activity-reader-demo.holdoutradar.workers.dev/?example=usdc) · [USDT live example](https://solana-address-activity-reader-demo.holdoutradar.workers.dev/?example=usdt) · [TEST DATA example](https://solana-address-activity-reader-demo.holdoutradar.workers.dev/?demo=1)

Built for Superteam Earn's December 2026 **Long Tail: Consumer Apps with Coingecko Data** track as a standalone project separate from the Analytics entry. [Track requirements](https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data/)

## Screenshots

The mainnet timeline screenshots show the hosted app during verification on December 11, 2026. The prefilled examples run live lookups, so later transactions can change the timeline.

![Hosted homepage with address lookup](screenshots/01-home.jpg)

![Hosted mainnet lookup showing the 4.9 USDC credit](screenshots/02-usdc-mainnet.jpg)

![Hosted mainnet lookup showing the 4,504.620278 USDT credit](screenshots/03-usdt-mainnet.jpg)

![Hosted demo with the TEST DATA banner and example fees](screenshots/04-test-data.jpg)

## Run locally

Use Node.js 20 or later. From this directory, launch the app and then open [localhost:4174](http://localhost:4174). The optional `.env` file is documented in [`.env.example`](.env.example). Existing environment values take precedence over the file.

```sh
npm ci
npm start
```

Use `cp .env.example .env` on Unix or `Copy-Item .env.example .env` in PowerShell if you want local configuration.

| Setting | Purpose |
| --- | --- |
| `PORT` | Local server port. Defaults to `4174`. |
| `SOLANA_RPC_URL` | Read-only mainnet RPC with owner indexing for full token-account discovery. The local default is `https://api.mainnet-beta.solana.com`. |
| `COINGECKO_DEMO_API_KEY` | Optional server-side CoinGecko Demo API key for this project. Leave empty for the keyless route. Do not commit real credentials. |

Run the 45 automated tests with `npm test`. Use [the local fixture route](http://localhost:4174/?demo=1) when you want a repeatable test. It clearly marks fabricated transactions and sample quotes as TEST DATA and omits explorer links.

## How Coingecko API is used

The app keeps native units and calculates approximate USD reference values for SOL, USDC and USDT using one batched price request. The public Worker uses GeckoTerminal by CoinGecko and retrieves Solana DEX prices by the wrapped-SOL, USDC and USDT mint addresses at `GET /api/v2/simple/networks/solana/token_price/{addresses}`. It displays the quote retrieval time. The local Node.js app uses CoinGecko `GET /api/v3/simple/price` with IDs `solana,usd-coin,tether`, asks for update timestamps and displays the provider's timestamp where available. [GeckoTerminal API documentation](https://api.geckoterminal.com/docs/index.html)

The price service combines concurrent requests, caches a successful response for 60 seconds, and honors a valid `Retry-After` on HTTP 429, including waits longer than an hour. The app indicates when prices are stale or unavailable and keeps original amounts visible. The figures use reference prices available at lookup time. Historical valuations, profit/loss and tax calculations are outside the app's scope. [Data by CoinGecko API](https://www.coingecko.com/en/api)

## How Solana is used

The app reads public Solana mainnet data with `getSignaturesForAddress` and `getTransaction` using parsed transaction data. The local Node.js mode also discovers current USDC and USDT token accounts per verified mint with `getTokenAccountsByOwner`, including nonstandard accounts. It caps requests at eight accounts per mint and reports relevant limitations or failures. An owner-only history can miss stablecoin credits when a transfer mentions the token account alone.

The hosted demo uses the anonymous PublicNode RPC with derived standard associated token addresses. It checks the wallet and its standard USDC and USDT associated token addresses, and flags that scope in the UI. Transfers through nonstandard accounts may be missing from this view. The full-index lookup needs an RPC that supports the owner index. Historical accounts that have been closed can make either recent-history view incomplete.

The reader merges transaction histories, removes duplicate signatures, and orders the results by slot and time. It resolves verified token ownership and mint using pre/post balances, and attributes network fees to the actual payer. It uses simple receipt or payment language when the parsed transaction supports it, and net changes for mixed activity. For mixed wrapped-SOL account closures, the reader separates principal and refundable reserves when the evidence supports the split. An existing idempotent ATA creation requires evidence of new funding before the reader reports any new rent. Only SOL, USDC and USDT get USD estimates.

| Asset | Solana mint for token matching or quotes |
| --- | --- |
| Wrapped SOL for SOL quotes | `So11111111111111111111111111111111111111112` |
| USDC | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| USDT | `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` |

The app does not keep a history of the addresses you look up. The app sends the public address to the RPC provider to perform the query. No wallet connection, seed phrase or transaction signature is required.

## Hosted deployment

With Node.js and an authenticated Cloudflare account, run `npm ci` and `npx wrangler deploy` from this directory. Change the Worker name in `wrangler.toml` when deploying a separate instance. Wrangler serves the files in `public/`, and `worker.js` uses the same transaction parser as the local server. The default hosted setup uses the standard associated-address coverage above and keyless GeckoTerminal pricing. A Worker configured with `SOLANA_RPC_URL` can use full token-account discovery when that endpoint supports it. If configuring `COINGECKO_DEMO_API_KEY` in the Worker, keep it in Cloudflare secrets.

## Verification and AI assistance

Codex independently ran all 45 automated tests and checked six mainnet samples, including stablecoin receipts, verified rent changes, an existing ATA with no new rent and a mixed wrapped-SOL transaction. The hosted mainnet lookups showed [4.9 USDC](https://solscan.io/tx/61nvBXMNkPLihNW7ciRiBLLdNhGf8pERbEGQoDWvW6AZPFSSiNSnyTm73Wt2ai8XURqPJpQ1wsZ1fLcrBzRrngdA) and [4,504.620278 USDT](https://solscan.io/tx/3u3JRsNjCNmAPbmaSKmYqZzc5PceziG6xSiXDWzJzwBD7HWXNGeHr9Bx8CQoEB72KN565ARe4oZB5qA7mY8v3snN) during verification on December 11, 2026, plus reference prices for all three supported assets. Muse and Codex provided AI coding and preparation assistance under human direction. Codex performed the independent checks and produced the walkthrough using online screenshots and synthetic English narration.
