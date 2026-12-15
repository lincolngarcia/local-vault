// Service worker. Kept deliberately small: it never sees the vault key, master
// password, PRF output or credentials. Its only jobs are to lock storage down to
// trusted extension contexts and to open setup on first install.
import { restrictStorageToTrustedContexts } from "./lib/storage.js";

async function harden() {
  const report = await restrictStorageToTrustedContexts();
  // storage.session is in-memory only; this is a diagnostic shown on the options page.
  try { await chrome.storage.session.set({ "lv1.storageAccess": report }); } catch { /* ignore */ }
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await harden();
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(harden);
harden();
