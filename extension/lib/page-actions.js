// Code injected into the active tab with chrome.scripting.executeScript, only after the
// user clicks the toolbar button (activeTab). It runs in the extension's ISOLATED world, in
// the top-level frame only. Page scripts cannot see its variables, but they can of course
// read the values once placed into the form.
//
// `loginFormAction` is serialized by Chrome, so it must be fully self-contained: no
// imports and no references to module-level variables.

/**
 * @param {{
 *   mode: "probe"|"fill",
 *   expectedOrigin: string,
 *   username?: string, password?: string,
 *   fields?: { username: {id?: string, name?: string}, password: {id?: string, name?: string} }
 * }} req  `fields` are the account's remembered field ids/names (from its encrypted entry).
 * @returns {{status: string, message: string, origin: string, fields?: object}}
 *   status "ready" | "multiple-forms" (probe: fillable only with remembered fields) |
 *   "submitted" (fill; `fields` describes the inputs used, for learning) | a refusal.
 */
export function loginFormAction(req) {
  const h = location.hostname;
  const loopback = h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "[::1]";
  const out = (status, message, extra = {}) => ({ status, message, origin: location.origin, ...extra });

  // 1. Where are we? Top-level page, still the origin the user saw, secure transport.
  if (window.top !== window) return out("not-top", "Refusing: not the top-level page.");
  if (location.origin !== req.expectedOrigin) {
    return out("origin-changed", `Refusing: the page is now ${location.origin}, not ${req.expectedOrigin}.`);
  }
  const secure = location.protocol === "https:" || (location.protocol === "http:" && loopback);
  if (!secure) return out("insecure", "Refusing: page is not served over HTTPS.");

  const visible = (el) =>
    !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  const isTextLike = (el) => el instanceof HTMLInputElement && ["text", "email", "tel"].includes(el.type);
  const autocompleteHas = (el, token) => (el.getAttribute("autocomplete") || "").split(/\s+/).includes(token);
  const pwFields = [...document.querySelectorAll('input[type="password"]')].filter(visible);
  if (pwFields.length === 0) return out("no-form", "No visible password field on this page.");

  // 2a. Remembered fields (from an earlier successful fill). Each descriptor must resolve to
  //     exactly one visible input of the right kind, and both must share a form.
  const resolve = (d, wantPassword) => {
    if (!d || (typeof d.id !== "string" && typeof d.name !== "string")) return null;
    let found = [];
    if (d.id) { const el = document.getElementById(d.id); found = el ? [el] : []; }
    else found = [...document.getElementsByName(d.name)];
    found = found.filter((el) => visible(el) && !el.readOnly && (wantPassword ? el instanceof HTMLInputElement && el.type === "password" : isTextLike(el)));
    return found.length === 1 ? found[0] : null;
  };
  let pw = null;
  let user = null;
  let usedRemembered = false;
  if (req.mode === "fill" && req.fields) {
    const p = resolve(req.fields.password, true);
    const u = resolve(req.fields.username, false);
    if (p && u && p.form && p.form === u.form) { pw = p; user = u; usedRemembered = true; }
  }

  // 2b. Otherwise (no remembered fields, or they no longer match the page) fall back to finding
  //     exactly one clear login form by heuristics. A successful fallback re-teaches the fields.
  if (!usedRemembered) {
    const forms = new Set(pwFields.map((p) => p.form));
    if (forms.has(null)) return out("ambiguous", "A password field is not inside a form; refusing to guess how to submit.");
    if (forms.size > 1) {
      return req.mode === "probe"
        ? out("multiple-forms", `Found ${forms.size} login forms. Only an account that remembers its fields for this page can be filled.`)
        : out("ambiguous", req.fields
          ? `Found ${forms.size} login forms on this page, and this account's remembered fields no longer match any of them; refusing to guess.`
          : `Found ${forms.size} login forms on this page, and this account has no remembered fields for it; refusing to guess.`);
    }
    if (pwFields.length > 1) return out("ambiguous", "The form has more than one password field (sign-up or change-password form?).");
    pw = pwFields[0];
    const textInputs = [...pw.form.elements].filter((el) => isTextLike(el) && visible(el) && !el.readOnly);
    const tagged = textInputs.filter((el) => autocompleteHas(el, "username"));
    if (tagged.length > 1) return out("ambiguous", "More than one field claims to be the username.");
    user = tagged[0] ?? textInputs.filter((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
    if (!user) return out("no-username", "No username field found before the password field.");
  }

  // 3. Checks that apply however the fields were found.
  const form = pw.form;
  if (autocompleteHas(pw, "new-password")) return out("ambiguous", "The password field is marked for a new password (sign-up form).");
  if (pw.readOnly) return out("ambiguous", "The password field is read-only.");
  if ([...form.elements].filter((el) => el instanceof HTMLInputElement && el.type === "password" && visible(el)).length > 1) {
    return out("ambiguous", "The form has more than one password field (sign-up or change-password form?).");
  }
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

  // Describe the inputs used (unique id, else unique name) so the account can remember them.
  const describe = (el) => {
    if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return { id: el.id };
    if (el.name && document.getElementsByName(el.name).length === 1) return { name: el.name };
    return null;
  };
  const u = describe(user);
  const p = describe(pw);
  const fields = u && p ? { username: u, password: p } : undefined;

  if (submitter) form.requestSubmit(submitter);
  else form.requestSubmit();
  return out("submitted", "Filled and submitted.", { fields, usedRemembered });
}
