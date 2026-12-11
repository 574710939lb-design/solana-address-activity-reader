import test from "node:test";
import assert from "node:assert/strict";
import { describeTransaction } from "../src/activity.js";
import { PriceService, parseRetryAfter } from "../src/prices.js";
import {
  makeTx, DEMO_ADDRESS, OTHER, DEMO_PRICES, DEMO_TOKEN_ACCOUNT,
  systemTransfer, ataCreate, tokenCloseAccount, SYSTEM_PROGRAM, TOKEN_PROGRAM,
} from "../fixtures/demo.js";

const A = DEMO_ADDRESS;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NATIVE = "So11111111111111111111111111111111111111112";
const RENT = 2_039_280;

const tokenBal = (owner, mint, uiAmount, accountIndex = 1, decimals = 6) => ({
  accountIndex,
  mint,
  owner,
  uiTokenAmount: {
    uiAmount,
    amount: String(Math.round(uiAmount * 10 ** decimals)),
    decimals,
  },
});
const innerCreateAccount = (source, newAccount, lamports) => ({
  index: 0,
  instructions: [{
    program: "system",
    programId: SYSTEM_PROGRAM,
    parsed: { type: "createAccount", info: { source, newAccount, lamports, space: 165 } },
  }],
});
const systemCreateAccount = (source, newAccount, lamports, space) => ({
  program: "system",
  programId: SYSTEM_PROGRAM,
  parsed: {
    type: "createAccount",
    info: { source, newAccount, lamports, ...(space === undefined ? {} : { space }) },
  },
});

// ---------- Branch 1: createIdempotent on an existing ATA is not new rent ----------

test("createIdempotent: existing ATA, balance unchanged, only network fee", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [1_000_000_000, RENT],
    postBalances: [1_000_000_000 - 5_000, RENT],
    preTokenBalances: [tokenBal(A, USDC, 5, 1)],
    postTokenBalances: [tokenBal(A, USDC, 5, 1)],
    instructions: [ataCreate({
      source: A, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: USDC, type: "createIdempotent",
    })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentPaidSol, 0);
  assert.equal(item.kind, "fee-only");
  assert.ok(!/rent/i.test(item.headline));
  assert.match(item.details.at(-1), /Network fee 0\.000005 SOL/);
});

test("createIdempotent: brand-new ATA with inner funding is real rent", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [1_000_000_000, 0],
    postBalances: [1_000_000_000 - RENT - 5_000, RENT],
    postTokenBalances: [tokenBal(A, USDC, 0, 1)],
    instructions: [ataCreate({
      source: A, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: USDC, type: "createIdempotent",
    })],
    innerInstructions: [innerCreateAccount(A, DEMO_TOKEN_ACCOUNT, RENT)],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentPaidSol, 0.00203928);
  assert.equal(item.kind, "account-created");
});

test("existing wSOL ATA receiving principal: post balance is not rent", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [2_000_000_000, RENT],
    postBalances: [2_000_000_000 - 1_000_000_000 - 5_000, RENT + 1_000_000_000],
    preTokenBalances: [tokenBal(A, NATIVE, 0, 1, 9)],
    postTokenBalances: [tokenBal(A, NATIVE, 1, 1, 9)],
    instructions: [
      ataCreate({ source: A, account: DEMO_TOKEN_ACCOUNT, wallet: A, mint: NATIVE, type: "createIdempotent" }),
      systemTransfer(A, DEMO_TOKEN_ACCOUNT, 1_000_000_000),
      { program: "spl-token", programId: TOKEN_PROGRAM, parsed: { type: "syncNative", info: { account: DEMO_TOKEN_ACCOUNT } } },
    ],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentPaidSol, 0);
  assert.ok(!/rent/i.test(item.headline));
  assert.ok(item.details.some((d) => d.includes("+1 wSOL")));
  assert.ok(!item.details.some((d) => /refundable rent/.test(d)));
});

test("system createAccount without space: funding wording, not all rent", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, OTHER], fee: 5000,
    preBalances: [1_000_000_000, 0],
    postBalances: [1_000_000_000 - 5_000_000 - 5_000, 5_000_000],
    instructions: [systemCreateAccount(A, OTHER, 5_000_000)],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentPaidSol, 0);
  assert.equal(item.kind, "net-change");
  assert.match(item.headline, /Net change: −0\.005 SOL/);
  assert.ok(item.details.some((d) => d.includes("account funding / net change, not as rent")));
});

test("system createAccount with space: only rent-exempt portion is rent", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, OTHER], fee: 5000,
    preBalances: [2_000_000_000, 0],
    postBalances: [2_000_000_000 - RENT - 1_000_000_000 - 5_000, RENT + 1_000_000_000],
    instructions: [systemCreateAccount(A, OTHER, RENT + 1_000_000_000, 165)],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentPaidSol, 0.00203928);
  assert.ok(item.details.some((d) => d.includes("beyond the rent-exempt amount")));
  assert.ok(item.details.some((d) => d.includes("−1.00203928 SOL")));
});

// ---------- Branch 2: closing a non-empty wSOL account ----------

