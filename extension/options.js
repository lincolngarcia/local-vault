// Options page: create the vault, manage accounts, enroll device unlock, change the
// master password. While unlocked, the vault key and decrypted entries live only in
// this page's memory. They are dropped on Lock, after 5 idle minutes, and when the tab closes.
import { applyBrand } from "./lib/brand.js";
import { chromeLocalArea, VAULT_STORAGE_KEY } from "./lib/storage.js";
import {
  loadRecord, createVault, unlockWithPassword, unlockWithPrf, openEntries, saveEntries, normalizeEntry,
  addWebAuthnSlot, removeWebAuthnSlot, changeMasterPassword, deleteVault, VaultError, MIN_MASTER_PASSWORD_LENGTH,
} from "./lib/vault.js";
import { PBKDF2_ITERATIONS } from "./lib/crypto.js";
import { prfAvailability, enrollPrfCredential, evaluatePrf, DeviceUnlockError } from "./lib/webauthn.js";
import { DEMO_ENTRIES } from "./lib/demo-entries.js";
import { wipe } from "./lib/bytes.js";

const $ = (id) => document.getElementById(id);
const area = chromeLocalArea();
const IDLE_LOCK_MS = 5 * 60 * 1000;

/** In-memory unlocked session; null when locked. */
let session = null; // { record, vaultKey (extractable), entries }
let idleTimer = null;
let prf = { available: false };

function msg(kind, text) {
  $("msg").className = `msg ${kind}`;
  $("msg").textContent = text;
}
const errText = (e) => (e instanceof VaultError || e instanceof DeviceUnlockError ? e.message : `Unexpected error: ${e?.message ?? e}`);

const canonical = (v) => JSON.stringify(v, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);

function bumpIdle() {
  clearTimeout(idleTimer);
  if (session) idleTimer = setTimeout(() => { lock(); msg("info", "Locked after 5 minutes of inactivity."); }, IDLE_LOCK_MS);
}

function lock() {
  session = null;
  clearTimeout(idleTimer);
  clearEntryForm();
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
  ];
  $("diag").replaceChildren(...items.flatMap(([k, v]) => [Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v })]));
}

async function startSession(record, vaultKey) {
  const entries = await openEntries(record, vaultKey);
  session = { record, vaultKey, entries };
  bumpIdle();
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

function clearEntryForm() {
  for (const id of ["entry-id", "entry-origin", "entry-label", "entry-username", "entry-password"]) $(id).value = "";
  $("entry-title").textContent = "Add account";
}

function fillEntryForm(e) {
  $("entry-id").value = e.id;
  $("entry-origin").value = e.origin;
  $("entry-label").value = e.label;
  $("entry-username").value = e.username;
  $("entry-password").value = e.password;
  $("entry-title").textContent = "Edit account";
  $("entry-origin").focus();
}

async function onSaveEntry(ev) {
  ev.preventDefault();
  try {
    const id = $("entry-id").value || undefined;
    const others = session.entries.filter((e) => e.id !== id);
    const entry = normalizeEntry({
      id, origin: $("entry-origin").value, label: $("entry-label").value,
      username: $("entry-username").value, password: $("entry-password").value,
    }, others.length);
    await persist([...others, entry]);
    clearEntryForm();
    msg("ok", `Saved account for ${entry.origin}.`);
  } catch (e) { msg("err", errText(e)); }
}

async function deleteEntry(id) {
  const e = session.entries.find((x) => x.id === id);
  if (!e || !confirm(`Delete "${e.label}" for ${e.origin}?`)) return;
  await persist(session.entries.filter((x) => x.id !== id));
  msg("ok", "Account deleted.");
}

async function onLoadDemo() {
  const have = new Set(session.entries.map((e) => `${e.origin} ${e.username}`));
  const add = DEMO_ENTRIES.filter((d) => !have.has(`${d.origin} ${d.username}`));
  const entries = [...session.entries];
  for (const d of add) entries.push(normalizeEntry(d, entries.length));
  await persist(entries);
  msg("ok", add.length ? `Added ${add.length} synthetic demo account(s). Run demo/serve.sh and open http://localhost:8465/` : "Demo accounts are already present.");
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
    await startSession(record, vaultKey);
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
    await startSession(record, await unlockWithPassword(record, pw, { extractable: true }));
    msg("ok", "Unlocked with master password.");
  } catch (e) { msg("err", errText(e)); }
}

async function onUnlockDevice() {
  try {
    msg("info", "Waiting for device verification…");
    const record = await loadRecord(area);
    const out = await evaluatePrf(record.slots.webauthn);
    let key;
    try { key = await unlockWithPrf(record, out, { extractable: true }); } finally { wipe(out); }
    await startSession(record, key);
    msg("ok", "Unlocked with device verification.");
  } catch (e) { msg("err", errText(e)); }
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

async function onDeleteVault() {
  const answer = prompt('This cannot be undone. Type DELETE to remove the vault from this browser.');
  if (answer !== "DELETE") return;
  await deleteVault(area);
  lock();
  msg("ok", "Vault deleted.");
}

async function init() {
  applyBrand(document, "manage vault");
  $("setup-pw").placeholder = `${MIN_MASTER_PASSWORD_LENGTH}+ characters`;
  $("setup-form").addEventListener("submit", onSetup);
  $("unlock-form").addEventListener("submit", onUnlockPassword);
  $("unlock-device").addEventListener("click", onUnlockDevice);
  $("entry-form").addEventListener("submit", onSaveEntry);
  $("entry-cancel").addEventListener("click", clearEntryForm);
  $("load-demo").addEventListener("click", onLoadDemo);
  $("lock").addEventListener("click", () => { lock(); msg("info", "Locked."); });
  $("device-enroll").addEventListener("click", onEnroll);
  $("device-test").addEventListener("click", onTestDevice);
  $("device-remove").addEventListener("click", onRemoveDevice);
  $("change-form").addEventListener("submit", onChangePassword);
  $("delete-vault").addEventListener("click", onDeleteVault);
  for (const t of ["pointerdown", "keydown"]) document.addEventListener(t, bumpIdle, { passive: true });
  // Another extension page (or a reset) changed the vault: re-lock to avoid acting on stale state.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    // Our own saves mutate session.record before writing it, so they compare equal here
    // (key order is not preserved by chrome.storage, hence the canonical form).
    if (areaName === "local" && VAULT_STORAGE_KEY in changes && session &&
        canonical(changes[VAULT_STORAGE_KEY].newValue) !== canonical(session.record)) {
      lock();
      msg("warn", "The vault was changed elsewhere and has been locked here.");
    }
  });
  prf = await prfAvailability();
  await render();
}

init();
