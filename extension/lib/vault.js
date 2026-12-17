// Vault model: one random vault key, one AES-GCM-encrypted blob holding every saved
// account, and independent key slots that each wrap that same vault key.
//
// Stored record (JSON in chrome.storage.local under VAULT_STORAGE_KEY):
// {
//   format: 1,
//   vaultId: b64(16 random bytes),
//   index: {                         // non-secret account index, so the popup can list
//     tagSalt: b64(16),              //   accounts for the current origin before unlock
//     entries: [{ id, tag, label }]  //   tag = SHA-256(tagSalt || 0x00 || origin)
//   },
//   slots: {
//     password: { kdf: "PBKDF2-SHA-256", iterations, salt, iv, wrapped },
//     webauthn: { credentialId, prfSalt, hkdfSalt, iv, wrapped, ... }   (optional)
//   },
//   settings: { stayUnlocked }       // optional, non-secret; authenticated like the index
//   data: { iv, ct }                 // AES-256-GCM(vault key, {entries:[...]})
// }
//
// The index is authenticated: its canonical form is part of the AES-GCM associated data
// of `data`, so any edit to the index (for example, moving an entry to another origin's tag)
// makes the vault fail to decrypt after unlock. The fill path also re-checks the decrypted
// entry's origin against the tab, so a tampered index can never redirect a password.
import { randomBytes, toB64, fromB64 } from "./bytes.js";
import {
  CONTEXT_ID, PBKDF2_ITERATIONS, generateVaultKey, derivePasswordKek, derivePrfKek,
  wrapVaultKey, unwrapVaultKey, encryptJson, decryptJson, sha256B64,
} from "./crypto.js";
import { toWebOrigin, candidateOrigins, originMatch } from "./origin.js";
import { VAULT_STORAGE_KEY } from "./storage.js";

export const FORMAT = 1;

export class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

// ---- associated-data strings (bind ciphertexts to their role and vault) ----

const passwordSlotAad = (vaultId, iterations) => `${CONTEXT_ID}|slot|password|${vaultId}|pbkdf2-sha256|${iterations}`;
const webauthnSlotAad = (vaultId, credentialId) => `${CONTEXT_ID}|slot|webauthn-prf|${vaultId}|${credentialId}`;
// Settings are appended only when present, so vaults created before settings existed still
// decrypt. Once written, removing or editing them changes the AAD and fails authentication.
const settingsAad = (record) => (record.settings ? `|settings|${JSON.stringify([["stayUnlocked", record.settings.stayUnlocked === true]])}` : "");
const dataAad = (record) =>
  `${CONTEXT_ID}|data|${record.vaultId}|${JSON.stringify([record.index.tagSalt, record.index.entries.map((e) => [e.id, e.tag, e.label])])}${settingsAad(record)}`;

// ---- loading / validation ----

export async function loadRecord(area) {
  const record = await area.get(VAULT_STORAGE_KEY);
  if (record === undefined) return null;
  if (!record || record.format !== FORMAT || typeof record.vaultId !== "string" || !record.slots?.password || !record.data || !Array.isArray(record.index?.entries)) {
    throw new VaultError("bad-format", "Stored vault is not in a recognized format.");
  }
  if (record.settings !== undefined && (typeof record.settings !== "object" || record.settings === null)) {
    throw new VaultError("bad-format", "Stored vault settings are not in a recognized format.");
  }
  return record;
}

async function originTag(tagSalt, origin) {
  return sha256B64(fromB64(tagSalt), new Uint8Array([0]), origin);
}

/**
 * Accounts that may be offered on this page, from the index (no unlock needed): exact-origin
 * matches first, then accounts saved for a parent domain (same scheme and port). Each result
 * is { id, label, match: "exact"|"subdomain", savedOrigin }. `savedOrigin` comes from the page's
 * own candidate list, so it reveals nothing beyond the hash match.
 */
export async function matchingAccounts(record, origin) {
  const out = [];
  for (const c of candidateOrigins(origin)) {
    const tag = await originTag(record.index.tagSalt, c.origin);
    for (const e of record.index.entries) {
      if (e.tag === tag) out.push({ id: e.id, label: e.label, match: c.match, savedOrigin: c.origin });
    }
  }
  return out;
}

// ---- settings ----

export const DEFAULT_SETTINGS = Object.freeze({ stayUnlocked: true });

