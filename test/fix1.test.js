import test from "node:test";
import assert from "node:assert/strict";
import { describeTransaction } from "../src/activity.js";
import { collectSignatures } from "../src/collect.js";
import { PriceService, parseRetryAfter } from "../src/prices.js";
import {
  makeTx, DEMO_ADDRESS, OTHER, DEMO_PRICES, DEMO_TOKEN_ACCOUNT, OTHER_TOKEN_ACCOUNT,
  systemTransfer, tokenTransferChecked, ataCreate, tokenCloseAccount,
} from "../fixtures/demo.js";

const A = DEMO_ADDRESS;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const tokenBal = (owner, mint, uiAmount, accountIndex = 1) => ({
  accountIndex, mint, owner, uiTokenAmount: { uiAmount, amount: String(Math.round(uiAmount * 1e6)), decimals: 6 },
});
const sig = (signature, slot) => ({ signature, slot, blockTime: 1796980000 - slot });

// ---------- 1. Signature collection merges token accounts ----------

function mockRpc({ tokenAccounts = {}, signatures = {}, failSources = new Set(), failMints = new Set() }) {
  return {
    async getTokenAccountsByOwner(owner, mint) {
      if (failMints.has(mint)) throw new Error("RPC HTTP 429");
      return tokenAccounts[mint] || [];
    },
    async getSignaturesForAddress(address) {
      if (failSources.has(address)) throw new Error("RPC HTTP 500");
      return signatures[address] || [];
    },
  };
}

test("collect: inbound token transfer only in token-account signatures is found", async () => {
  const rpc = mockRpc({
    tokenAccounts: { [USDC]: [DEMO_TOKEN_ACCOUNT], [USDT]: [] },
    signatures: {
      [A]: [sig("walletSig", 100)],
      [DEMO_TOKEN_ACCOUNT]: [sig("inboundUsdcSig", 101)],
    },
  });
  const { signatures, coverage } = await collectSignatures(rpc, A);
  assert.deepEqual(signatures.map((s) => s.signature), ["inboundUsdcSig", "walletSig"]);
  assert.equal(coverage.tokenAccountsChecked, 1);
  assert.equal(coverage.partialFailures.length, 0);
  assert.ok(coverage.notes.some((n) => n.includes("closed are not covered")));
});

test("collect: duplicate signature from wallet and token account is de-duplicated", async () => {
  const rpc = mockRpc({
    tokenAccounts: { [USDC]: [DEMO_TOKEN_ACCOUNT], [USDT]: [OTHER_TOKEN_ACCOUNT] },
    signatures: {
      [A]: [sig("sharedSig", 100), sig("walletOnly", 99)],
      [DEMO_TOKEN_ACCOUNT]: [sig("sharedSig", 100)],
      [OTHER_TOKEN_ACCOUNT]: [sig("sharedSig", 100), sig("usdtSig", 98)],
    },
  });
  const { signatures } = await collectSignatures(rpc, A);
  assert.deepEqual(signatures.map((s) => s.signature), ["sharedSig", "walletOnly", "usdtSig"]);
});

test("collect: only the other token present still merges", async () => {
  const rpc = mockRpc({
    tokenAccounts: { [USDC]: [], [USDT]: [DEMO_TOKEN_ACCOUNT] },
    signatures: { [A]: [], [DEMO_TOKEN_ACCOUNT]: [sig("usdtInbound", 50)] },
  });
  const { signatures, coverage } = await collectSignatures(rpc, A);
  assert.deepEqual(signatures.map((s) => s.signature), ["usdtInbound"]);
  assert.equal(coverage.tokenAccountsChecked, 1);
});

