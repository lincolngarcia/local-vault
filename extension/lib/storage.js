// Storage adapters. The vault record (ciphertext + key-slot metadata only) is the
// single value stored under VAULT_STORAGE_KEY in chrome.storage.local. Chrome does not
// encrypt chrome.storage.local on disk, so everything sensitive is encrypted before it
// reaches these functions.

export const VAULT_STORAGE_KEY = "lv1.vault";

export function chromeLocalArea() {
  const area = chrome.storage.local;
  return {
    async get(key) { return (await area.get(key))[key]; },
    set(key, value) { return area.set({ [key]: value }); },
    remove(key) { return area.remove(key); },
  };
}

/** chrome.storage.session: RAM-only, cleared on browser exit. Used for "stay unlocked". */
export function chromeSessionArea() {
  const area = chrome.storage.session;
  return {
    async get(key) { return (await area.get(key))[key]; },
    set(key, value) { return area.set({ [key]: value }); },
    remove(key) { return area.remove(key); },
  };
}

/** In-memory area for unit tests. Deep-copies like chrome.storage does (JSON round trip). */
export function memoryArea() {
  const m = new Map();
  return {
    async get(key) { return m.has(key) ? JSON.parse(m.get(key)) : undefined; },
    async set(key, value) { m.set(key, JSON.stringify(value)); },
    async remove(key) { m.delete(key); },
    _raw: m,
  };
}

/**
 * Restrict storage areas to trusted extension contexts (extension pages and the
 * service worker, not content scripts). Chrome documents setAccessLevel for
 * storage.session; support on storage.local varies by version, so each call is
 * feature-detected and the outcome reported rather than assumed.
 */
export async function restrictStorageToTrustedContexts() {
  const report = {};
  for (const name of ["local", "session"]) {
    const area = chrome.storage?.[name];
    if (typeof area?.setAccessLevel !== "function") { report[name] = "unsupported"; continue; }
    try {
      await area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      report[name] = "trusted-only";
    } catch (e) {
      report[name] = `failed: ${e?.message ?? e}`;
    }
  }
  return report;
}
