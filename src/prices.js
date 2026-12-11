// CoinGecko current-price reference values.
// One batched simple/price request for SOL + USDC + USDT, with:
//  - in-flight de-duplication: concurrent callers share a single request;
//  - a 60s success cache: fresh cache is served without any request;
//  - a cooldown after HTTP 429 (honouring a valid Retry-After, in seconds
//    or HTTP-date form, with a safe default when missing/invalid) and a
//    shorter cooldown after 403/timeouts, so we never hammer the API or
//    try to work around its limits;
//  - honest stale reporting: after a failed refresh the last successful
//    prices may be returned, but flagged `stale` with their original
//    fetch time. On a cold start with no previous prices, prices are
//    reported missing — a value is never invented.
// Uses the free public endpoint by default; an optional free Demo key for
// THIS project can be supplied server-side via COINGECKO_DEMO_API_KEY.
// These are current reference prices only — never the price at transaction
// time, and never a gain/loss or tax figure.
const IDS = ["solana", "usd-coin", "tether"];

const DEFAULT_429_COOLDOWN_MS = 60_000;
const DEFAULT_403_COOLDOWN_MS = 60_000;
const DEFAULT_TIMEOUT_COOLDOWN_MS = 30_000;
// A valid Retry-After is honoured as written, even beyond an hour:
// retrying earlier than the server asked would break its rate limit.
// Only an overflow guard applies, far above any sane server value.
const MAX_COOLDOWN_MS = Number.MAX_SAFE_INTEGER;

// Parse a Retry-After header value (delay-seconds or HTTP-date).
// Returns milliseconds to wait, or null when missing/invalid.
export function parseRetryAfter(value, nowMs) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    return Math.min(Number(text) * 1000, MAX_COOLDOWN_MS);
  }
  const when = Date.parse(text);
  if (Number.isFinite(when)) {
    return Math.min(Math.max(when - nowMs, 0), MAX_COOLDOWN_MS);
  }
  return null;
}

export class PriceService {
  constructor({
    fetchImpl = fetch,
    demoKey = "",
    ttlMs = 60000,
    timeoutMs = 10000,
    now = () => Date.now(),
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.demoKey = demoKey;
    this.ttlMs = ttlMs;
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.cache = null; // { fetchedAt, prices: {id: {usd, lastUpdatedAt}} }
    this.inFlight = null; // shared Promise while a request is running
    this.cooldownUntil = 0; // epoch ms; no request before this time
    this.lastError = null; // { status, message, at }
  }

  #result({ fromCache, stale, error }) {
    return {
      prices: this.cache ? this.cache.prices : {},
      fetchedAt: this.cache ? this.cache.fetchedAt : null,
      fromCache,
      stale,
      error: error ? error.message : null,
      status: error ? error.status : null,
      cooldownUntil: this.cooldownUntil > this.now() ? this.cooldownUntil : null,
    };
  }

  async getPrices() {
    const now = this.now();
    if (this.cache && now - this.cache.fetchedAt < this.ttlMs) {
      return this.#result({ fromCache: true, stale: false, error: null });
    }
    if (now < this.cooldownUntil) {
      // Cooling down after a rate limit / block: do not request again.
      // Serve the last successful prices flagged stale, or report the
      // prices as missing on a cold start.
      return this.#result({ fromCache: Boolean(this.cache), stale: Boolean(this.cache), error: this.lastError });
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.#fetchPrices().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async #fetchPrices() {
    const url =
      "https://api.coingecko.com/api/v3/simple/price?ids=" +
      IDS.join(",") +
      "&vs_currencies=usd&include_last_updated_at=true";
    const headers = { accept: "application/json" };
    if (this.demoKey) headers["x-cg-demo-api-key"] = this.demoKey;
    try {
      const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) {
        const status = res.status;
        const retryAfterMs =
          status === 429
            ? parseRetryAfter(res.headers?.get?.("retry-after"), this.now()) ?? DEFAULT_429_COOLDOWN_MS
            : status === 403
              ? DEFAULT_403_COOLDOWN_MS
              : 0;
        if (retryAfterMs > 0) this.cooldownUntil = this.now() + retryAfterMs;
        throw Object.assign(new Error(`CoinGecko HTTP ${status}`), { status });
      }
      const json = await res.json();
      const prices = {};
      for (const id of IDS) {
        if (json[id] && typeof json[id].usd === "number") {
          prices[id] = { usd: json[id].usd, lastUpdatedAt: json[id].last_updated_at || null };
        }
      }
      if (Object.keys(prices).length === 0) {
        throw Object.assign(new Error("CoinGecko returned no prices"), { status: null });
      }
      this.cache = { fetchedAt: this.now(), prices };
      this.lastError = null;
      this.cooldownUntil = 0;
      return this.#result({ fromCache: false, stale: false, error: null });
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      const status = typeof err?.status === "number" ? err.status : null;
      if (isTimeout && this.now() >= this.cooldownUntil) {
        this.cooldownUntil = this.now() + DEFAULT_TIMEOUT_COOLDOWN_MS;
      }
      this.lastError = {
        status,
        message: isTimeout ? "CoinGecko request timed out" : String(err.message || err),
        at: this.now(),
      };
      return this.#result({
        fromCache: Boolean(this.cache),
        stale: Boolean(this.cache),
        error: this.lastError,
      });
    }
  }
}

export function usdReference(amount, priceEntry) {
  if (!priceEntry || typeof priceEntry.usd !== "number" || !Number.isFinite(amount)) return null;
  return Math.abs(amount) * priceEntry.usd;
}