test("collect: partial failure is reported, other sources still returned", async () => {
  const rpc = mockRpc({
    tokenAccounts: { [USDC]: [DEMO_TOKEN_ACCOUNT], [USDT]: [] },
    signatures: { [A]: [sig("walletSig", 100)] },
    failSources: new Set([DEMO_TOKEN_ACCOUNT]),
  });
  const { signatures, coverage } = await collectSignatures(rpc, A);
  assert.deepEqual(signatures.map((s) => s.signature), ["walletSig"]);
  assert.equal(coverage.partialFailures.length, 1);
  assert.match(coverage.partialFailures[0].source, /USDC token account/);
  assert.ok(coverage.notes.some((n) => n.includes("may be missing activity")));
});

test("collect: token-account lookup failure for one mint is reported", async () => {
  const rpc = mockRpc({
    tokenAccounts: { [USDT]: [DEMO_TOKEN_ACCOUNT] },
    signatures: { [A]: [sig("walletSig", 100)], [DEMO_TOKEN_ACCOUNT]: [sig("usdtSig", 101)] },
    failMints: new Set([USDC]),
  });
  const { signatures, coverage } = await collectSignatures(rpc, A);
  assert.deepEqual(signatures.map((s) => s.signature), ["usdtSig", "walletSig"]);
  assert.ok(coverage.partialFailures.some((f) => f.source === "USDC token accounts"));
});

test("collect: merged list is capped at ~10, newest first", async () => {
  const many = Array.from({ length: 10 }, (_, i) => sig(`wallet${i}`, 100 - i));
  const rpc = mockRpc({
    tokenAccounts: { [USDC]: [DEMO_TOKEN_ACCOUNT], [USDT]: [] },
    signatures: { [A]: many, [DEMO_TOKEN_ACCOUNT]: [sig("newest", 200)] },
  });
  const { signatures } = await collectSignatures(rpc, A);
  assert.equal(signatures.length, 10);
  assert.equal(signatures[0].signature, "newest");
});

// ---------- 2. Rent is not a payment ----------

test("rent: ATA creation is rent set aside, not Sent (0.00203928 + 0.000005 fee)", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT, OTHER], fee: 5000,
    preBalances: [1_000_000_000, 0, 1_000_000_000],
    postBalances: [1_000_000_000 - 2_039_280 - 5_000, 2_039_280, 1_000_000_000],
    postTokenBalances: [tokenBal(A, USDC, 0, 1)],
    instructions: [ataCreate({ source: A, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: USDC })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "account-created");
  assert.match(item.headline, /Opened a token account/);
  assert.match(item.headline, /0\.00203928 SOL set aside as refundable rent, not sent to anyone/);
  assert.ok(!/Sent/.test(item.headline));
  assert.equal(item.rentPaidSol, 0.00203928);
  assert.match(item.details.at(-1), /Network fee 0\.000005 SOL.*paid by this address/);
});

test("rent: inner system createAccount under ATA create is not double-counted", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT, OTHER], fee: 5000,
    preBalances: [1_000_000_000, 0, 1_000_000_000],
    postBalances: [1_000_000_000 - 2_039_280 - 5_000, 2_039_280, 1_000_000_000],
    postTokenBalances: [tokenBal(A, USDC, 0, 1)],
    instructions: [ataCreate({ source: A, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: USDC })],
    innerInstructions: [{
      index: 0,
      instructions: [{
        program: "system",
        programId: "11111111111111111111111111111111",
        parsed: { type: "createAccount", info: { source: A, newAccount: DEMO_TOKEN_ACCOUNT, lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } },
      }],
    }],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentPaidSol, 0.00203928);
  assert.equal(item.kind, "account-created");
});

test("rent: close account returns rent to this address, not Received payment", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT, OTHER], fee: 5000,
    preBalances: [1_000_000_000, 2_039_280, 1_000_000_000],
    postBalances: [1_000_000_000 + 2_039_280 - 5_000, 0, 1_000_000_000],
    preTokenBalances: [tokenBal(A, USDC, 0, 1)],
    instructions: [tokenCloseAccount({ account: DEMO_TOKEN_ACCOUNT, destination: A, owner: A })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "account-closed");
  assert.match(item.headline, /Closed a token account — 0\.00203928 SOL of rent returned/);
  assert.ok(!/Received/.test(item.headline));
  assert.equal(item.rentReturnedSol, 0.00203928);
});