/** Settings with defaults applied. Only trustworthy after the vault has decrypted (AAD). */
export function getSettings(record) {
  return { stayUnlocked: typeof record.settings?.stayUnlocked === "boolean" ? record.settings.stayUnlocked : DEFAULT_SETTINGS.stayUnlocked };
}

/** Change settings (requires the unlocked vault key, since they are authenticated with the data). */
export async function updateSettings(area, record, vaultKey, patch) {
  const entries = await openEntries(record, vaultKey);
  const next = { ...getSettings(record) };
  if ("stayUnlocked" in patch) next.stayUnlocked = patch.stayUnlocked === true;
  record.settings = next;
  return saveEntries(area, record, vaultKey, entries);
}

// ---- entries ----

function newId() {
  return toB64(randomBytes(12)).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);
}

/** Validate and normalize an entry from the options form or demo data. */
export function normalizeEntry(input, existingCount = 0) {
  const origin = toWebOrigin(input.origin);
  if (!origin) throw new VaultError("bad-entry", "Origin must be an http(s) URL, e.g. https://example.com");
  const username = String(input.username ?? "");
  const password = String(input.password ?? "");
  if (!password) throw new VaultError("bad-entry", "Password is required.");
  const label = String(input.label ?? "").trim().slice(0, 60) || `Account ${existingCount + 1}`;
  const entry = { id: input.id || newId(), origin, label, username, password, updatedAt: new Date().toISOString() };
  const fields = sanitizeFields(input.fields);
  if (fields) entry.fields = fields;
  return entry;
}

/**
 * Remembered login-field descriptors: { username: {id}|{name}, password: {id}|{name} }.
 * They come from the page, so they are length-limited and shape-checked; anything else → null.
 * Stored only inside the encrypted entry.
 */
export function sanitizeFields(f) {
  const one = (d) => {
    if (!d || typeof d !== "object") return null;
    if (typeof d.id === "string" && d.id.length > 0 && d.id.length <= 200) return { id: d.id };
    if (typeof d.name === "string" && d.name.length > 0 && d.name.length <= 200) return { name: d.name };
    return null;
  };
  const username = one(f?.username);
  const password = one(f?.password);
  return username && password ? { username, password } : null;
}

/**
 * Remember the fields an account was just filled into by the page heuristics: on its first
 * successful fill, or when its remembered fields no longer matched the page (they are replaced,
 * so stale fields heal on the next fill). No-op if nothing changed or the vault changed since
 * `record` was read.
 */
export async function rememberFields(area, record, vaultKey, entryId, fields) {
  const clean = sanitizeFields(fields);
  if (!clean) return false;
  const current = await loadRecord(area);
  if (!current || current.updatedAt !== record.updatedAt) return false;
  const entries = await openEntries(current, vaultKey);
  const entry = entries.find((e) => e.id === entryId);
  if (!entry || JSON.stringify(entry.fields ?? null) === JSON.stringify(clean)) return false;
  entry.fields = clean;
  await saveEntries(area, current, vaultKey, entries);
  return true;
}

/** Re-encrypt all entries and rebuild the authenticated index. Mutates and returns record. */
async function sealEntries(record, vaultKey, entries) {
  const index = { tagSalt: record.index?.tagSalt ?? toB64(randomBytes(16)), entries: [] };
  for (const e of entries) index.entries.push({ id: e.id, tag: await originTag(index.tagSalt, e.origin), label: e.label });
  record.index = index;
  record.data = await encryptJson(vaultKey, { entries }, dataAad(record));
  record.updatedAt = new Date().toISOString();
  return record;
}

export async function openEntries(record, vaultKey) {
  try {
    const { entries } = await decryptJson(vaultKey, record.data, dataAad(record));
    return entries;
  } catch {
    throw new VaultError("tampered", "Vault data or account index failed authentication (corrupted or modified).");
  }
}

export async function saveEntries(area, record, vaultKey, entries) {
  await sealEntries(record, vaultKey, entries);
  await area.set(VAULT_STORAGE_KEY, record);
  return record;
}

// ---- creation and key slots ----

async function makePasswordSlot(vaultId, vaultKey, password, iterations) {
  const salt = randomBytes(16);
  const kek = await derivePasswordKek(password, salt, iterations);
  const w = await wrapVaultKey(vaultKey, kek, passwordSlotAad(vaultId, iterations));
  return { kdf: "PBKDF2-SHA-256", iterations, salt: toB64(salt), ...w };
}

export const MIN_MASTER_PASSWORD_LENGTH = 12;

