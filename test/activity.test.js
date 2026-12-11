import test from "node:test";
import assert from "node:assert/strict";
import { describeTransaction } from "../src/activity.js";
import { isValidSolanaAddress } from "../src/address.js";
import { PriceService } from "../src/prices.js";
import { parseEnv } from "../src/env.js";
import { makeTx, DEMO_ADDRESS, OTHER, DEMO_PRICES, DEMO_TOKEN_ACCOUNT, OTHER_TOKEN_ACCOUNT, systemTransfer, tokenTransferChecked } from "../fixtures/demo.js";

const A = DEMO_ADDRESS;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const tokenBal = (owner, mint, uiAmount, accountIndex = 1) => ({ accountIndex, mint, owner, uiTokenAmount: { uiAmount, decimals: 6 } });

test("inbound SOL: received sentence, sender paid fee", () => {
  const tx = makeTx({ feePayer: OTHER, accounts: [OTHER, A], preBalances: [10e9, 1e9], postBalances: [7_499_995_000, 3.5e9], instructions: [systemTransfer(OTHER, A, 2_500_000_000)] });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "sol-in");
  assert.match(item.headline, /Received 2\.5 SOL/);
  assert.match(item.headline, /\$143\.20/);
  assert.equal(item.feePaidByAddress, false);
  assert.match(item.details[0], /not by this address/);
});

test("outbound SOL: fee separated from sent amount", () => {
  const tx = makeTx({ feePayer: A, accounts: [A, OTHER], fee: 5000, preBalances: [3.5e9, 1e9], postBalances: [2_499_995_000, 2e9], instructions: [systemTransfer(A, OTHER, 1_000_000_000)] });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "sol-out");
  assert.match(item.headline, /Sent 1 SOL/);
  assert.equal(item.feePaidByAddress, true);
  assert.match(item.details[0], /paid by this address/);
});

test("fee paid by someone else is attributed to them", () => {
  const tx = makeTx({
    feePayer: OTHER, accounts: [OTHER, OTHER_TOKEN_ACCOUNT, DEMO_TOKEN_ACCOUNT, A], fee: 5000,
    preBalances: [1e9, 2_039_280, 2_039_280, 2e9], postBalances: [999_995_000, 2_039_280, 2_039_280, 2e9],
    preTokenBalances: [tokenBal(OTHER, USDC, 15, 1), tokenBal(A, USDC, 10, 2)],
    postTokenBalances: [tokenBal(OTHER, USDC, 0, 1), tokenBal(A, USDC, 25, 2)],
    instructions: [tokenTransferChecked({ source: OTHER_TOKEN_ACCOUNT, destination: DEMO_TOKEN_ACCOUNT, authority: OTHER, mint: USDC, uiAmount: 15 })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "token-in");
  assert.match(item.headline, /Received 15 USDC/);
  assert.match(item.details[0], /paid by 9WzD…AWWM — not by this address/);
});

test("failed transaction: no transfer, fee still shown", () => {
  const tx = makeTx({ feePayer: A, accounts: [A, OTHER], err: { InstructionError: [0, "Custom"] }, preBalances: [2e9, 1e9], postBalances: [1_999_995_000, 1e9] });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.status, "failed");
  assert.match(item.headline, /failed on-chain/);
  assert.match(item.details[0], /Network fee/);
});

test("token net change out (USDC sent, fee in SOL)", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT, OTHER, OTHER_TOKEN_ACCOUNT],
    preBalances: [2e9, 2_039_280, 1e9, 2_039_280], postBalances: [1_999_995_000, 2_039_280, 1e9, 2_039_280],
    preTokenBalances: [tokenBal(A, USDC, 120, 1), tokenBal(OTHER, USDC, 0, 3)],
    postTokenBalances: [tokenBal(A, USDC, 80, 1), tokenBal(OTHER, USDC, 40, 3)],
    instructions: [tokenTransferChecked({ source: DEMO_TOKEN_ACCOUNT, destination: OTHER_TOKEN_ACCOUNT, authority: A, mint: USDC, uiAmount: 40 })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "token-out");
  assert.match(item.headline, /Sent 40 USDC/);
});

