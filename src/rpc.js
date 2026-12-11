// Read-only Solana JSON-RPC client. Only query methods are used:
// getSignaturesForAddress, getTokenAccountsByOwner and getTransaction.
// No signing, no sending.
export class SolanaRpc {
  constructor({ url = "https://api.mainnet-beta.solana.com", fetchImpl = fetch, timeoutMs = 20000 } = {}) {
    this.url = url;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.seq = 0;
  }

  async call(method, params) {
    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.seq, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(`Solana RPC error: ${json.error.message || json.error.code}`);
    return json.result;
  }

  getSignaturesForAddress(address, limit = 10) {
    return this.call("getSignaturesForAddress", [address, { limit }]);
  }

  // Current token accounts owned by `owner` for one mint, including
  // non-associated (non-ATA) accounts. Returns an array of account
  // pubkeys. Closed historical accounts are not returned by this call.
  async getTokenAccountsByOwner(owner, mint) {
    const result = await this.call("getTokenAccountsByOwner", [
      owner,
      { mint },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]);
    const value = result?.value || [];
    return value.map((entry) => entry.pubkey).filter(Boolean);
  }

  getTransaction(signature) {
    return this.call("getTransaction", [
      signature,
      { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" },
    ]);
  }
}
