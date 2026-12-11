const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function priceBanner(data) {
  const parts = [];
  if (data.isTestData) parts.push(`<div class="banner">TEST DATA — fabricated offline sample. These are not real transactions.</div>`);
  const p = data.prices || {};
  const bits = [];
  const source = esc(data.priceSource || "CoinGecko");
  const fmtUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
  if (p.solana) bits.push(`SOL ${fmtUsd.format(p.solana.usd)}`);
  if (p["usd-coin"]) bits.push(`USDC ${fmtUsd.format(p["usd-coin"].usd)}`);
  if (p.tether) bits.push(`USDT ${fmtUsd.format(p.tether.usd)}`);
  if (data.isTestData && bits.length) {
    parts.push(`<div class="banner price">Offline sample prices: ${esc(bits.join(" · "))}. These values are for the example only.</div>`);
  } else if (bits.length && data.pricesStale) {
    const fetched = data.pricesFetchedAt ? new Date(data.pricesFetchedAt).toLocaleString() : "an earlier time";
    const reason = data.priceStatus ? `${source} HTTP ${data.priceStatus}` : esc(data.priceError || "refresh failed");
    parts.push(`<div class="banner price">Stale reference prices: ${esc(bits.join(" · "))} (${source}, originally fetched ${esc(fetched)}; the latest refresh failed — ${reason} — so these may be out of date). USD figures below use that older price, not the price at transaction time.</div>`);
  } else if (bits.length) {
    const update = p.solana?.lastUpdatedAt
      ? `updated ${new Date(p.solana.lastUpdatedAt * 1000).toLocaleString()}`
      : data.pricesFetchedAt
        ? `retrieved ${new Date(data.pricesFetchedAt).toLocaleString()}`
        : "retrieval time unavailable";
    parts.push(`<div class="banner price">Current reference prices: ${esc(bits.join(" · "))} (${source}, ${esc(update)}). USD figures below use today's price, not the price at transaction time.</div>`);
  } else {
    const reason = data.priceStatus ? ` (${source} HTTP ${data.priceStatus})` : data.priceError ? ` (${esc(data.priceError)})` : "";
    parts.push(`<div class="banner price">Current USD prices are unavailable right now${reason}, so only the original on-chain amounts are shown. No price has been invented.</div>`);
  }
  const coverage = data.coverage;
  if (coverage && !data.isTestData) {
    const notes = [...(coverage.notes || [])];
    parts.push(`<div class="banner coverage">Coverage: wallet + ${esc(coverage.tokenAccountsChecked)} ${coverage.usesAssociatedAddresses ? "standard USDC/USDT address(es)" : "current USDC/USDT token account(s)"} checked. ${esc(notes.join(" "))}</div>`);
  }
  return parts.join("");
}

function render(data) {
  $("banner").innerHTML = priceBanner(data);
  if (!data.items.length) {
    $("timeline").innerHTML = `<div class="card"><p class="headline">No recent activity found for this address.</p></div>`;
    return;
  }
  $("timeline").innerHTML = data.items.map((item) => `
    <article class="card ${item.status === "failed" ? "failed" : ""}">
      <p class="headline">${esc(item.headline)}</p>
      ${item.details?.length ? `<ul class="details">${item.details.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : ""}
      <div class="meta">
        <span>${item.timeIso ? esc(new Date(item.timeIso).toLocaleString()) : "time unknown"}</span>
        <span>${esc(item.status)}</span>
        ${item.explorerUrl && !data.isTestData ? `<a href="${esc(item.explorerUrl)}" target="_blank" rel="noreferrer">Verify on Solscan ↗</a>` : ""}
        ${data.isTestData ? `<span>fake signature: ${esc(item.signature.slice(0, 18))}…</span>` : ""}
      </div>
    </article>`).join("");
}

async function load(path, label) {
  $("status").textContent = label;
  try {
    const res = await fetch(path);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    render(data);
    $("status").textContent = data.isTestData ? "Showing the offline demo sample." : `Latest ${data.items.length} activities for ${data.address}`;
  } catch (err) {
    $("status").textContent = `Could not load activity: ${err.message}`;
  }
}

$("lookup").addEventListener("submit", (e) => {
  e.preventDefault();
  const address = $("address").value.trim();
  if (address) load(`/api/activity?address=${encodeURIComponent(address)}`, "Reading the chain…");
});
$("demo").addEventListener("click", () => load("/api/demo", "Loading demo sample…"));
const exampleAddresses = {
  usdc: "AboitmRVmmaZk6faikkhszrU6tcdUno1UuSuPfCzLGgK",
  usdt: "2q15JkvYmtfLkjGR2rySTLUKoGAUwgack9kCnunyKASA",
};
const options = new URLSearchParams(location.search);
function showMainnetExample(address) {
  $("address").value = address;
  load(`/api/activity?address=${encodeURIComponent(address)}`, "Reading the chain…");
}
$("mainnet-example").addEventListener("click", () => showMainnetExample(exampleAddresses.usdc));
const example = options.get("example");
if (Object.hasOwn(exampleAddresses, example)) showMainnetExample(exampleAddresses[example]);
else if (options.get("demo") === "1") load("/api/demo", "Loading demo sample…");