test("rent: someone else pays rent and fee to open an account for this address", () => {
  const tx = makeTx({
    feePayer: OTHER, accounts: [OTHER, DEMO_TOKEN_ACCOUNT, A], fee: 5000,
    preBalances: [1_000_000_000, 0, 500_000_000],
    postBalances: [1_000_000_000 - 2_039_280 - 5_000, 2_039_280, 500_000_000],
    postTokenBalances: [tokenBal(A, USDC, 0, 1)],
    instructions: [ataCreate({ source: OTHER, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: USDC })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "account-created");
  assert.match(item.headline, /rent paid by someone else/);
  assert.equal(item.rentPaidSol, 0);
  assert.equal(item.feePaidByAddress, false);
});

test("rent mixed with a token transfer: net-change wording, rent named separately", () => {
  const tx = makeTx({
    feePayer: A,
    accounts: [A, DEMO_TOKEN_ACCOUNT, OTHER, OTHER_TOKEN_ACCOUNT],
    fee: 5000,
    preBalances: [1_000_000_000, 0, 1_000_000_000, 2_039_280],
    postBalances: [1_000_000_000 - 2_039_280 - 5_000, 2_039_280, 1_000_000_000, 2_039_280],
    preTokenBalances: [tokenBal(OTHER, USDC, 25, 3)],
    postTokenBalances: [tokenBal(A, USDC, 25, 1), tokenBal(OTHER, USDC, 0, 3)],
    instructions: [
      ataCreate({ source: A, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: USDC }),
      tokenTransferChecked({ source: OTHER_TOKEN_ACCOUNT, destination: DEMO_TOKEN_ACCOUNT, authority: OTHER, mint: USDC, uiAmount: 25 }),
    ],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "complex");
  assert.ok(item.details.some((d) => d.includes("refundable rent")));
  assert.ok(item.details.some((d) => d.includes("+25 USDC")));
  assert.ok(!/^Sent/.test(item.headline));
});

test("no explicit transfer instruction: net-change wording, not Sent/Received", () => {
  const tx = makeTx({
    feePayer: OTHER, accounts: [OTHER, A],
    preBalances: [10e9, 1e9], postBalances: [7_499_995_000, 3.5e9],
    instructions: [],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "net-change");
  assert.match(item.headline, /Net change: \+2\.5 SOL/);
  assert.ok(!/Received/.test(item.headline));
});

test("explicit transfer amount mismatch: net-change wording", () => {
  const tx = makeTx({
    feePayer: OTHER, accounts: [OTHER, A],
    preBalances: [10e9, 1e9], postBalances: [7_499_995_000, 3.5e9],
    instructions: [systemTransfer(OTHER, A, 1_000_000_000)],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "net-change");
});

// ---------- 3. CoinGecko rate limiting ----------

const okPrices = (sol = 57.28) => ({
  ok: true,
  headers: { get: () => null },
  json: async () => ({
    solana: { usd: sol, last_updated_at: 111 },
    "usd-coin": { usd: 1, last_updated_at: 111 },
    tether: { usd: 1, last_updated_at: 111 },
  }),
});
const httpError = (status, retryAfter = null) => ({
  ok: false,
  status,
  headers: { get: (name) => (name.toLowerCase() === "retry-after" ? retryAfter : null) },
  json: async () => ({}),
});

test("prices: concurrent callers share one in-flight request", async () => {
  let calls = 0;
  const svc = new PriceService({
    fetchImpl: async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return okPrices();
    },
  });
  const [a, b, c] = await Promise.all([svc.getPrices(), svc.getPrices(), svc.getPrices()]);
  assert.equal(calls, 1);
  assert.equal(a.prices.solana.usd, 57.28);
  assert.equal(b.prices.solana.usd, 57.28);
  assert.equal(c.stale, false);
});

test("prices: cold-start 429 cools down, no repeat request, prices missing", async () => {
  let calls = 0;
  let now = 1_000_000;
  const svc = new PriceService({
    now: () => now,
    fetchImpl: async () => { calls++; return httpError(429, "30"); },
  });
  const first = await svc.getPrices();
  assert.deepEqual(first.prices, {});
  assert.equal(first.status, 429);
  assert.equal(first.stale, false);
  assert.equal(first.cooldownUntil, now + 30_000);
  now += 10_000; // inside cooldown
  const second = await svc.getPrices();
  assert.equal(calls, 1);
  assert.equal(second.status, 429);
  assert.deepEqual(second.prices, {});
});

test("prices: Retry-After HTTP-date is honoured; missing value falls back safely", async () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  assert.equal(parseRetryAfter("45", now), 45_000);
  assert.equal(parseRetryAfter("Fri, 11 Dec 2026 12:02:00 GMT", now), 120_000);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(parseRetryAfter("garbage", now), null);

  let calls = 0;
  const svc = new PriceService({ now: () => now, fetchImpl: async () => { calls++; return httpError(429); } });
  const result = await svc.getPrices();
  assert.equal(result.cooldownUntil, now + 60_000); // safe default
  await svc.getPrices();
  assert.equal(calls, 1);
});

test("prices: hot cache 429 serves stale prices flagged with original time", async () => {
  let now = 1_000_000;
  let fail = false;
  const svc = new PriceService({
    now: () => now,
    ttlMs: 60_000,
    fetchImpl: async () => (fail ? httpError(429, "120") : okPrices()),
  });
  const fresh = await svc.getPrices();
  assert.equal(fresh.stale, false);
  now += 61_000; // cache expired
  fail = true;
  const stale = await svc.getPrices();
  assert.equal(stale.stale, true);
  assert.equal(stale.status, 429);
  assert.equal(stale.prices.solana.usd, 57.28);
  assert.equal(stale.fetchedAt, fresh.fetchedAt);
});

test("prices: after cooldown expires the next call retries and recovers", async () => {
  let now = 1_000_000;
  let calls = 0;
  const svc = new PriceService({
    now: () => now,
    fetchImpl: async () => { calls++; return calls === 1 ? httpError(429, "10") : okPrices(58); },
  });
  await svc.getPrices();
  now += 5_000;
  await svc.getPrices();
  assert.equal(calls, 1); // still cooling down
  now += 6_000; // cooldown over
  const recovered = await svc.getPrices();
  assert.equal(calls, 2);
  assert.equal(recovered.prices.solana.usd, 58);
  assert.equal(recovered.stale, false);
  assert.equal(recovered.error, null);
});

test("prices: 403 and timeout are reported truthfully with cooldown", async () => {
  let now = 1_000_000;
  let calls = 0;
  const svc403 = new PriceService({
    now: () => now,
    fetchImpl: async () => { calls++; return httpError(403); },
  });
  const r403 = await svc403.getPrices();
  assert.equal(r403.status, 403);
  assert.deepEqual(r403.prices, {});
  await svc403.getPrices();
  assert.equal(calls, 1);

  const svcTimeout = new PriceService({
    now: () => now,
    fetchImpl: async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); },
  });
  const rTimeout = await svcTimeout.getPrices();
  assert.match(rTimeout.error, /timed out/);
  assert.deepEqual(rTimeout.prices, {});
  assert.ok(rTimeout.cooldownUntil > now);
});

test("windows-style startup: entry check survives spaces and # in path", async () => {
  const { isMainModule } = await import("../server.js");
  const { pathToFileURL } = await import("node:url");
  const p = "/tmp/my projects/reader #1/server.js";
  assert.equal(isMainModule(p, pathToFileURL(p).href), true);
  assert.equal(isMainModule("/tmp/other/server.js", pathToFileURL(p).href), false);
  assert.equal(isMainModule("", pathToFileURL(p).href), false);
});
