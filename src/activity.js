import { VERIFIED_TOKENS, NATIVE_MINT, LAMPORTS_PER_SOL } from "./mints.js";
import { shortAddress } from "./address.js";
import { usdReference } from "./prices.js";

export function fmtAmount(n, maxDp = 6) {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  const dp = abs !== 0 && abs < 0.0001 ? 9 : maxDp;
  let s = abs.toFixed(dp);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

export function fmtUsd(v) {
  if (v === null || v === undefined) return null;
  if (v !== 0 && v < 0.01) return "<$0.01";
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function accountKeys(tx) {
  const keys = tx?.transaction?.message?.accountKeys || [];
  return keys.map((k) => (typeof k === "string" ? k : k.pubkey));
}

// Net token change per mint for accounts owned by `address`.
// Only mints in the verified table get a symbol; anything else is reported
// as an unverified token by mint, never guessed from a name.
function tokenNetChanges(tx, address) {
  const pre = new Map();
  const post = new Map();
  const collect = (list, map) => {
    for (const b of list || []) {
      if (b.owner !== address) continue;
      const amount = Number(b.uiTokenAmount?.uiAmount ?? 0);
      map.set(b.mint, (map.get(b.mint) || 0) + amount);
    }
  };
  collect(tx?.meta?.preTokenBalances, pre);
  collect(tx?.meta?.postTokenBalances, post);
  const changes = [];
  for (const mint of new Set([...pre.keys(), ...post.keys()])) {
    const delta = (post.get(mint) || 0) - (pre.get(mint) || 0);
    if (Math.abs(delta) < 1e-12) continue;
    const known =
      VERIFIED_TOKENS[mint] ||
      (mint === NATIVE_MINT ? { symbol: "wSOL", coingeckoId: "solana", wrappedSol: true } : null);
    changes.push({
      mint,
      symbol: known ? known.symbol : null,
      coingeckoId: known ? known.coingeckoId : null,
      wrappedSol: Boolean(known?.wrappedSol),
      delta,
    });
  }
  return changes;
}

const PROGRAMS = {
  system: "11111111111111111111111111111111",
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  associatedToken: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  memo: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  memoLegacy: "Memo1UhkJRfCRvLMcVucJwxXeuD728EqVDDwQDxFMNo",
  computeBudget: "ComputeBudget111111111111111111111111111111",
};

function allInstructions(tx) {
  const top = (tx?.transaction?.message?.instructions || []).map((ix) => ({ ix, inner: false }));
  const inner = [];
  for (const group of tx?.meta?.innerInstructions || []) {
    for (const ix of group.instructions || []) inner.push({ ix, inner: true });
  }
  return [...top, ...inner];
}

function programIdOf(ix) {
  if (typeof ix.programId === "string") return ix.programId;
  if (ix.programId && typeof ix.programId.toString === "function") return ix.programId.toString();
  return null;
}

function isProgram(ix, name) {
  return ix.program === name || programIdOf(ix) === PROGRAMS[name];
}

// Token account pubkey -> { owner, mint, decimals } from pre/post balances.
function tokenAccountOwners(tx, keys) {
  const map = new Map();
  for (const b of [...(tx?.meta?.preTokenBalances || []), ...(tx?.meta?.postTokenBalances || [])]) {
    const pubkey = keys[b.accountIndex];
    if (pubkey) {
      map.set(pubkey, { owner: b.owner, mint: b.mint, decimals: b.uiTokenAmount?.decimals });
    }
  }
  return map;
}

// Per-account token balance entries (pre or post), keyed by pubkey.
function tokenBalancesByAccount(tx, keys, which) {
  const map = new Map();
  for (const b of tx?.meta?.[which] || []) {
    const pubkey = keys[b.accountIndex];
    if (pubkey) map.set(pubkey, b);
  }
  return map;
}

// Exact atomic amount from a token balance entry, or null when the entry
// does not carry a trustworthy integer amount.
function atomicAmount(entry) {
  const raw = entry?.uiTokenAmount?.amount;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

// Rent-exempt minimum for an account of `space` bytes:
// (space + 128 bytes overhead) * 6960 lamports (2 years at 3480/byte-year).
function rentExemptLamports(space) {
  return typeof space === "number" && Number.isFinite(space) && space >= 0
    ? (space + 128) * 6960
    : null;
}

/**
 * Identify account-creation rent paid by / returned to `address`, and
 * explicit transfer instructions involving it.
 *
 * Rent is only claimed with evidence from this transaction:
 *  - ATA create/createIdempotent: only when an inner system createAccount
 *    actually funded the account in this transaction, or the account
 *    demonstrably went from empty to funded with no other SOL inflow.
 *    An already-existing ATA (createIdempotent no-op) keeps its old
 *    balance — that balance is NOT new rent, and wSOL principal that
 *    later lands in the account is not rent either.
 *  - System createAccount: only the provable rent-exempt portion (from
 *    the instruction's `space`) is rent; anything beyond that, or a
 *    funding amount whose rent portion cannot be proven, is described
 *    as account funding / net change, never as all-rent.
 *  - Token closeAccount: the returned lamports are separated into token
 *    principal (exact atomic amount from preTokenBalances; for wSOL the
 *    native mint) and the rent reserve. When the data needed for that
 *    separation is missing, or other movements in the same transaction
 *    make it unprovable, no rent figure is claimed at all.
 * Anything ambiguous falls back to net-change wording.
 */
function analyseInstructions(tx, address, keys) {
  const owners = tokenAccountOwners(tx, keys);
  const preTokenByAccount = tokenBalancesByAccount(tx, keys, "preTokenBalances");
  const postTokenByAccount = tokenBalancesByAccount(tx, keys, "postTokenBalances");
  const lamportsRawAt = (pubkey, balances) => {
    const i = keys.indexOf(pubkey);
    return i === -1 || !balances || typeof balances[i] !== "number" ? null : balances[i];
  };

  const rentEvents = []; // {type:"create"|"close"|"funding", amountSol, principalSol?, ambiguous?, ...}
  const transfers = []; // {asset: "SOL"|mint, amount, direction: "in"|"out"}
  let otherInstructions = 0;

  const instructions = allInstructions(tx);
  // ATA creates wrap a system createAccount as an inner instruction.
  // That inner funding is the evidence (and amount) of rent actually set
  // aside in this transaction; remember it per account.
  const ataAccounts = new Set();
  const innerFunding = new Map(); // account -> { lamports, source, space }
  for (const { ix } of instructions) {
    const type = ix.parsed?.type;
    const info = ix.parsed?.info || {};
    if (isProgram(ix, "associatedToken") && (type === "create" || type === "createIdempotent")) {
      if (info.account) ataAccounts.add(info.account);
    }
    if (isProgram(ix, "system") && (type === "createAccount" || type === "createAccountWithSeed")) {
      if (info.newAccount && typeof info.lamports === "number") {
        innerFunding.set(info.newAccount, {
          lamports: info.lamports,
          source: info.source,
          space: info.space,
        });
      }
    }
  }
  // SOL explicitly transferred into each account in this transaction, so
  // principal inflows are not mistaken for rent.
  const solTransferredIn = new Map();
  for (const { ix } of instructions) {
    const info = ix.parsed?.info || {};
    if (
      isProgram(ix, "system") &&
      (ix.parsed?.type === "transfer" || ix.parsed?.type === "transferWithSeed") &&
      typeof info.lamports === "number" &&
      info.destination
    ) {
      solTransferredIn.set(info.destination, (solTransferredIn.get(info.destination) || 0) + info.lamports);
    }
  }
  const rentCountedFor = new Set();

  for (const { ix } of instructions) {
    const type = ix.parsed?.type;
    const info = ix.parsed?.info || {};

    if (isProgram(ix, "memo") || isProgram(ix, "memoLegacy") || isProgram(ix, "computeBudget")) {
      continue;
    }

    // syncNative only re-labels lamports already in the account as wSOL
    // balance; the movement itself is visible in the balances.
    if ((isProgram(ix, "token") || isProgram(ix, "token2022")) && type === "syncNative") {
      continue;
    }

    if (isProgram(ix, "associatedToken") && (type === "create" || type === "createIdempotent")) {
      const account = info.account;
      const wallet = info.wallet || owners.get(account)?.owner;
      if (!account || rentCountedFor.has(account)) continue;
      const funding = innerFunding.get(account);
      const preLamports = lamportsRawAt(account, tx.meta.preBalances);
      const postLamports = lamportsRawAt(account, tx.meta.postBalances);
      let rentLamports = null;
      let funder = info.source || info.fundingAccount || info.payer;
      if (funding) {
        // The inner createAccount funded this account in this very
        // transaction: that funding is the rent set aside.
        rentLamports = funding.lamports;
        funder = funding.source || funder;
      } else if (
        type === "create" &&
        preLamports === 0 &&
        typeof postLamports === "number" &&
        postLamports > 0 &&
        !solTransferredIn.has(account)
      ) {
        // Account demonstrably went from empty to funded, with no other
        // SOL inflow that could be principal: the increase is rent.
        // (createIdempotent on an existing account never reaches here:
        // its pre-balance is the old rent reserve, not new rent.)
        const postEntry = postTokenByAccount.get(account);
        const nativePrincipal =
          postEntry?.mint === NATIVE_MINT ? atomicAmount(postEntry) : null;
        const increase = postLamports - preLamports;
        const candidate =
          nativePrincipal !== null ? increase - Number(nativePrincipal) : increase;
        if (candidate > 0) rentLamports = candidate;
      }
      if (rentLamports !== null && rentLamports > 0) {
        rentCountedFor.add(account);
        rentEvents.push({
          type: "create",
          account,
          amountSol: rentLamports / LAMPORTS_PER_SOL,
          paidByAddress: funder === address,
          funder,
          forAddress: wallet === address,
          wallet,
        });
      }
      // No funding evidence (e.g. createIdempotent on an existing ATA):
      // no rent event at all — the balance was already there.
      continue;
    }

    if (isProgram(ix, "system") && (type === "createAccount" || type === "createAccountWithSeed")) {
      const funder = info.source;
      const account = info.newAccount;
      if (account && ataAccounts.has(account)) continue; // handled via ATA create
      if (!account || rentCountedFor.has(account)) continue;
      rentCountedFor.add(account);
      const lamports =
        typeof info.lamports === "number"
          ? info.lamports
          : lamportsRawAt(account, tx.meta.postBalances);
      const rentExempt = rentExemptLamports(info.space);
      if (typeof lamports === "number" && rentExempt !== null && lamports >= rentExempt) {
        // Only the rent-exempt portion is provably rent; any excess is
        // account funding / principal, shown as a net movement.
        rentEvents.push({
          type: "create",
          account,
          amountSol: rentExempt / LAMPORTS_PER_SOL,
          fundingExcessSol: (lamports - rentExempt) / LAMPORTS_PER_SOL,
          paidByAddress: funder === address,
          funder,
          forAddress: owners.get(account)?.owner === address,
          wallet: owners.get(account)?.owner,
        });
      } else if (typeof lamports === "number" && lamports > 0) {
        // Cannot prove how much (if any) of this funding is rent.
        rentEvents.push({
          type: "funding",
          account,
          amountSol: lamports / LAMPORTS_PER_SOL,
          paidByAddress: funder === address,
          funder,
          forAddress: owners.get(account)?.owner === address,
          wallet: owners.get(account)?.owner,
        });
      }
      continue;
    }

    if ((isProgram(ix, "token") || isProgram(ix, "token2022")) && type === "closeAccount") {
      const account = info.account;
      const destination = info.destination;
      const preLamports = lamportsRawAt(account, tx.meta.preBalances);
      const preEntry = preTokenByAccount.get(account);
      const mint = preEntry?.mint || owners.get(account)?.mint || null;
      const principalAtomic = preEntry ? atomicAmount(preEntry) : null;
      const decimals = preEntry?.uiTokenAmount?.decimals;
      // Separation is only claimed when the pre-close token balance is
      // known exactly. For wSOL the principal is lamports 1:1; for any
      // other mint a closeable account must be empty, so a non-zero
      // balance (or missing data) means we cannot separate.
      let principalLamports = null;
      let reserveLamports = null;
      if (typeof preLamports === "number" && preEntry && principalAtomic !== null) {
        if (mint === NATIVE_MINT && decimals === 9) {
          principalLamports = Number(principalAtomic);
          reserveLamports = preLamports - principalLamports;
        } else if (mint !== NATIVE_MINT && principalAtomic === 0n) {
          principalLamports = 0;
          reserveLamports = preLamports;
        }
      }
      const separated =
        principalLamports !== null && reserveLamports !== null && reserveLamports >= 0;
      rentEvents.push({
        type: "close",
        account,
        mint,
        // amountSol is the rent reserve only, and only when separated.
        amountSol: separated ? reserveLamports / LAMPORTS_PER_SOL : null,
        principalSol: separated ? principalLamports / LAMPORTS_PER_SOL : null,
        returnedLamports: typeof preLamports === "number" ? preLamports : null,
        ambiguous: !separated,
        returnedToAddress: destination === address,
        destination,
        forAddress: info.owner === address || owners.get(account)?.owner === address,
        wallet: info.owner || owners.get(account)?.owner,
      });
      continue;
    }

    if (isProgram(ix, "system") && (type === "transfer" || type === "transferWithSeed")) {
      const amount = typeof info.lamports === "number" ? info.lamports / LAMPORTS_PER_SOL : null;
      if (amount !== null && (info.source === address || info.destination === address)) {
        transfers.push({
          asset: "SOL",
          amount,
          direction: info.destination === address && info.source !== address ? "in" : "out",
          selfTransfer: info.source === address && info.destination === address,
        });
      } else if (amount === null) {
        otherInstructions += 1;
      }
      continue;
    }

    if ((isProgram(ix, "token") || isProgram(ix, "token2022")) && (type === "transfer" || type === "transferChecked")) {
      const sourceOwner = owners.get(info.source)?.owner;
      const destOwner = owners.get(info.destination)?.owner;
      const mint = info.mint || owners.get(info.destination)?.mint || owners.get(info.source)?.mint;
      let amount = null;
      if (typeof info.tokenAmount?.uiAmount === "number") {
        amount = info.tokenAmount.uiAmount;
      } else if (info.amount !== undefined) {
        const decimals =
          info.tokenAmount?.decimals ?? owners.get(info.destination)?.decimals ?? owners.get(info.source)?.decimals;
        if (typeof decimals === "number") amount = Number(info.amount) / 10 ** decimals;
      }
      const involvesAddress =
        destOwner === address || sourceOwner === address || info.authority === address;
      if (amount !== null && mint && involvesAddress) {
        transfers.push({
          asset: mint,
          amount,
          direction: destOwner === address && sourceOwner !== address ? "in" : "out",
          selfTransfer: sourceOwner === address && destOwner === address,
        });
      } else {
        // A token transfer we cannot attribute/price exactly: ambiguity.
        otherInstructions += 1;
      }
      continue;
    }

    otherInstructions += 1;
  }

  return { rentEvents, transfers, otherInstructions };
}

const approxEqual = (a, b) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-6);

/**
 * Turn one parsed transaction into a plain-language activity item for
 * `address`. Amounts are net balance changes for that address, checked
 * against parsed instructions:
 *  - "Sent"/"Received" is only used when a matching explicit transfer
 *    instruction proves a simple transfer;
 *  - account-creation rent and close-account rent refunds are named as
 *    rent, never as a payment to someone;
 *  - anything ambiguous, mixed, or only visible as a balance difference
 *    is shown as a net change.
 * The network fee is attributed to the actual fee payer (first account
 * key) and always shown separately from rent and transfers.
 */
export function describeTransaction(tx, address, signatureInfo = {}, prices = {}, { isTestData = false } = {}) {
  const priceLabel = isTestData ? "the offline sample price" : "the current reference price";
  const priceTiming = isTestData ? "in this sample" : "now";
  const signature = signatureInfo.signature || tx?.transaction?.signatures?.[0] || "";
  const blockTime = tx?.blockTime ?? signatureInfo.blockTime ?? null;
  const base = {
    signature,
    blockTime,
    timeIso: blockTime ? new Date(blockTime * 1000).toISOString() : null,
    explorerUrl: signature ? `https://solscan.io/tx/${signature}` : null,
    status: "success",
    kind: "complex",
    headline: "",
    details: [],
    feeSol: null,
    feePayer: null,
    feePaidByAddress: false,
    solNet: null,
    rentPaidSol: 0,
    rentReturnedSol: 0,
    principalReturnedSol: 0,
    tokenChanges: [],
  };
  if (!tx || !tx.meta) {
    return { ...base, status: "unknown", kind: "unavailable", headline: "Transaction details are not available from the RPC node right now." };
  }

  const keys = accountKeys(tx);
  const feePayer = keys[0] || null;
  const feeSol = (tx.meta.fee || 0) / LAMPORTS_PER_SOL;
  base.feeSol = feeSol;
  base.feePayer = feePayer;
  base.feePaidByAddress = feePayer === address;

  const idx = keys.indexOf(address);
  let solNet = null;
  if (idx !== -1 && tx.meta.preBalances && tx.meta.postBalances) {
    solNet = (tx.meta.postBalances[idx] - tx.meta.preBalances[idx]) / LAMPORTS_PER_SOL;
  }
  base.solNet = solNet;
  const tokens = tokenNetChanges(tx, address);
  base.tokenChanges = tokens;

  const feeUsd = fmtUsd(usdReference(feeSol, prices["solana"]));
  const feeText = base.feePaidByAddress
    ? `Network fee ${fmtAmount(feeSol, 9)} SOL${feeUsd ? ` (≈${feeUsd} at ${priceLabel})` : ""}, paid by this address.`
    : `Network fee ${fmtAmount(feeSol, 9)} SOL${feeUsd ? ` (≈${feeUsd} at ${priceLabel})` : ""}, paid by ${shortAddress(feePayer)} — not by this address.`;

  if (tx.meta.err) {
    base.status = "failed";
    base.kind = "failed";
    base.headline = "This transaction failed on-chain, so no transfer went through.";
    base.details = [feeText];
    return base;
  }

  const { rentEvents, transfers, otherInstructions } = analyseInstructions(tx, address, keys);

  // A close-account separation (principal vs rent reserve) is only kept
  // when nothing else in the transaction muddies it: no other transfers
  // or unexplained instructions, no other token movements, and the SOL
  // net change matches the proven rent/principal/funding amounts.
  // Otherwise the close is downgraded to ambiguous and only the actual
  // net change is shown — the full returned amount is never called rent.
  const solExclFeeRaw =
    solNet === null ? null : base.feePaidByAddress ? solNet + feeSol : solNet;
  const closeEvents = rentEvents.filter((e) => e.type === "close");
  if (closeEvents.length) {
    const ownedPrincipal = closeEvents
      .filter((e) => e.forAddress && typeof e.principalSol === "number")
      .reduce((sum, e) => sum + e.principalSol, 0);
    const otherTokenMovements = tokens.filter(
      (tok) => !(tok.wrappedSol && ownedPrincipal > 0 && approxEqual(tok.delta, -ownedPrincipal))
    );
    const rentPaidPre = rentEvents
      .filter((e) => e.type === "create" && e.paidByAddress && typeof e.amountSol === "number")
      .reduce((sum, e) => sum + e.amountSol + (e.fundingExcessSol || 0), 0);
    const fundingPaidPre = rentEvents
      .filter((e) => e.type === "funding" && e.paidByAddress && typeof e.amountSol === "number")
      .reduce((sum, e) => sum + e.amountSol, 0);
    const returnedToAddress = closeEvents
      .filter((e) => e.returnedToAddress && typeof e.returnedLamports === "number")
      .reduce((sum, e) => sum + e.returnedLamports / LAMPORTS_PER_SOL, 0);
    const expectedSol = returnedToAddress - rentPaidPre - fundingPaidPre;
    const solMatches =
      solExclFeeRaw === null || approxEqual(solExclFeeRaw, expectedSol);
    if (transfers.length > 0 || otherInstructions > 0 || otherTokenMovements.length > 0 || !solMatches) {
      for (const e of closeEvents) {
        e.ambiguous = true;
        e.amountSol = null;
        e.principalSol = null;
      }
    }
  }

  const rentPaid = rentEvents
    .filter((e) => e.type === "create" && e.paidByAddress && typeof e.amountSol === "number")
    .reduce((sum, e) => sum + e.amountSol, 0);
  const rentReturned = rentEvents
    .filter((e) => e.type === "close" && e.returnedToAddress && typeof e.amountSol === "number")
    .reduce((sum, e) => sum + e.amountSol, 0);
  const principalReturned = rentEvents
    .filter((e) => e.type === "close" && e.returnedToAddress && typeof e.principalSol === "number")
    .reduce((sum, e) => sum + e.principalSol, 0);
  base.rentPaidSol = rentPaid;
  base.rentReturnedSol = rentReturned;
  base.principalReturnedSol = principalReturned;
  const rentAffectsAddress = rentPaid > 0 || rentReturned > 0;
  const createdForAddress = rentEvents.filter((e) => e.type === "create" && e.forAddress && !e.paidByAddress);
  const closedForAddress = rentEvents.filter((e) => e.type === "close" && e.forAddress && !e.returnedToAddress);
  const fundedForAddress = rentEvents.filter((e) => e.type === "funding" && e.forAddress && !e.paidByAddress);

  const rentLines = [];
  for (const e of rentEvents) {
    if (e.type === "create" && e.paidByAddress && typeof e.amountSol === "number") {
      rentLines.push(
        `${fmtAmount(e.amountSol, 9)} SOL was set aside as refundable rent to open ${e.forAddress ? "a token account for this address" : "an account"} — it was not sent to anyone.`
      );
    } else if (e.type === "create" && e.forAddress && !e.paidByAddress) {
      rentLines.push(
        `A token account was opened for this address; the rent was paid by ${shortAddress(e.funder)}.`
      );
    } else if (e.type === "close" && e.ambiguous && (e.returnedToAddress || e.forAddress)) {
      rentLines.push(
        "An account was closed, but the returned amount could not be separated into principal and rent reserve from the available data, so only the net change is shown."
      );
    } else if (e.type === "close" && e.returnedToAddress && typeof e.amountSol === "number") {
      if (typeof e.principalSol === "number" && e.principalSol > 0) {
        rentLines.push(
          `${fmtAmount(e.principalSol, 9)} SOL of wrapped-SOL principal was unwrapped back to this address, plus ${fmtAmount(e.amountSol, 9)} SOL of rent reserve — the principal is not rent.`
        );
      } else {
        rentLines.push(`${fmtAmount(e.amountSol, 9)} SOL of rent was returned to this address by closing an account.`);
      }
    } else if (e.type === "close" && e.forAddress && !e.returnedToAddress) {
      if (typeof e.principalSol === "number" && e.principalSol > 0) {
        rentLines.push(
          `A wrapped SOL account of this address was closed; ${fmtAmount(e.principalSol, 9)} SOL of principal and ${fmtAmount(e.amountSol, 9)} SOL of rent reserve went to ${shortAddress(e.destination)}.`
        );
      } else {
        rentLines.push(`A token account of this address was closed; the rent went to ${shortAddress(e.destination)}.`);
      }
    } else if (e.type === "funding" && e.paidByAddress && typeof e.amountSol === "number") {
      rentLines.push(
        `${fmtAmount(e.amountSol, 9)} SOL funded a new account; how much of it is rent could not be proven, so it is shown as account funding / net change, not as rent.`
      );
    } else if (e.type === "funding" && e.forAddress && !e.paidByAddress) {
      rentLines.push(
        `A new account for this address was funded by ${shortAddress(e.funder)}; how much of the funding is rent could not be proven.`
      );
    }
    if (e.type === "create" && e.paidByAddress && e.fundingExcessSol > 0) {
      rentLines.push(
        `${fmtAmount(e.fundingExcessSol, 9)} SOL beyond the rent-exempt amount also funded the new account; that excess is not rent.`
      );
    }
  }

  // SOL movement excluding the network fee, and excluding proven rent.
  const solExclFee = solExclFeeRaw;
  const solTransfer =
    solExclFee === null ? null : solExclFee + rentPaid - rentReturned - principalReturned;
  const solMeaningful = solTransfer !== null && Math.abs(solTransfer) > 1e-9;
  // The wSOL token decrease from a proven unwrap is the same money as the
  // principal returned above, not a second movement.
  const ownedPrincipal = rentEvents
    .filter((e) => e.type === "close" && e.forAddress && typeof e.principalSol === "number")
    .reduce((sum, e) => sum + e.principalSol, 0);
  const displayTokens = tokens.filter(
    (tok) => !(tok.wrappedSol && ownedPrincipal > 0 && approxEqual(tok.delta, -ownedPrincipal))
  );
  const verifiedTokens = displayTokens.filter((t) => t.symbol);
  const unverifiedTokens = displayTokens.filter((t) => !t.symbol);
  const movements = (solMeaningful ? 1 : 0) + displayTokens.length;

  const usdPartFor = (amount, coingeckoId) => {
    const usd = fmtUsd(usdReference(amount, prices[coingeckoId]));
    return usd ? ` (≈${usd} at ${priceLabel})` : " (current USD price unavailable)";
  };

  if (movements === 0) {
    if (rentAffectsAddress || principalReturned > 0 || createdForAddress.length || closedForAddress.length || fundedForAddress.length) {
      base.kind =
        rentReturned > 0 && rentPaid === 0 ? "account-closed"
        : rentPaid > 0 && rentReturned === 0 ? "account-created"
        : createdForAddress.length && !rentAffectsAddress ? "account-created"
        : closedForAddress.length && !rentAffectsAddress ? "account-closed"
        : "account-rent";
      if (rentPaid > 0 && rentReturned === 0) {
        base.headline = `Opened a token account — ${fmtAmount(rentPaid, 9)} SOL set aside as refundable rent, not sent to anyone.`;
      } else if (principalReturned > 0 && rentPaid === 0) {
        base.headline = `Closed a wrapped SOL account — ${fmtAmount(principalReturned, 9)} SOL of wrapped principal and ${fmtAmount(rentReturned, 9)} SOL of rent reserve returned to this address.`;
      } else if (rentReturned > 0 && rentPaid === 0) {
        base.headline = `Closed a token account — ${fmtAmount(rentReturned, 9)} SOL of rent returned to this address.`;
      } else if (rentAffectsAddress) {
        base.headline = `Account rent only: ${fmtAmount(rentPaid, 9)} SOL set aside, ${fmtAmount(rentReturned, 9)} SOL returned.`;
      } else if (createdForAddress.length) {
        base.headline = "A token account was opened for this address (rent paid by someone else).";
      } else if (fundedForAddress.length) {
        base.headline = "A new account was funded for this address (rent portion not proven).";
      } else if (closedForAddress.some((e) => e.ambiguous)) {
        base.headline = "A token account of this address was closed.";
      } else {
        base.headline = "A token account of this address was closed (rent went elsewhere).";
      }
      base.details = [...rentLines, feeText];
      return base;
    }
    base.kind = base.feePaidByAddress ? "fee-only" : "no-balance-change";
    base.headline = base.feePaidByAddress
      ? "No money moved in or out — this address only paid the network fee."
      : "This address was involved, but its SOL and tracked token balances did not change.";
    base.details = [feeText];
    return base;
  }

  // A simple Sent/Received sentence requires exactly one movement, no
  // rent involvement, no other unexplained instructions, and one explicit
  // transfer instruction whose amount and direction match the net change.
  const simpleEligible =
    movements === 1 && !rentAffectsAddress && principalReturned === 0 &&
    rentEvents.length === 0 && otherInstructions === 0 && transfers.length === 1;

  if (simpleEligible && solMeaningful) {
    const t = transfers[0];
    if (t.asset === "SOL" && !t.selfTransfer && approxEqual(t.amount, Math.abs(solTransfer)) && (solTransfer > 0) === (t.direction === "in")) {
      base.kind = solTransfer > 0 ? "sol-in" : "sol-out";
      base.headline = `${solTransfer > 0 ? "Received" : "Sent"} ${fmtAmount(solTransfer, 9)} SOL${usdPartFor(solTransfer, "solana")}.`;
      base.details = [feeText];
      return base;
    }
  }

  if (simpleEligible && verifiedTokens.length === 1 && !solMeaningful) {
    const change = verifiedTokens[0];
    const t = transfers[0];
    if (t.asset === change.mint && !t.selfTransfer && approxEqual(t.amount, Math.abs(change.delta)) && (change.delta > 0) === (t.direction === "in")) {
      base.kind = change.delta > 0 ? "token-in" : "token-out";
      base.headline = `${change.delta > 0 ? "Received" : "Sent"} ${fmtAmount(change.delta)} ${change.symbol}${usdPartFor(change.delta, change.coingeckoId)}.`;
      base.details = [feeText];
      return base;
    }
  }

  if (movements === 1 && !rentAffectsAddress && unverifiedTokens.length === 0) {
    // One movement, but no matching explicit transfer instruction proves
    // it was a simple transfer: net-change wording only.
    base.kind = "net-change";
    if (solMeaningful) {
      base.headline = `Net change: ${solTransfer > 0 ? "+" : "−"}${fmtAmount(solTransfer, 9)} SOL${usdPartFor(solTransfer, "solana")}. No matching simple transfer instruction was found, so this is shown as a net balance change.`;
    } else {
      const change = verifiedTokens[0];
      base.headline = `Net change: ${change.delta > 0 ? "+" : "−"}${fmtAmount(change.delta)} ${change.symbol}${usdPartFor(change.delta, change.coingeckoId)}. No matching simple transfer instruction was found, so this is shown as a net balance change.`;
    }
    base.details = [...rentLines, feeText];
    return base;
  }

  // Anything else (mixed instructions, rent plus movement, several
  // movements) is shown as net changes, not dressed up as a simple transfer.
  base.kind = "complex";
  base.headline = "A more complex transaction. Here is the net change for this address:";
  const lines = [];
  if (solExclFee !== null && Math.abs(solExclFee) > 1e-9) {
    const usd = fmtUsd(usdReference(solExclFee, prices["solana"]));
    lines.push(`${solExclFee > 0 ? "+" : "−"}${fmtAmount(solExclFee, 9)} SOL${usd ? ` (≈${usd} ${priceTiming})` : ""}${rentAffectsAddress || principalReturned > 0 ? " (including account rent/principal below)" : ""}`);
  }
  lines.push(...rentLines);
  for (const t of verifiedTokens) {
    const usd = fmtUsd(usdReference(t.delta, prices[t.coingeckoId]));
    lines.push(`${t.delta > 0 ? "+" : "−"}${fmtAmount(t.delta)} ${t.symbol}${usd ? ` (≈${usd} ${priceTiming})` : " (price unavailable)"}`);
  }
  for (const t of unverifiedTokens) {
    lines.push(`${t.delta > 0 ? "+" : "−"}${fmtAmount(t.delta)} of an unverified token (mint ${shortAddress(t.mint)}); no USD value shown.`);
  }
  base.details = [...lines, feeText];
  return base;
}
