// Login-field detector. Registered by the service worker ONLY for sites the user granted
// when saving an account (see lib/site-access.js). Top frame only.
//
// It reports one bit, "a visible password field is present", so the service worker can
// badge the toolbar icon. It never reads field values, never fills, never touches the page
// UI, and has no access to the vault (storage is restricted to trusted contexts).
// Classic script (content scripts cannot be ES modules): keep it self-contained.
(() => {
  if (window.top !== window) return;
  let last = null;
  let timer = null;

  const visible = (el) =>
    !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

  const report = () => {
    timer = null;
    const present = [...document.querySelectorAll('input[type="password"]')].some(visible);
    if (present === last) return;
    last = present;
    try {
      chrome.runtime.sendMessage({ type: "lv1-login-fields", present }).catch(() => {});
    } catch { /* extension reloaded; this orphaned script just stops */ }
  };
  const schedule = () => { if (!timer) timer = setTimeout(report, 250); };

  // Fields can appear after load (single-page apps, delayed forms) or be shown/hidden.
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["type", "style", "class", "hidden", "disabled"],
  });
  addEventListener("pageshow", () => { last = null; schedule(); }); // back/forward cache restore
  report();
})();
