// Single place for the user-visible product name. "Local Vault" is a working name.
// To rename: change "appName"/"appShortName" in _locales/en/messages.json (used by the
// manifest and by this module) and the README/docs. Cryptographic context strings use
// the stable internal id "lv1" in lib/crypto.js, NOT this name, so renaming the
// product never makes existing vaults undecryptable.
const FALLBACK_NAME = "Local Vault";

export const APP_NAME =
  (globalThis.chrome?.i18n?.getMessage?.("appName") || "").trim() || FALLBACK_NAME;

/** Fill every element marked data-brand with the product name, and set the page title. */
export function applyBrand(doc = document, titleSuffix = "") {
  for (const el of doc.querySelectorAll("[data-brand]")) el.textContent = APP_NAME;
  doc.title = titleSuffix ? `${APP_NAME}: ${titleSuffix}` : APP_NAME;
}
