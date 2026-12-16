// "Stay unlocked": caches the unwrapped vault key in chrome.storage.session.
//
// chrome.storage.session lives in RAM only (never written to disk), is cleared when the
// browser closes, and is restricted to trusted extension contexts (see storage.js), so
// content scripts cannot read it. A session is bound to one vault (vaultId) and
// expires a fixed time after unlock. It is not extended by use. The master password,
// PRF output and derived KEKs are never cached; only the vault key is.
//
// Pure module: takes a storage area and a clock so it can be unit-tested in Node.
import { toB64, fromB64, wipe } from "./bytes.js";

export const SESSION_STORAGE_KEY = "lv1.session";
export const SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour

const subtle = globalThis.crypto.subtle;

/** Cache an (extractable) vault key for `ttlMs`. Returns the session info. */
export async function startSession(area, record, vaultKey, { ttlMs = SESSION_TTL_MS, now = Date.now } = {}) {
  if (!vaultKey.extractable) throw new Error("vault key must be extractable to start a session");
  const raw = new Uint8Array(await subtle.exportKey("raw", vaultKey));
  const createdAt = now();
  const info = { vaultId: record.vaultId, createdAt, expiresAt: createdAt + ttlMs };
  try {
    await area.set(SESSION_STORAGE_KEY, { ...info, key: toB64(raw) });
  } finally {
    wipe(raw);
  }
  return info;
}

/** Session metadata without the key, or null if there is no live session. */
export async function sessionInfo(area, { now = Date.now } = {}) {
  const s = await area.get(SESSION_STORAGE_KEY);
  if (!s) return null;
  if (typeof s.expiresAt !== "number" || s.expiresAt <= now()) {
    await area.remove(SESSION_STORAGE_KEY);
    return null;
  }
  return { vaultId: s.vaultId, createdAt: s.createdAt, expiresAt: s.expiresAt };
}

/**
 * The cached vault key for this vault, or null if locked. Expired sessions and sessions
 * for another vault are removed. Callers must still verify the key (openEntries) and
 * call endSession() if that fails.
 */
export async function resumeSession(area, record, { extractable = false, now = Date.now } = {}) {
  const info = await sessionInfo(area, { now });
  if (!info) return null;
  if (!record || info.vaultId !== record.vaultId) {
    await area.remove(SESSION_STORAGE_KEY);
    return null;
  }
  const { key } = await area.get(SESSION_STORAGE_KEY);
  const raw = fromB64(key);
  try {
    return await subtle.importKey("raw", raw, { name: "AES-GCM", length: 256 }, extractable, ["encrypt", "decrypt"]);
  } catch {
    await area.remove(SESSION_STORAGE_KEY);
    return null;
  } finally {
    wipe(raw);
  }
}

export async function endSession(area) {
  await area.remove(SESSION_STORAGE_KEY);
}
