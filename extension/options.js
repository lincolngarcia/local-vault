// Options page: create the vault, manage accounts, enroll device unlock, change the
// master password. While unlocked, the vault key and decrypted entries live in this page's
// memory. With the "Stay unlocked" setting on, the vault key is also cached in RAM-only chrome.storage.session
// for 1 hour (lib/session.js), shared with the popup. Otherwise the page locks after 5 idle
// minutes. Lock, closing the tab, and session expiry all drop the page's copy.
import { applyBrand } from "./lib/brand.js";
import { chromeLocalArea, chromeSessionArea, VAULT_STORAGE_KEY } from "./lib/storage.js";
import { startSession as startSharedSession, resumeSession, sessionInfo, endSession, SESSION_STORAGE_KEY } from "./lib/session.js";
import {
  loadRecord, createVault, unlockWithPassword, unlockWithPrf, openEntries, saveEntries, normalizeEntry,
  addWebAuthnSlot, removeWebAuthnSlot, changeMasterPassword, deleteVault, VaultError, MIN_MASTER_PASSWORD_LENGTH,
  getSettings, updateSettings,
} from "./lib/vault.js";
import { PBKDF2_ITERATIONS } from "./lib/crypto.js";
import { prfAvailability, enrollPrfCredential, evaluatePrf, DeviceUnlockError } from "./lib/webauthn.js";
import { requestSiteAccess, pruneSiteAccess, grantedSitePatterns } from "./lib/site-access.js";
import { wipe } from "./lib/bytes.js";

const $ = (id) => document.getElementById(id);
const area = chromeLocalArea();
const sessionArea = chromeSessionArea();
const IDLE_LOCK_MS = 5 * 60 * 1000;

/** In-memory unlocked session; null when locked. */
let session = null; // { record, vaultKey (extractable), entries, expiresAt|null }
let pageTimer = null;
let prf = { available: false };
let deviceAbort = null; // AbortController for a pending device prompt
let passwordChosen = false; // the user started on the master password: no automatic device prompt

function msg(kind, text) {
  $("msg").className = `msg ${kind}`;
  $("msg").textContent = text;
}
const errText = (e) => (e instanceof VaultError || e instanceof DeviceUnlockError ? e.message : `Unexpected error: ${e?.message ?? e}`);

const canonical = (v) => JSON.stringify(v, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);

/** Shared session: lock at its fixed expiry. Page-only unlock: lock after 5 idle minutes. */
function armTimer() {
  clearTimeout(pageTimer);
  if (!session) return;
  if (session.expiresAt) {
    pageTimer = setTimeout(() => { lock({ endShared: true }); msg("info", "Locked: the 1-hour session ended."); }, Math.max(0, session.expiresAt - Date.now()));
  } else {
    pageTimer = setTimeout(() => { lock(); msg("info", "Locked after 5 minutes of inactivity."); }, IDLE_LOCK_MS);
  }
}
function bumpIdle() {
  if (session && !session.expiresAt) armTimer();
}

function lock({ endShared = false } = {}) {
  if (endShared) endSession(sessionArea);
  session = null;
  clearTimeout(pageTimer);
  clearEntryForm();
  showDeleteConfirm(false);
  render();
}

async function render() {
  let record = null;
  try { record = await loadRecord(area); } catch (e) { msg("err", e.message); }
  $("setup").hidden = Boolean(record);
  $("locked").hidden = !record || Boolean(session);
  $("unlocked").hidden = !session;
  $("unlock-device").hidden = !record?.slots.webauthn;
  $("unlock-device").disabled = !prf.available;
  if (session) renderUnlocked();
  renderDiagnostics(record);
}

