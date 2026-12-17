// Toolbar popup: pick account + unlock method, then ONE button does
// unlock -> fill -> submit on the active tab. Nothing happens until the user clicks.
//
// Secrets handled here (master password, PRF output, decrypted entry) exist only in local
// variables for the duration of one click and are never stored or logged. If the vault's
// "Stay unlocked" setting is on (options page), the vault key (only) is cached in RAM-only
// chrome.storage.session for 1 hour (lib/session.js).
// The decrypted password leaves the extension only as an argument to the injected
// fill function, which places it into the page's login form.
import { applyBrand } from "./lib/brand.js";
import { chromeLocalArea, chromeSessionArea } from "./lib/storage.js";
import { loadRecord, matchingAccounts, unlockWithPassword, unlockWithPrf, entryForFill, getSettings, rememberFields, VaultError } from "./lib/vault.js";
import { startSession, resumeSession, sessionInfo, endSession } from "./lib/session.js";
import { toWebOrigin } from "./lib/origin.js";
import { prfAvailability, evaluatePrf, DeviceUnlockError } from "./lib/webauthn.js";
import { loginFormAction } from "./lib/page-actions.js";
import { wipe } from "./lib/bytes.js";

const $ = (id) => document.getElementById(id);
const area = chromeLocalArea();
const sessionArea = chromeSessionArea();

let tab = null;
let deviceAbort = null; // AbortController for a pending device prompt
let origin = null;
let pageReady = false;
let deviceReady = false;
let session = null; // { expiresAt } while a "stay unlocked" session is live

function setMsg(el, kind, text) {
  el.className = `msg ${kind}`;
  el.textContent = text;
}
const status = (kind, text) => setMsg($("status"), kind, text);

function selectedMethod() {
  return document.querySelector('input[name="method"]:checked').value;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** Switch the form between "locked" (choose a method) and "unlocked" (just fill). */
function showSession(info) {
  session = info;
  $("session-row").hidden = !info;
  if (info) $("session-text").textContent = `Unlocked until ${timeFmt.format(info.expiresAt)}`;
  $("method-set").hidden = Boolean(info);
  $("go").textContent = info ? "Fill & sign in" : "Unlock, fill & sign in";
  refreshControls();
}

function refreshControls() {
  const method = selectedMethod();
  $("master-row").hidden = Boolean(session) || method !== "password";
  const haveAccount = Boolean($("account").value);
  const methodOk = Boolean(session) || method === "password" || deviceReady;
  $("go").disabled = !(pageReady && haveAccount && methodOk);
}

async function runOnPage(req) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] }, // top-level frame only
      func: loginFormAction,
      args: [req],
    });
    return res?.result ?? { status: "error", message: "No result from page." };
  } catch (e) {
    return { status: "no-access", message: "The extension cannot access this page (try reloading it, then click the toolbar button again)." };
  }
}

async function getTargetTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

async function init() {
  applyBrand(document);
  $("open-options").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  // Changing the method or account while a device prompt is pending stops that prompt.
  const onChoice = () => { deviceAbort?.abort(); refreshControls(); };
  for (const r of document.querySelectorAll('input[name="method"]')) r.addEventListener("change", onChoice);
  $("account").addEventListener("change", onChoice);
  $("unlock-form").addEventListener("submit", onGo);
  $("session-lock").addEventListener("click", async (e) => {
    e.preventDefault();
    await endSession(sessionArea);
    showSession(null);
    status("info", "Locked.");
  });

  tab = await getTargetTab().catch(() => null);
  origin = toWebOrigin(tab?.url ?? "");
  $("origin").textContent = origin ?? "(not a web page)";
  if (!tab || !origin) return setMsg($("page-msg"), "warn", "Open a website's login page, then click the toolbar button.");

  let record;
  try {
    record = await loadRecord(area);
  } catch (e) {
    return setMsg($("page-msg"), "err", e.message);
  }
  if (!record) return setMsg($("page-msg"), "info", "No vault yet. Use “Manage vault” to create one.");

  // Accounts from the index (labels only; no unlock needed): exact-origin matches first,
  // then accounts saved for a parent domain. Only a single EXACT match is preselected.
  const accounts = await matchingAccounts(record, origin);
  const exact = accounts.filter((a) => a.match === "exact");
  const viaParent = accounts.filter((a) => a.match === "subdomain");
  const sel = $("account");
  sel.replaceChildren();
  if (accounts.length === 0) {
    $("account-row").hidden = true;
    setMsg($("page-msg"), "warn", `No saved accounts for ${origin}. Nothing will be filled.`);
    refreshControls();
    return;
  }
  if (exact.length !== 1) sel.append(new Option("Choose an account…", "", true, true));
  const group = (label, items, text) => {
    const g = document.createElement("optgroup");
    g.label = label;
    for (const a of items) g.append(new Option(text(a), a.id));
    return g;
  };
  if (viaParent.length === 0) {
    for (const a of exact) sel.append(new Option(a.label, a.id));
  } else {
    if (exact.length) sel.append(group("This site", exact, (a) => a.label));
    sel.append(group("Parent domain", viaParent, (a) => `${a.label} · ${new URL(a.savedOrigin).host}`));
  }
  if (exact.length === 1) sel.value = exact[0].id; // single exact match: preselect
  sel.disabled = false;
  // Only one account and it is an exact match: nothing to choose, so show its name instead of
  // the dropdown. A lone parent-domain match keeps the dropdown: it must be chosen deliberately.
  if (accounts.length === 1 && exact.length === 1) {
    $("account-row").hidden = true;
    $("account-name").textContent = exact[0].label;
    $("account-single").hidden = false;
  }

  // Device unlock: offered only if a slot exists AND the browser reports PRF support.
  const devNote = $("device-note");
  if (!record.slots.webauthn) {
    devNote.textContent = "(not set up)";
  } else {
    const avail = await prfAvailability();
    deviceReady = avail.available;
    devNote.textContent = avail.available ? "" : `(${avail.reason})`;
  }
  $("method-device").disabled = !deviceReady;
  if (deviceReady) $("method-device").checked = true;

  // A live "stay unlocked" session for this vault skips the unlock step.
  const info = await sessionInfo(sessionArea);
  showSession(info && info.vaultId === record.vaultId ? info : null);

  // Check the page for one clear login form before the user unlocks anything.
  const probe = await runOnPage({ mode: "probe", expectedOrigin: origin });
  // "multiple-forms" is fillable only for an account that remembers its fields (checked after
  // unlock, inside the page); every other non-ready status is a hard refusal.
  pageReady = probe.status === "ready" || probe.status === "multiple-forms";
  if (probe.status === "multiple-forms") setMsg($("page-msg"), "warn", probe.message);
  else if (!pageReady) setMsg($("page-msg"), probe.status === "no-access" ? "warn" : "err", probe.message);
  refreshControls();
  if (!session && selectedMethod() === "password" && !$("go").disabled) $("master").focus();

  // Device unlock is tried as soon as the popup opens, when it is the default method and the
  // account is already chosen (a single exact match). The popup opens either from a toolbar click
  // or BY ITSELF when a login form appears on a granted site (background.js), so this can start a
  // fill and submit on page load, with no click: by design, the OS user-verification prompt is the
  // only confirmation. Only a successful verification goes on to fill and submit; on cancel or
  // error the popup stays open for a manual choice. A page on a granted site can make the prompt
  // appear (once per page); see the report's limitations.
  if (!session && deviceReady && selectedMethod() === "device" && sel.value && !$("go").disabled) {
    await onGo(new Event("submit", { cancelable: true }));
  }
}

