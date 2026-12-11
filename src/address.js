const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// Validate a Solana public address: base58, decodes to exactly 32 bytes.
export function isValidSolanaAddress(address) {
  if (typeof address !== "string") return false;
  const s = address.trim();
  if (s.length < 32 || s.length > 44) return false;
  let bytes = [0];
  for (const ch of s) {
    const idx = B58.indexOf(ch);
    if (idx === -1) return false;
    let carry = idx;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < s.length && s[leadingZeros] === "1") leadingZeros++;
  return bytes.length + leadingZeros === 32 || (bytes.length === 1 && bytes[0] === 0 && leadingZeros === 32);
}

export function shortAddress(address) {
  if (!address || address.length <= 12) return address || "";
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}