function renderUnlocked() {
  const { entries, record } = session;
  $("count").textContent = `(${entries.length})`;
  $("set-stay").checked = getSettings(record).stayUnlocked;
  $("session-until").textContent = session.expiresAt
    ? `Unlocked until ${new Date(session.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
    : "";
  const rows = entries
    .slice()
    .sort((a, b) => a.origin.localeCompare(b.origin) || a.label.localeCompare(b.label))
    .map((e) => {
      const tr = document.createElement("tr");
      const td = (text, cls) => { const c = document.createElement("td"); c.textContent = text; if (cls) c.className = cls; return c; };
      const actions = td("", "actions");
      const edit = Object.assign(document.createElement("button"), { type: "button", textContent: "Edit" });
      edit.addEventListener("click", () => fillEntryForm(e));
      const del = Object.assign(document.createElement("button"), { type: "button", textContent: "Delete", className: "danger" });
      del.addEventListener("click", () => deleteEntry(e.id));
      actions.append(edit, " ", del);
      tr.append(td(e.origin, "origin-cell"), td(e.label), td(e.username), actions);
      return tr;
    });
  $("rows").replaceChildren(...rows);

  const slot = record.slots.webauthn;
  $("device-status").textContent = slot
    ? `Set up on ${new Date(slot.createdAt).toLocaleString()}${slot.authenticatorHint ? ` (${slot.authenticatorHint} authenticator)` : ""}. Either the master password or this device can unlock the vault.`
    : prf.available
      ? "Not set up. You will be asked to create a passkey that supports PRF and to verify with a PIN or biometric."
      : `Unavailable: ${prf.reason}`;
  $("device-enroll").textContent = slot ? "Replace device unlock" : "Set up device unlock";
  $("device-enroll").disabled = !prf.available;
  $("device-test").hidden = !slot;
  $("device-remove").hidden = !slot;
}

async function renderDiagnostics(record) {
  const access = (await chrome.storage.session.get("lv1.storageAccess").catch(() => ({})))["lv1.storageAccess"];
  const items = [
    ["Extension ID / WebAuthn RP ID", chrome.runtime.id],
    ["Vault", record ? `format ${record.format}, ${record.index.entries.length} entries, slots: ${Object.keys(record.slots).join(", ")}` : "none"],
    ["Password KDF", record ? `${record.slots.password.kdf}, ${record.slots.password.iterations.toLocaleString()} iterations` : `PBKDF2-SHA-256, ${PBKDF2_ITERATIONS.toLocaleString()} iterations`],
    ["WebAuthn PRF (browser)", prf.available ? `available${prf.browserReportsPrf ? " (getClientCapabilities: extension:prf = true)" : " (not confirmed by getClientCapabilities)"}` : `unavailable: ${prf.reason}`],
    ["Platform authenticator", String(prf.platformAuthenticator ?? "unknown")],
    ["Storage access level", access ? Object.entries(access).map(([k, v]) => `${k}: ${v}`).join("; ") : "unknown"],
    ["Storage key", VAULT_STORAGE_KEY],
    ["Site access (badge)", (await grantedSitePatterns()).join(", ") || "none"],
  ];
  $("diag").replaceChildren(...items.flatMap(([k, v]) => [Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v })]));
}

/** Show the unlocked view. With `remember`, also start the shared 1-hour session. */
async function openVaultView(record, vaultKey, { remember = false, expiresAt = null } = {}) {
  const entries = await openEntries(record, vaultKey); // proves the key before caching it
  if (remember && !expiresAt) expiresAt = (await startSharedSession(sessionArea, record, vaultKey)).expiresAt;
  session = { record, vaultKey, entries, expiresAt };
  armTimer();
  await render();
}

async function persist(entries) {
  await saveEntries(area, session.record, session.vaultKey, entries);
  session.entries = entries;
  bumpIdle();
  renderUnlocked();
  renderDiagnostics(session.record);
}

// ---- entry form ----

/** Remembered login fields of the entry being edited (kept unless the user clicks Forget). */
let editingFields = null;
const describeField = (d) => (d?.id ? `#${d.id}` : d?.name ? `name="${d.name}"` : "?");

function showEditingFields() {
  $("entry-fields-row").hidden = !editingFields;
  if (editingFields) $("entry-fields").textContent = `${describeField(editingFields.username)} → ${describeField(editingFields.password)}`;
}

function clearEntryForm() {
  for (const id of ["entry-id", "entry-origin", "entry-label", "entry-username", "entry-password"]) $(id).value = "";
  $("entry-title").textContent = "Add account";
  editingFields = null;
  showEditingFields();
}

function fillEntryForm(e) {
  $("entry-id").value = e.id;
  $("entry-origin").value = e.origin;
  $("entry-label").value = e.label;
  $("entry-username").value = e.username;
  $("entry-password").value = e.password;
  $("entry-title").textContent = "Edit account";
  editingFields = e.fields ?? null;
  showEditingFields();
  $("entry-origin").focus();
}

/** Tell the user whether the toolbar badge will work for these sites. */
function reportSiteAccess(access, savedText) {
  access.then((granted) => {
    if (!granted) msg("warn", `${savedText} Site access was not granted, so the toolbar badge won't light up there. Filling still works from the toolbar icon.`);
  });
}

async function onSaveEntry(ev) {
  ev.preventDefault();
  try {
    const id = $("entry-id").value || undefined;
    const others = session.entries.filter((e) => e.id !== id);
    const entry = normalizeEntry({
      id, origin: $("entry-origin").value, label: $("entry-label").value,
      username: $("entry-username").value, password: $("entry-password").value,
      fields: editingFields,
    }, others.length);
    // Started before any await: Chrome only shows the prompt during the click's user gesture.
    const access = requestSiteAccess([entry.origin]);
    await persist([...others, entry]);
    await pruneSiteAccess(session.entries);
    clearEntryForm();
    msg("ok", `Saved account for ${entry.origin}.`);
    reportSiteAccess(access, `Saved account for ${entry.origin}.`);
  } catch (e) { msg("err", errText(e)); }
}

async function deleteEntry(id) {
  const e = session.entries.find((x) => x.id === id);
  if (!e || !confirm(`Delete "${e.label}" for ${e.origin}?`)) return;
  await persist(session.entries.filter((x) => x.id !== id));
  await pruneSiteAccess(session.entries); // drop site access no remaining account needs
  msg("ok", "Account deleted.");
}

// ---- settings ----

/** Turning "stay unlocked" on starts a session now; turning it off ends the live one. */
async function onToggleStay() {
  const on = $("set-stay").checked;
  try {
    await updateSettings(area, session.record, session.vaultKey, { stayUnlocked: on });
    if (on) {
      session.expiresAt = (await startSharedSession(sessionArea, session.record, session.vaultKey)).expiresAt;
    } else {
      session.expiresAt = null; // fall back to this page's 5-minute idle lock
      await endSession(sessionArea);
    }
    armTimer();
    renderUnlocked();
    renderDiagnostics(session.record);
    msg("ok", on ? "Stay unlocked is on: unlocked for the next hour." : "Stay unlocked is off. Each fill will ask to unlock.");
  } catch (e) {
    $("set-stay").checked = !on;
    msg("err", errText(e));
  }
}

// ---- setup / unlock ----

async function onSetup(ev) {
  ev.preventDefault();
  const pw = $("setup-pw").value;
  const pw2 = $("setup-pw2").value;
  $("setup-pw").value = $("setup-pw2").value = "";
  if (pw !== pw2) return msg("err", "The two passwords do not match.");
  try {
    msg("info", "Creating vault…");
    const { record, vaultKey } = await createVault(area, pw);
    await openVaultView(record, vaultKey);
    msg("ok", "Vault created and unlocked. Add accounts below. Device unlock can be set up too.");
  } catch (e) { msg("err", errText(e)); }
}

async function onUnlockPassword(ev) {
  ev.preventDefault();
  const pw = $("unlock-pw").value;
  $("unlock-pw").value = "";
  try {
    msg("info", "Unlocking…");
    const record = await loadRecord(area);
    await openVaultView(record, await unlockWithPassword(record, pw, { extractable: true }), { remember: getSettings(record).stayUnlocked });
    msg("", "");
  } catch (e) { msg("err", errText(e)); }
}

/** Stop a pending device prompt (for example, when the user starts typing the master password). */
function stopDevicePrompt() { deviceAbort?.abort(); }

/**
 * Unlock with the device slot. `auto` marks the attempt made when the page opens: if it does not
 * finish (cancelled, timed out, page not focused), the master password stays available without an
 * error banner.
 */
async function onUnlockDevice({ auto = false } = {}) {
  stopDevicePrompt();
  const ctl = new AbortController();
  deviceAbort = ctl;
  try {
    msg("info", "Waiting for device verification…");
    const record = await loadRecord(area);
    let out;
    try { out = await evaluatePrf(record.slots.webauthn, { signal: ctl.signal }); } finally { if (deviceAbort === ctl) deviceAbort = null; }
    let key;
    try { key = await unlockWithPrf(record, out, { extractable: true }); } finally { wipe(out); }
    await openVaultView(record, key, { remember: getSettings(record).stayUnlocked });
    msg("", "");
  } catch (e) {
    if (e instanceof DeviceUnlockError && e.code === "aborted") { if (!session) msg("", ""); return; }
    if (auto && e instanceof DeviceUnlockError && e.code === "cancelled") {
      msg("info", "Device verification did not finish. Use your master password, or click Unlock with device.");
      return;
    }
    msg("err", errText(e));
  }
}

// ---- device slot ----

async function onEnroll() {
  try {
    msg("info", "Follow the browser prompt: create a passkey, then verify with your PIN or biometric…");
    const r = await enrollPrfCredential();
    try {
      await addWebAuthnSlot(area, session.record, session.vaultKey, r);
      // Sanity check: the new slot must unwrap to the same vault key; otherwise roll back.
      try {
        await openEntries(session.record, await unlockWithPrf(session.record, r.prfOutput));
      } catch (e) {
        await removeWebAuthnSlot(area, session.record);
        throw e;
      }
    } finally { wipe(r.prfOutput); }
    bumpIdle();
    await render();
    msg("ok", "Device unlock is set up. Use “Test device unlock” to try it, or pick Device verification in the popup.");
  } catch (e) { msg("err", errText(e)); }
}

async function onTestDevice() {
  try {
    msg("info", "Waiting for device verification…");
    const out = await evaluatePrf(session.record.slots.webauthn);
    let key;
    try { key = await unlockWithPrf(session.record, out); } finally { wipe(out); }
    const n = (await openEntries(session.record, key)).length;
    msg("ok", `Device unlock works: it unwrapped the same vault key and decrypted ${n} account(s).`);
  } catch (e) { msg("err", errText(e)); }
}

async function onRemoveDevice() {
  if (!confirm("Remove device unlock? The master password will be the only way to unlock. (The passkey itself stays in your passkey manager. Delete it there if you want.)")) return;
  await removeWebAuthnSlot(area, session.record);
  await render();
  msg("ok", "Device unlock removed.");
}

async function onChangePassword(ev) {
  ev.preventDefault();
  const pw = $("change-pw").value;
  const pw2 = $("change-pw2").value;
  $("change-pw").value = $("change-pw2").value = "";
  if (pw !== pw2) return msg("err", "The two passwords do not match.");
  try {
    msg("info", "Re-wrapping vault key…");
    await changeMasterPassword(area, session.record, session.vaultKey, pw);
    bumpIdle();
    msg("ok", "Master password changed. The vault and device unlock were not re-encrypted. Only the password slot changed.");
  } catch (e) { msg("err", errText(e)); }
}

function showDeleteConfirm(show) {
  $("delete-form").hidden = !show;
  $("delete-vault").hidden = show;
  $("delete-pw").value = "";
  if (show) $("delete-pw").focus();
}

/**
 * Deleting requires the master password. It is validated by actually unwrapping the
 * vault key from the password slot (PBKDF2 -> AES-GCM unwrap, whose auth tag fails for any
 * other password). Nothing is compared against a stored hash, because there isn't one.
 */
async function onDeleteVault(ev) {
  ev.preventDefault();
  const pw = $("delete-pw").value;
  $("delete-pw").value = "";
  try {
    msg("info", "Checking master password…");
    const record = await loadRecord(area);
    if (!record) throw new VaultError("no-vault", "There is no vault to delete.");
    await unlockWithPassword(record, pw);
    await deleteVault(area);
    await endSession(sessionArea);
    await pruneSiteAccess([]);
    showDeleteConfirm(false);
    lock();
    msg("ok", "Vault deleted.");
  } catch (e) {
    msg("err", e instanceof VaultError && e.code === "wrong-password" ? "Wrong master password. The vault was not deleted." : errText(e));
    $("delete-pw").focus();
  }
}

async function init() {
  applyBrand(document, "manage vault");
  $("setup-pw").placeholder = `${MIN_MASTER_PASSWORD_LENGTH}+ characters`;
  $("setup-form").addEventListener("submit", onSetup);
  $("unlock-form").addEventListener("submit", (ev) => { passwordChosen = true; stopDevicePrompt(); onUnlockPassword(ev); });
  $("unlock-pw").addEventListener("input", () => { passwordChosen = true; stopDevicePrompt(); });
  $("unlock-device").addEventListener("click", () => onUnlockDevice());
  $("entry-form").addEventListener("submit", onSaveEntry);
  $("entry-forget-fields").addEventListener("click", () => { editingFields = null; showEditingFields(); msg("info", "Remembered fields will be forgotten when you save."); });
  $("device-enroll").addEventListener("click", onEnroll);
  $("device-test").addEventListener("click", onTestDevice);
  $("device-remove").addEventListener("click", onRemoveDevice);
  $("change-form").addEventListener("submit", onChangePassword);
  $("set-stay").addEventListener("change", onToggleStay);
  $("delete-vault").addEventListener("click", () => showDeleteConfirm(true));
  $("delete-cancel").addEventListener("click", () => showDeleteConfirm(false));
  $("delete-form").addEventListener("submit", onDeleteVault);
  for (const t of ["pointerdown", "keydown"]) document.addEventListener(t, bumpIdle, { passive: true });
  // Another extension page (or a reset) changed the vault: re-lock to avoid acting on stale state.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    // The shared session ended elsewhere (popup Lock, expiry alarm, another tab).
    if (areaName === "session" && SESSION_STORAGE_KEY in changes && !changes[SESSION_STORAGE_KEY].newValue && session?.expiresAt) {
      lock();
      msg("info", "Locked: the session was ended.");
      return;
    }
    // Our own saves mutate session.record before writing it, so they compare equal here
    // (key order is not preserved by chrome.storage, hence the canonical form).
    if (areaName === "local" && VAULT_STORAGE_KEY in changes && session &&
        canonical(changes[VAULT_STORAGE_KEY].newValue) !== canonical(session.record)) {
      lock();
      msg("warn", "The vault was changed elsewhere and has been locked here.");
    }
  });
  prf = await prfAvailability();
  await resumeIfUnlocked();
  await render();
  // Device unlock set up and supported, and still locked: ask for it right away.
  if (!session && prf.available && !passwordChosen) {
    const record = await loadRecord(area).catch(() => null);
    if (record?.slots.webauthn && !session && !passwordChosen) onUnlockDevice({ auto: true });
  }
}

/** Pick up a live "stay unlocked" session started here or in the popup. */
async function resumeIfUnlocked() {
  try {
    const record = await loadRecord(area);
    const info = await sessionInfo(sessionArea);
    if (!record || !info) return;
    const key = await resumeSession(sessionArea, record, { extractable: true });
    if (!key) return;
    try {
      await openVaultView(record, key, { expiresAt: info.expiresAt });
    } catch {
      await endSession(sessionArea); // cached key no longer opens the vault
      session = null;
    }
  } catch { /* stay locked */ }
}

init();
