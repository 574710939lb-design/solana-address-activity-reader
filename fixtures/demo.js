// Offline demo sample. Every transaction below is fabricated TEST DATA built
// to exercise the same parser as live RPC responses. Signatures are fake and
// the explorer links will not resolve to real transactions.
export const DEMO_ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
export const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
export const DEMO_TOKEN_ACCOUNT = "3n8xQmZkP5vR2tYwL9sD4fG6hJ7kM8nP9qR2sT4vW6xY";
export const OTHER_TOKEN_ACCOUNT = "5tYwL9sD4fG6hJ7kM8nP9qR2sT4vW6xY3n8xQmZkP5vR";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export function systemTransfer(source, destination, lamports) {
  return {
    program: "system",
    programId: SYSTEM_PROGRAM,
    parsed: { type: "transfer", info: { source, destination, lamports } },
  };
}

export function tokenTransferChecked({ source, destination, authority, mint, uiAmount, decimals = 6 }) {
  return {
    program: "spl-token",
    programId: TOKEN_PROGRAM,
    parsed: {
      type: "transferChecked",
      info: {
        source,
        destination,
        authority,
        mint,
        tokenAmount: { uiAmount, amount: String(Math.round(uiAmount * 10 ** decimals)), decimals },
      },
    },
  };
}

export function ataCreate({ source, account, wallet, mint, type = "create" }) {
  return {
    program: "spl-associated-token-account",
    programId: ATA_PROGRAM,
    parsed: { type, info: { source, account, wallet, mint } },
  };
}

export function tokenCloseAccount({ account, destination, owner }) {
  return {
    program: "spl-token",
    programId: TOKEN_PROGRAM,
    parsed: { type: "closeAccount", info: { account, destination, owner } },
  };
}

let counter = 0;
export function makeTx({
  feePayer,
  accounts,
  preBalances,
  postBalances,
  fee = 5000,
  err = null,
  preTokenBalances = [],
  postTokenBalances = [],
  instructions = [],
  innerInstructions = [],
  blockTime = 1796980000,
  signature = null,
}) {
  counter += 1;
  return {
    blockTime,
    meta: { err, fee, preBalances, postBalances, preTokenBalances, postTokenBalances, innerInstructions },
    transaction: {
      signatures: [signature || `TESTSIGNATURE${counter}1111111111111111111111111111111111111111111`],
      message: {
        accountKeys: accounts.map((pubkey) => ({ pubkey })),
        instructions,
      },
    },
  };
}

const tokenBal = (owner, mint, uiAmount, accountIndex = 1) => ({
  accountIndex,
  mint,
  owner,
  uiTokenAmount: { uiAmount, amount: String(Math.round(uiAmount * 1e6)), decimals: 6 },
});

export function demoTransactions() {
  const A = DEMO_ADDRESS;
  const t0 = 1796980000;
  return [
    // Received 2.5 SOL, sender paid the fee.
    makeTx({
      feePayer: OTHER, accounts: [OTHER, A], fee: 5000, blockTime: t0,
      preBalances: [10_000_000_000, 1_000_000_000],
      postBalances: [7_499_995_000, 3_500_000_000],
      instructions: [systemTransfer(OTHER, A, 2_500_000_000)],
    }),
    // Sent 40 USDC, this address paid the fee.
    makeTx({
      feePayer: A, accounts: [A, DEMO_TOKEN_ACCOUNT, OTHER, OTHER_TOKEN_ACCOUNT], fee: 5000, blockTime: t0 - 3600,
      preBalances: [3_500_000_000, 2_039_280, 7_499_995_000, 2_039_280],
      postBalances: [3_499_995_000, 2_039_280, 7_499_995_000, 2_039_280],
      preTokenBalances: [tokenBal(A, USDC, 120, 1), tokenBal(OTHER, USDC, 0, 3)],
      postTokenBalances: [tokenBal(A, USDC, 80, 1), tokenBal(OTHER, USDC, 40, 3)],
      instructions: [tokenTransferChecked({
        source: DEMO_TOKEN_ACCOUNT, destination: OTHER_TOKEN_ACCOUNT, authority: A, mint: USDC, uiAmount: 40,
      })],
    }),
    // Failed transaction, fee still paid by this address.
    makeTx({
      feePayer: A, accounts: [A, OTHER], fee: 5000, blockTime: t0 - 7200,
      err: { InstructionError: [0, "Custom"] },
      preBalances: [3_500_000_000, 7_499_995_000],
      postBalances: [3_499_995_000, 7_499_995_000],
    }),
    // Complex: SOL out, USDT in (swap-like net changes).
    makeTx({
      feePayer: A, accounts: [A, OTHER], fee: 10000, blockTime: t0 - 10800,
      preBalances: [3_500_000_000, 7_499_995_000],
      postBalances: [3_399_990_000, 7_599_995_000],
      preTokenBalances: [tokenBal(A, USDT, 0)],
      postTokenBalances: [tokenBal(A, USDT, 5.72)],
    }),
    // Received 15 USDT, someone else paid the fee.
    makeTx({
      feePayer: OTHER, accounts: [OTHER, A, OTHER_TOKEN_ACCOUNT, DEMO_TOKEN_ACCOUNT], fee: 5000, blockTime: t0 - 14400,
      preBalances: [7_599_995_000, 3_399_990_000, 2_039_280, 2_039_280],
      postBalances: [7_599_990_000, 3_399_990_000, 2_039_280, 2_039_280],
      preTokenBalances: [tokenBal(OTHER, USDT, 15, 2), tokenBal(A, USDT, 5.72, 3)],
      postTokenBalances: [tokenBal(OTHER, USDT, 0, 2), tokenBal(A, USDT, 20.72, 3)],
      instructions: [tokenTransferChecked({
        source: OTHER_TOKEN_ACCOUNT, destination: DEMO_TOKEN_ACCOUNT, authority: OTHER, mint: USDT, uiAmount: 15,
      })],
    }),
  ];
}

export const DEMO_PRICES = {
  solana: { usd: 57.28, lastUpdatedAt: 1796980000 },
  "usd-coin": { usd: 1.0, lastUpdatedAt: 1796980000 },
  tether: { usd: 1.0, lastUpdatedAt: 1796980000 },
};
