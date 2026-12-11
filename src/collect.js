import { VERIFIED_TOKENS } from "./mints.js";
import { shortAddress } from "./address.js";

// Collecting recent signatures for a wallet.
//
// A plain SPL token transfer into an already-existing token account does
// not necessarily include the wallet owner in the transaction accountKeys,
// so querying signatures for the owner address alone misses USDC/USDT
// inbound transfers. To cover them we also ask the RPC for the owner's
// current token accounts for each verified mint (USDC, USDT — including
// non-associated accounts) and merge the recent signatures of the wallet
// and those token accounts, de-duplicated by signature and ordered by
// slot/time.
//
// Limits: at most MAX_TOKEN_ACCOUNTS_PER_MINT accounts per mint and
// MAX_SOURCES signature sources in total are queried, with bounded
// concurrency. If an owner has more accounts than the cap, or a source
// query fails, that is reported in `coverage` instead of silently
// pretending the list is complete. Historical token accounts that have
// since been closed are not returned by getTokenAccountsByOwner and are
// therefore not covered; that limitation is stated in coverage.notes.

export const MAX_TOKEN_ACCOUNTS_PER_MINT = 8;
export const MAX_SOURCES = 17; // wallet + up to 8 USDC + 8 USDT accounts
export const SIGNATURES_PER_SOURCE = 10;
const CONCURRENCY = 4;

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function collectSignatures(rpc, address, { limit = 10 } = {}) {
  const coverage = {
    tokenAccountsChecked: 0,
    sourcesChecked: 0,
    partialFailures: [],
    truncatedTokenAccounts: 0,
    notes: [
      "Token activity is collected from the wallet plus its current USDC/USDT token accounts (including non-associated accounts).",
      "Historical token accounts that have been closed are not covered.",
    ],
  };

  // 1. Find the owner's current USDC/USDT token accounts.
  const mintEntries = Object.entries(VERIFIED_TOKENS);
  const accountLists = await mapWithConcurrency(mintEntries, CONCURRENCY, async ([mint, token]) => {
    try {
      const accounts = await rpc.getTokenAccountsByOwner(address, mint);
      return { mint, token, accounts };
    } catch (err) {
      coverage.partialFailures.push({
        source: `${token.symbol} token accounts`,
        error: String(err.message || err),
      });
      return { mint, token, accounts: [] };
    }
  });

  const sources = [{ address, label: "wallet" }];
  for (const { token, accounts } of accountLists) {
    const kept = accounts.slice(0, MAX_TOKEN_ACCOUNTS_PER_MINT);
    if (accounts.length > kept.length) {
      coverage.truncatedTokenAccounts += accounts.length - kept.length;
    }
    coverage.tokenAccountsChecked += kept.length;
    for (const account of kept) {
      if (account === address) continue;
      sources.push({ address: account, label: `${token.symbol} token account ${shortAddress(account)}` });
    }
  }
  const cappedSources = sources.slice(0, MAX_SOURCES);
  if (sources.length > cappedSources.length) {
    coverage.truncatedTokenAccounts += sources.length - cappedSources.length;
  }
  if (coverage.truncatedTokenAccounts > 0) {
    coverage.notes.push(
      `This address has more USDC/USDT token accounts than the lookup cap; ${coverage.truncatedTokenAccounts} account(s) were not checked.`
    );
  }

  // 2. Fetch recent signatures from every source, bounded concurrency.
  let successes = 0;
  const perSource = await mapWithConcurrency(cappedSources, CONCURRENCY, async (source) => {
    try {
      const signatures = await rpc.getSignaturesForAddress(source.address, SIGNATURES_PER_SOURCE);
      successes += 1;
      return signatures || [];
    } catch (err) {
      coverage.partialFailures.push({ source: source.label, error: String(err.message || err) });
      return [];
    }
  });
  coverage.sourcesChecked = cappedSources.length;
  if (successes === 0) {
    throw new Error("Solana RPC signature lookup failed for the wallet and its token accounts");
  }
  if (coverage.partialFailures.length > 0) {
    coverage.notes.push(
      "Some lookups failed, so this list may be missing activity: " +
        coverage.partialFailures.map((f) => f.source).join(", ") +
        "."
    );
  }

  // 3. Merge, de-duplicate by signature, order by slot then block time.
  const bySignature = new Map();
  for (const list of perSource) {
    for (const sig of list) {
      if (!sig?.signature) continue;
      const existing = bySignature.get(sig.signature);
      if (!existing || (sig.slot ?? 0) > (existing.slot ?? 0)) {
        bySignature.set(sig.signature, sig);
      }
    }
  }
  const merged = [...bySignature.values()].sort((a, b) => {
    const slotDiff = (b.slot ?? 0) - (a.slot ?? 0);
    if (slotDiff !== 0) return slotDiff;
    return (b.blockTime ?? 0) - (a.blockTime ?? 0);
  });

  return { signatures: merged.slice(0, limit), coverage };
}