function friendlyError(e) {
  if (e instanceof VaultError || e instanceof DeviceUnlockError) return e.message;
  return "Something went wrong. Nothing was filled.";
}

async function onGo(event) {
  event.preventDefault();
  if ($("go").disabled) return;
  $("go").disabled = true;
  const entryId = $("account").value;
  const method = selectedMethod();
  let vaultKey = null;
  let entry = null;
  let usedSession = false;
  try {
    // Re-read the vault so the popup acts on what is stored now.
    const record = await loadRecord(area);
    if (!record) throw new VaultError("no-vault", "No vault.");
    // The setting is authenticated with the vault data: a session is only started after
    // entryForFill() below has decrypted the vault and so verified it.
    const stay = getSettings(record).stayUnlocked;

    // 1. Use the live session, or unlock with the chosen method. The key is extractable
    //    only when it is about to be cached for "stay unlocked".
    if (session) {
      vaultKey = await resumeSession(sessionArea, record);
      if (!vaultKey) {
        showSession(null);
        throw new VaultError("session-expired", "Your session has ended. Unlock again.");
      }
      usedSession = true;
    } else if (method === "password") {
      status("info", "Unlocking…");
      const pw = $("master").value;
      $("master").value = "";
      vaultKey = await unlockWithPassword(record, pw, { extractable: stay });
    } else {
      status("info", "Waiting for device verification…");
      deviceAbort = new AbortController();
      let prfOutput;
      try { prfOutput = await evaluatePrf(record.slots.webauthn ?? {}, { signal: deviceAbort.signal }); } finally { deviceAbort = null; }
      try { vaultKey = await unlockWithPrf(record, prfOutput, { extractable: stay }); } finally { wipe(prfOutput); }
    }

    // 2. The tab must still be on the same exact origin. The decrypted entry must belong to it.
    const now = await chrome.tabs.get(tab.id);
    if (toWebOrigin(now.url ?? "") !== origin) {
      throw new VaultError("origin-changed", "The tab navigated away after you opened the popup. Nothing was filled.");
    }
    try {
      entry = await entryForFill(record, vaultKey, entryId, origin);
    } catch (e) {
      // A cached key that no longer opens the vault is useless: end the session.
      if (usedSession && e instanceof VaultError && e.code === "tampered") { await endSession(sessionArea); showSession(null); }
      throw e;
    }
    // The key has just proved it opens the vault; cache it if asked.
    if (!usedSession && stay) {
      showSession(await startSession(sessionArea, record, vaultKey));
      $("go").disabled = true; // still mid-action; showSession() re-evaluated the button
    }

    // 3. Fill and submit. The injected code re-checks origin and form before touching anything.
    status("info", "Filling…");
    const res = await runOnPage({ mode: "fill", expectedOrigin: origin, username: entry.username, password: entry.password, fields: entry.fields });
    if (res.status !== "submitted") throw new VaultError(res.status, res.message);
    // Filled by the page heuristics (first fill, or the remembered fields no longer matched):
    // remember, or replace, the fields that worked (encrypted with the entry).
    if (res.fields && !res.usedRemembered) await rememberFields(area, record, vaultKey, entry.id, res.fields).catch(() => false);
    status("ok", "Signed in: form filled and submitted.");
    setTimeout(() => window.close(), 1200);
  } catch (e) {
    if (e instanceof DeviceUnlockError && e.code === "aborted") status("info", "Device verification stopped. Choose how to unlock.");
    else status("err", friendlyError(e));
    refreshControls();
  } finally {
    entry = null;
    vaultKey = null;
    $("master").value = "";
  }
}

init().catch(() => status("err", "Could not start."));
