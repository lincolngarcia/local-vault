// Code injected into the active tab with chrome.scripting.executeScript, only after the
// user clicks the toolbar button (activeTab). It runs in the extension's ISOLATED world, in
// the top-level frame only. Page scripts cannot see its variables, but they can of course
// read the values once placed into the form.
//
// `loginFormAction` is serialized by Chrome, so it must be fully self-contained: no
// imports and no references to module-level variables.

/**
 * @param {{mode: "probe"|"fill", expectedOrigin: string, username?: string, password?: string}} req
 * @returns {{status: string, message: string, origin: string}}
 */
export function loginFormAction(req) {
  const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
  const out = (status, message) => ({ status, message, origin: location.origin });

  // 1. Where are we? Top-level page, still the origin the user saw, secure transport.
  if (window.top !== window) return out("not-top", "Refusing: not the top-level page.");
  if (location.origin !== req.expectedOrigin) {
    return out("origin-changed", `Refusing: the page is now ${location.origin}, not ${req.expectedOrigin}.`);
  }
  const secure = location.protocol === "https:" || (location.protocol === "http:" && LOOPBACK.includes(location.hostname));
  if (!secure) return out("insecure", "Refusing: page is not served over HTTPS.");

  // 2. Find exactly one clear login form.
  const visible = (el) =>
    !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  const pwFields = [...document.querySelectorAll('input[type="password"]')].filter(visible);
  if (pwFields.length === 0) return out("no-form", "No visible password field on this page.");
  const forms = new Set(pwFields.map((p) => p.form));
  if (forms.has(null)) return out("ambiguous", "A password field is not inside a form; refusing to guess how to submit.");
  if (forms.size > 1) return out("ambiguous", `Found ${forms.size} login forms on this page; refusing to guess.`);
  if (pwFields.length > 1) return out("ambiguous", "The form has more than one password field (sign-up or change-password form?).");

  const pw = pwFields[0];
  const form = pw.form;
  if ((pw.getAttribute("autocomplete") || "").split(/\s+/).includes("new-password")) {
    return out("ambiguous", "The password field is marked for a new password (sign-up form).");
  }
  if (pw.readOnly) return out("ambiguous", "The password field is read-only.");

  const textInputs = [...form.elements].filter(
    (el) => el instanceof HTMLInputElement && ["text", "email", "tel"].includes(el.type) && visible(el) && !el.readOnly,
  );
  const tagged = textInputs.filter((el) => (el.getAttribute("autocomplete") || "").split(/\s+/).includes("username"));
  if (tagged.length > 1) return out("ambiguous", "More than one field claims to be the username.");
  const user =
    tagged[0] ?? textInputs.filter((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
  if (!user) return out("no-username", "No username field found before the password field.");

  // 3. The form must submit back to this same origin.
  const submitter = [...form.elements].find(
    (el) => ((el instanceof HTMLButtonElement && el.type === "submit") || (el instanceof HTMLInputElement && ["submit", "image"].includes(el.type))) && visible(el),
  ) ?? null;
  const actionUrl = submitter && submitter.hasAttribute("formaction") ? submitter.formAction : form.action;
  let actionOrigin = "invalid";
  try { actionOrigin = new URL(actionUrl, location.href).origin; } catch { /* stays invalid */ }
  if (actionOrigin !== location.origin) {
    return out("cross-origin-action", `Refusing: this form submits to ${actionOrigin}, not ${location.origin}.`);
  }

  if (req.mode === "probe") return out("ready", "Login form found.");
  if (req.mode !== "fill" || typeof req.password !== "string") return out("bad-request", "Bad request.");

  // 4. Fill like a user would (native setter + input/change events, so frameworks such
  //    as React notice), verify, then submit through the normal submit path.
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const put = (el, value) => {
    el.focus();
    setValue.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  put(user, req.username ?? "");
  put(pw, req.password);
  if (user.value !== (req.username ?? "") || pw.value !== req.password) {
    return out("fill-failed", "The page changed the filled values; not submitting.");
  }
  if (submitter) form.requestSubmit(submitter);
  else form.requestSubmit();
  return out("submitted", "Filled and submitted.");
}