test("close non-empty wSOL: principal, rent reserve and fee separated", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [1_000_000_000, RENT + 1_000_000_000],
    postBalances: [1_000_000_000 + RENT + 1_000_000_000 - 5_000, 0],
    preTokenBalances: [tokenBal(A, NATIVE, 1, 1, 9)],
    instructions: [tokenCloseAccount({ account: DEMO_TOKEN_ACCOUNT, destination: A, owner: A })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "account-closed");
  assert.equal(item.principalReturnedSol, 1);
  assert.equal(item.rentReturnedSol, 0.00203928);
  assert.match(item.headline, /1 SOL of wrapped principal and 0\.00203928 SOL of rent reserve/);
  assert.ok(!/1\.00203928 SOL of rent/.test(item.headline + item.details.join(" ")));
  assert.match(item.details.at(-1), /Network fee 0\.000005 SOL.*paid by this address/);
});

test("close empty wSOL account: pure rent reserve returned", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [1_000_000_000, RENT],
    postBalances: [1_000_000_000 + RENT - 5_000, 0],
    preTokenBalances: [tokenBal(A, NATIVE, 0, 1, 9)],
    instructions: [tokenCloseAccount({ account: DEMO_TOKEN_ACCOUNT, destination: A, owner: A })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.kind, "account-closed");
  assert.equal(item.principalReturnedSol, 0);
  assert.equal(item.rentReturnedSol, 0.00203928);
});

test("close without preTokenBalances: net change only, no rent claim", () => {
  const tx = makeTx({
    feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [1_000_000_000, RENT + 1_000_000_000],
    postBalances: [1_000_000_000 + RENT + 1_000_000_000 - 5_000, 0],
    instructions: [tokenCloseAccount({ account: DEMO_TOKEN_ACCOUNT, destination: A, owner: A })],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentReturnedSol, 0);
  assert.equal(item.principalReturnedSol, 0);
  assert.equal(item.kind, "net-change");
  assert.match(item.headline, /Net change: \+1\.00203928 SOL/);
  assert.ok(item.details.some((d) => d.includes("could not be separated")));
  assert.ok(!/rent was returned/.test(item.headline + item.details.join(" ")));
});

test("close wSOL plus another movement: cannot separate, net change only", () => {
  const tx = makeTx({
    feePayer: OTHER, accounts: [OTHER, A, DEMO_TOKEN_ACCOUNT], fee: 5000,
    preBalances: [5_000_000_000, 1_000_000_000, RENT + 1_000_000_000],
    postBalances: [
      5_000_000_000 - 500_000_000 - 5_000,
      1_000_000_000 + RENT + 1_000_000_000 + 500_000_000,
      0,
    ],
    preTokenBalances: [tokenBal(A, NATIVE, 1, 2, 9)],
    instructions: [
      tokenCloseAccount({ account: DEMO_TOKEN_ACCOUNT, destination: A, owner: A }),
      systemTransfer(OTHER, A, 500_000_000),
    ],
  });
  const item = describeTransaction(tx, A, {}, DEMO_PRICES);
  assert.equal(item.rentReturnedSol, 0);
  assert.equal(item.principalReturnedSol, 0);
  assert.equal(item.kind, "complex");
  assert.ok(item.details.some((d) => d.includes("+1.50203928 SOL")));
  assert.ok(item.details.some((d) => d.includes("could not be separated")));
  assert.ok(!/of rent was returned|rent reserve returned/.test(item.headline + item.details.join(" ")));
});

// ---------- Branch 3: Retry-After beyond one hour is honoured ----------

const okPrices = () => ({
  ok: true,
  headers: { get: () => null },
  json: async () => ({
    solana: { usd: 57.28, last_updated_at: 111 },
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

test("prices: Retry-After 7200 seconds is not truncated to one hour", async () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  assert.equal(parseRetryAfter("7200", now), 7_200_000);
  assert.equal(parseRetryAfter("Fri, 11 Dec 2026 14:00:00 GMT", now), 7_200_000);

  let clock = now;
  let calls = 0;
  const svc = new PriceService({
    now: () => clock,
    fetchImpl: async () => { calls++; return calls === 1 ? httpError(429, "7200") : okPrices(); },
  });
  const first = await svc.getPrices();
  assert.equal(first.cooldownUntil, now + 7_200_000);
  clock += 3_600_000; // one hour in: still cooling down, no early retry
  await svc.getPrices();
  assert.equal(calls, 1);
  clock += 3_600_001; // past the full Retry-After
  const recovered = await svc.getPrices();
  assert.equal(calls, 2);
  assert.equal(recovered.prices.solana.usd, 57.28);
  assert.equal(recovered.stale, false);
});

test("prices: Retry-After HTTP-date two hours out sets a two-hour cooldown", async () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  let clock = now;
  let calls = 0;
  const svc = new PriceService({
    now: () => clock,
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? httpError(429, "Fri, 11 Dec 2026 14:00:00 GMT") : okPrices();
    },
  });
  const first = await svc.getPrices();
  assert.equal(first.cooldownUntil, now + 7_200_000);
  clock += 7_199_000;
  await svc.getPrices();
  assert.equal(calls, 1);
  clock += 2_000;
  await svc.getPrices();
  assert.equal(calls, 2);
});
