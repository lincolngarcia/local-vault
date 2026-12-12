// Cryptographic primitives, all from the browser's WebCrypto (no third-party crypto).
//
//   vault key        : random AES-256-GCM key, generated once per vault
//   vault data       : AES-256-GCM(vault key, JSON of all entries), random 96-bit IV
//   password slot    : PBKDF2-HMAC-SHA-256(master password, 16-byte random salt) -> AES-256-GCM KEK
//   WebAuthn slot    : HKDF-SHA-256(PRF output, separate 32-byte salt, slot-specific info) -> AES-256-GCM KEK
//   key wrapping     : AES-256-GCM(KEK, raw vault key), with the slot's metadata as associated data
//
// All context strings use the fixed internal id "lv1" so renaming the product does not
// break existing vaults.
import { utf8, utf8dec, randomBytes, toB64, fromB64 } from "./bytes.js";

export const CONTEXT_ID = "lv1";
// OWASP's 2023 recommendation for PBKDF2-HMAC-SHA256. WebCrypto has no Argon2/scrypt.
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PBKDF2_ITERATIONS = 100_000;
export const HKDF_INFO_WEBAUTHN = `${CONTEXT_ID}/webauthn-prf/vault-key-wrap`;

const subtle = globalThis.crypto.subtle;
const AES = { name: "AES-GCM", length: 256 };

/** Fresh random vault key. Extractable only so it can be wrapped into key slots. */
export function generateVaultKey() {
  return subtle.generateKey(AES, true, ["encrypt", "decrypt"]);
}

/** Master password -> key-encryption key. NFC-normalized so the same password typed on
 *  different keyboards/OSes derives the same key. */
export async function derivePasswordKek(password, salt, iterations) {
  if (typeof password !== "string" || password.length === 0) throw new Error("empty password");
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS) {
    throw new Error("PBKDF2 iteration count below minimum");
  }
  const base = await subtle.importKey("raw", utf8.encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base, AES, false, ["wrapKey", "unwrapKey"],
  );
}

/** WebAuthn PRF output (32 bytes from the authenticator) -> key-encryption key. */
export async function derivePrfKek(prfOutput, hkdfSalt) {
  const ikm = prfOutput instanceof Uint8Array ? prfOutput : new Uint8Array(prfOutput);
  if (ikm.length < 32) throw new Error("PRF output too short");
  const base = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: hkdfSalt, info: utf8.encode(HKDF_INFO_WEBAUTHN) },
    base, AES, false, ["wrapKey", "unwrapKey"],
  );
}

export async function wrapVaultKey(vaultKey, kek, aad) {
  const iv = randomBytes(12);
  const wrapped = await subtle.wrapKey("raw", vaultKey, kek, { name: "AES-GCM", iv, additionalData: utf8.encode(aad) });
  return { iv: toB64(iv), wrapped: toB64(wrapped) };
}

/**
 * Unwrap the vault key. Throws if the KEK is wrong or the slot was tampered with
 * (AES-GCM authentication failure). `extractable` is true only on the options page,
 * which needs to re-wrap the key when adding/changing a slot; the popup uses false.
 */
export async function unwrapVaultKey({ iv, wrapped }, kek, aad, extractable = false) {
  return subtle.unwrapKey(
    "raw", fromB64(wrapped), kek,
    { name: "AES-GCM", iv: fromB64(iv), additionalData: utf8.encode(aad) },
    AES, extractable, ["encrypt", "decrypt"],
  );
}

export async function encryptJson(key, value, aad) {
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(aad) }, key, utf8.encode(JSON.stringify(value)));
  return { iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJson(key, { iv, ct }, aad) {
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv), additionalData: utf8.encode(aad) }, key, fromB64(ct));
  return JSON.parse(utf8dec.decode(pt));
}

export async function sha256B64(...parts) {
  const chunks = parts.map((p) => (typeof p === "string" ? utf8.encode(p) : p));
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new Uint8Array(len);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return toB64(await subtle.digest("SHA-256", buf));
}