test("complex swap-like tx shows net changes, not a simple transfer", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, OTHER], fee: 10000,
    preBalances: [3.5e9, 1e9], postBalances: [3_399_990_000, 1.1e9],
    preTokenBalances: [tokenBal(A, USDC, 0)], postTokenBalances: [tokenBal(A, USDC, 5.72)],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "complex");
  assert.match(item.headline, /net change/);
  assert.ok(item.details.some((d) => d.includes("−0.1 SOL")));
  assert.ok(item.details.some((d) => d.includes("+5.72 USDC")));
});

test("unverified token mint is not given a symbol or USD value", () => {
  const fakeMint = "FakeMint1111111111111111111111111111111111";
  const tx = makeTx({
    feePayer: OTHER, accounts: [OTHER, A],
    preBalances: [1e9, 2e9], postBalances: [999_995_000, 2e9],
    preTokenBalances: [tokenBal(A, fakeMint, 0)], postTokenBalances: [tokenBal(A, fakeMint, 1000)],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "complex");
  assert.ok(item.details.some((d) => d.includes("unverified token")));
  assert.ok(!item.details.join(" ").includes("USDC"));
});

test("missing price: original amount kept, USD marked unavailable", () => {
  const tx = makeTx({ feePayer: OTHER, accounts: [OTHER, A], preBalances: [10e9, 1e9], postBalances: [7_499_995_000, 3.5e9], instructions: [systemTransfer(OTHER, A, 2_500_000_000)] });
  const item = describeTransaction(tx, A, {}, {});
  assert.match(item.headline, /Received 2\.5 SOL \(current USD price unavailable\)/);
});

test("fee-only transaction", () => {
  const tx = makeTx({ feePayer: A, accounts: [A, OTHER], preBalances: [2e9, 1e9], postBalances: [1_999_995_000, 1e9] });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "fee-only");
});

test("address validation", () => {
  assert.equal(isValidSolanaAddress(A), true);
  assert.equal(isValidSolanaAddress(USDC), true);
  assert.equal(isValidSolanaAddress("not an address!"), false);
  assert.equal(isValidSolanaAddress("1111"), false);
  assert.equal(isValidSolanaAddress("0OIl".repeat(10)), false);
});

test("price service: one batched request, then cache", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.match(url, /ids=solana,usd-coin,tether/);
    return { ok: true, json: async () => ({ solana: { usd: 57.28, last_updated_at: 1 }, "usd-coin": { usd: 1, last_updated_at: 1 }, tether: { usd: 1, last_updated_at: 1 } }) };
  };
  const svc = new PriceService({ fetchImpl });
  const first = await svc.getPrices();
  const second = await svc.getPrices();
  assert.equal(calls, 1);
  assert.equal(first.prices.solana.usd, 57.28);
  assert.equal(second.fromCache, true);
});

test("price service: rate limit returns missing prices, no invented value", async () => {
  const svc = new PriceService({ fetchImpl: async () => ({ ok: false, status: 429 }) });
  const result = await svc.getPrices();
  assert.deepEqual(result.prices, {});
  assert.match(result.error, /429/);
});

test("price service: demo key goes in header, not URL", async () => {
  let seenUrl, seenHeaders;
  const svc = new PriceService({
    demoKey: "TEST-KEY-NOT-REAL",
    fetchImpl: async (url, opts) => { seenUrl = url; seenHeaders = opts.headers; return { ok: true, json: async () => ({ solana: { usd: 1 } }) }; },
  });
  await svc.getPrices();
  assert.equal(seenHeaders["x-cg-demo-api-key"], "TEST-KEY-NOT-REAL");
  assert.ok(!seenUrl.includes("TEST-KEY"));
});

test("env parser: comments, quotes, export prefix", () => {
  const parsed = parseEnv('# hi\nPORT=4174\nexport A="x y"\nB=1 # note\n');
  assert.deepEqual(parsed, { PORT: "4174", A: "x y", B: "1" });
});