function checkMasterPassword(pw) {
  if (typeof pw !== "string" || [...pw].length < MIN_MASTER_PASSWORD_LENGTH) {
    throw new VaultError("weak-password", `Master password must be at least ${MIN_MASTER_PASSWORD_LENGTH} characters.`);
  }
}

export async function createVault(area, masterPassword, { iterations = PBKDF2_ITERATIONS } = {}) {
  checkMasterPassword(masterPassword);
  if ((await area.get(VAULT_STORAGE_KEY)) !== undefined) throw new VaultError("exists", "A vault already exists.");
  const vaultKey = await generateVaultKey();
  const record = { format: FORMAT, vaultId: toB64(randomBytes(16)), createdAt: new Date().toISOString(), index: { tagSalt: toB64(randomBytes(16)), entries: [] }, slots: {} };
  record.slots.password = await makePasswordSlot(record.vaultId, vaultKey, masterPassword, iterations);
  await saveEntries(area, record, vaultKey, []);
  return { record, vaultKey };
}

export async function unlockWithPassword(record, password, { extractable = false } = {}) {
  const s = record.slots.password;
  let kek;
  try {
    kek = await derivePasswordKek(password, fromB64(s.salt), s.iterations);
  } catch (e) {
    throw new VaultError("bad-slot", e.message);
  }
  try {
    return await unwrapVaultKey(s, kek, passwordSlotAad(record.vaultId, s.iterations), extractable);
  } catch {
    throw new VaultError("wrong-password", "Wrong master password.");
  }
}

export async function changeMasterPassword(area, record, vaultKey, newPassword, { iterations = PBKDF2_ITERATIONS } = {}) {
  checkMasterPassword(newPassword);
  record.slots.password = await makePasswordSlot(record.vaultId, vaultKey, newPassword, iterations);
  await area.set(VAULT_STORAGE_KEY, record);
  return record;
}

/**
 * Add (or replace) the WebAuthn key slot. `prfSalt` is the PRF evaluation input sent to
 * the authenticator; `hkdfSalt` is a separate random salt for the HKDF step; the HKDF
 * info string and AAD give the slot its own context.
 */
export async function addWebAuthnSlot(area, record, vaultKey, { credentialId, prfSalt, prfOutput, transports = [], authenticatorHint = "" }) {
  const hkdfSalt = randomBytes(32);
  const kek = await derivePrfKek(prfOutput, hkdfSalt);
  const w = await wrapVaultKey(vaultKey, kek, webauthnSlotAad(record.vaultId, credentialId));
  record.slots.webauthn = {
    kdf: "WebAuthn-PRF+HKDF-SHA-256", credentialId, prfSalt: toB64(prfSalt), hkdfSalt: toB64(hkdfSalt),
    transports, authenticatorHint, createdAt: new Date().toISOString(), ...w,
  };
  await area.set(VAULT_STORAGE_KEY, record);
  return record;
}

export async function unlockWithPrf(record, prfOutput, { extractable = false } = {}) {
  const s = record.slots.webauthn;
  if (!s) throw new VaultError("no-slot", "Device unlock is not set up.");
  const kek = await derivePrfKek(prfOutput, fromB64(s.hkdfSalt));
  try {
    return await unwrapVaultKey(s, kek, webauthnSlotAad(record.vaultId, s.credentialId), extractable);
  } catch {
    throw new VaultError("prf-mismatch", "Device verification did not produce the right key (different passkey or modified slot).");
  }
}

export async function removeWebAuthnSlot(area, record) {
  delete record.slots.webauthn;
  await area.set(VAULT_STORAGE_KEY, record);
  return record;
}

export async function deleteVault(area) {
  await area.remove(VAULT_STORAGE_KEY);
}

/**
 * After unlock: fetch the chosen entry and require that its *decrypted* origin matches the
 * tab: exactly, or as a parent domain with the same scheme and port. This is the authoritative
 * check; the pre-unlock index match is only for display.
 */
export async function entryForFill(record, vaultKey, entryId, tabOrigin) {
  const entries = await openEntries(record, vaultKey);
  const entry = entries.find((e) => e.id === entryId);
  if (!entry) throw new VaultError("no-entry", "Selected account is not in the vault.");
  const o = toWebOrigin(tabOrigin);
  if (!o || !originMatch(entry.origin, o)) {
    throw new VaultError("origin-mismatch", `Selected account belongs to ${entry.origin}, not ${o ?? "this page"}. Nothing was filled.`);
  }
  return entry;
}
