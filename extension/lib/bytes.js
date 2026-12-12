// Small byte/encoding helpers shared by the crypto and WebAuthn modules.

export const utf8 = new TextEncoder();
export const utf8dec = new TextDecoder("utf-8", { fatal: true });

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Standard base64 (with padding) for storage. */
export function toB64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(b64) {
  if (typeof b64 !== "string") throw new TypeError("expected base64 string");
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function concatBytes(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

/** Best-effort zeroing of a byte buffer we own (JS strings cannot be wiped). */
export function wipe(bytes) {
  if (bytes instanceof Uint8Array) bytes.fill(0);
  else if (bytes instanceof ArrayBuffer) new Uint8Array(bytes).fill(0);
}
