// Service worker. Kept deliberately small: it never uses the vault key and never sees the
// master password, PRF output or credentials (it reads the session record only to check expiry). Its jobs: lock storage down to trusted extension
// contexts, open setup on first install, and wipe an expired "stay unlocked" session
// on time even if no extension page is open to notice.
import { restrictStorageToTrustedContexts } from "./lib/storage.js";
import { SESSION_STORAGE_KEY } from "./lib/session.js";

const EXPIRY_ALARM = "lv1-session-expiry";

async function harden() {
  const report = await restrictStorageToTrustedContexts();
  // storage.session is in-memory only; this is a diagnostic shown on the options page.
  try { await chrome.storage.session.set({ "lv1.storageAccess": report }); } catch { /* ignore */ }
}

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

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await harden();
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(harden);
harden();
