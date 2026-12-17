// Service worker. Kept deliberately small: it never uses the vault key and never sees the
// master password, PRF output or credentials (it reads the session record only to check expiry).
// Jobs:
//   - lock storage down to trusted extension contexts; open setup on first install
//   - wipe an expired "stay unlocked" session on time
//   - register the login-field detector for the sites the user granted, badge the toolbar
//     icon with the number of matching accounts when a password field is visible, and open
//     the popup once per page when that happens (the popup decides whether to unlock)
import { restrictStorageToTrustedContexts, chromeLocalArea } from "./lib/storage.js";
import { SESSION_STORAGE_KEY } from "./lib/session.js";
import { loadRecord, matchingAccounts } from "./lib/vault.js";
import { toWebOrigin } from "./lib/origin.js";
import { APP_NAME } from "./lib/brand.js";

const EXPIRY_ALARM = "lv1-session-expiry";
const DETECTOR_ID = "lv1-detect";
const BADGE_BG = "#0ffa8c";
const BADGE_FG = "#03251a";

async function harden() {
  const report = await restrictStorageToTrustedContexts();
  // storage.session is in-memory only; this is a diagnostic shown on the options page.
  try { await chrome.storage.session.set({ "lv1.storageAccess": report }); } catch { /* ignore */ }
}

// ---- session expiry ----

/** Schedule (or cancel) the wipe for the current session's fixed expiry time. */
async function scheduleExpiry(expiresAt) {
  await chrome.alarms.clear(EXPIRY_ALARM);
  if (typeof expiresAt === "number") await chrome.alarms.create(EXPIRY_ALARM, { when: Math.max(expiresAt, Date.now() + 1000) });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "session" && SESSION_STORAGE_KEY in changes) {
    scheduleExpiry(changes[SESSION_STORAGE_KEY].newValue?.expiresAt);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== EXPIRY_ALARM) return;
  const s = (await chrome.storage.session.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY];
  if (s && s.expiresAt <= Date.now() + 1000) await chrome.storage.session.remove(SESSION_STORAGE_KEY);
});

// ---- login-field detection and toolbar badge ----

/** Register the detector for exactly the granted http(s) host patterns (or remove it). */
async function syncDetector() {
  try {
    const { origins = [] } = await chrome.permissions.getAll();
    const matches = origins.filter((o) => /^https?:\/\//.test(o));
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [DETECTOR_ID] });
    if (matches.length === 0) {
      if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [DETECTOR_ID] });
      return;
    }
    const script = { id: DETECTOR_ID, js: ["content/detect.js"], matches, runAt: "document_idle", allFrames: false, persistAcrossSessions: true };
    if (existing.length) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  } catch { /* best effort; filling does not depend on it */ }
}

async function setBadge(tabId, count) {
  const text = count > 0 ? String(count) : "";
  // Title and colors first; the badge text is the visible signal, so it changes last.
  await chrome.action.setTitle({ tabId, title: text ? `${APP_NAME}: ${count} saved account${count === 1 ? "" : "s"} for this site` : APP_NAME });
  if (text) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_BG });
    await chrome.action.setBadgeTextColor?.({ tabId, color: BADGE_FG });
  }
  await chrome.action.setBadgeText({ tabId, text });
}

// Pages that already had the popup opened for them: { [tabId]: pageKey } in storage.session, so
// the record survives the service worker being stopped when idle (an in-memory map would not).
// pageKey is the page's documentId (Chrome 106+), or its URL if Chrome gives none.
const AUTO_OPENED_KEY = "lv1.autoOpened";
const autoOpenedMap = async () => (await chrome.storage.session.get(AUTO_OPENED_KEY))[AUTO_OPENED_KEY] ?? {};
// Serializes the read-check-write below, so two detector messages in quick succession cannot
// both open the popup.
let autoOpenQueue = Promise.resolve();

chrome.tabs.onRemoved.addListener((tabId) => {
  autoOpenQueue = autoOpenQueue.then(async () => {
    const m = await autoOpenedMap();
    if (String(tabId) in m) { delete m[tabId]; await chrome.storage.session.set({ [AUTO_OPENED_KEY]: m }); }
  }).catch(() => {});
});

/**
 * Open the toolbar popup for a login page with saved accounts: once per page (document), and only
 * for the active tab of a focused window. Chrome refuses otherwise; that is fine, the badge stays.
 */
function autoOpenPopup(sender) {
  const { tab, documentId } = sender;
  const pageKey = documentId ?? tab.url;
  const run = async () => {
    if (!tab.active) return;
    const m = await autoOpenedMap();
    if (m[tab.id] === pageKey) return;
    const win = await chrome.windows.get(tab.windowId);
    if (!win.focused) return;
    m[tab.id] = pageKey;
    await chrome.storage.session.set({ [AUTO_OPENED_KEY]: m });
    await chrome.action.openPopup({ windowId: tab.windowId });
  };
  autoOpenQueue = autoOpenQueue.then(run, run);
  return autoOpenQueue;
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  // Only our own detector, in a tab's top frame. The origin comes from Chrome (sender),
  // never from the message.
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 || msg?.type !== "lv1-login-fields") return;
  const origin = toWebOrigin(sender.origin ?? sender.tab.url ?? "");
  (async () => {
    let count = 0;
    if (msg.present === true && origin) {
      const record = await loadRecord(chromeLocalArea()).catch(() => null);
      if (record) count = (await matchingAccounts(record, origin)).length;
    }
    await setBadge(sender.tab.id, count);
    if (count > 0) await autoOpenPopup(sender);
  })().catch(() => {});
});

chrome.permissions.onAdded.addListener(syncDetector);
chrome.permissions.onRemoved.addListener(syncDetector);

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await harden();
  await syncDetector();
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(async () => { await harden(); await syncDetector(); });
harden();
