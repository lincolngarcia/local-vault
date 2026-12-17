# Local Vault

> "Local Vault" is a working name. To rename the product, see [Renaming](#renaming).

Local Vault is a local-only password-manager prototype, built as a Chrome Manifest V3 extension for the CS 465 Option B personal security project. All saved accounts are encrypted together in a single vault inside the extension. There are two independent ways to unlock it:

- a **master password** (PBKDF2-SHA-256 key slot), and
- **device verification** (a WebAuthn passkey with the PRF extension and user verification, via a key slot).

When a login form appears on a site with saved accounts (or when you click the toolbar button), the popup shows that page's exact origin and the saved accounts for it. Exact matches are listed first; accounts saved for a parent domain (same scheme and port) appear after them. You pick an account and an unlock method, then press one button. The extension unlocks the vault, fills the login form and submits it. If device unlock is set up and only one account matches the page exactly, the popup starts device verification as soon as it opens and signs in once you verify, so a sign-in can start on page load. The rule is: nothing is ever filled without either a click in the popup or a fresh fingerprint/PIN verification.

This is a **prototype for a class project** and has not been audited. Do not store real passwords in it.

## Status

Working prototype. Both unlock paths, fill-and-submit, and all refusal cases pass the automated
end-to-end test (see [docs/evidence/e2e-results.md](docs/evidence/e2e-results.md)). Device unlock still
needs a manual check with a real authenticator. See the [report](docs/report.md) and [time log](docs/time-log.md).

## Install and activate

You need desktop Chrome 120 or later (or another Chromium browser that loads unpacked extensions).
Nothing needs to be built.

1. **Get the code.**
   ```sh
   git clone https://github.com/lincolngarcia/local-vault.git
   ```
2. **Open the extensions page.** Go to `chrome://extensions` in the address bar.
3. **Turn on Developer mode** with the switch in the top-right corner.
4. **Load the extension.** Click **Load unpacked** and choose the `extension/` folder inside the
   repository (the folder that contains `manifest.json`, not the repository root). Local Vault appears
   in the list with the shield icon. Its ID is always `ahngohgchoingipfepldehbjjeiomkec`, because the
   manifest `key` fixes it; device unlock depends on that ID.
5. **Pin it to the toolbar.** Click the puzzle-piece icon to the right of the address bar, then the pin
   next to Local Vault, so its icon and badge are always visible.
6. **Create your vault.** The *manage vault* page opens by itself on first install (otherwise right-click
   the toolbar icon and choose **Options**). Choose a master password of at least 12 characters.
7. **Add an account** with the *Add account* form. When you save it, Chrome asks to let Local Vault
   read and change that site: click **Allow**. That permission is what lets the badge light up and the
   popup open by itself on that site. (If you dismissed it, open Local Vault's **Details** on
   `chrome://extensions` and add the site under *Site access*, or save the account again.)
8. *(Optional)* **Set up device unlock** on the manage vault page and create a passkey that supports
   PRF (Google Password Manager, iCloud Keychain on macOS 15.4 or later, and most FIDO2 security keys
   do). Then click **Test device unlock**.
9. **Reload any tabs** that were already open on the sites you added, so the login-field detector runs
   there.

**After pulling new code**, click the reload arrow on Local Vault's card in `chrome://extensions`, then
reload open tabs. **To remove it**, click **Remove** on the same card; this also deletes the vault.

## Try it with the demo site

1. Install and activate the extension as above. For the demo master password, use the synthetic
   `correct-horse-demo-465`.
2. **Add the synthetic demo accounts** with the *Add account* form (they are also in
   `tests/fixtures/demo-entries.js`):

   | Website | Label | Username | Password |
   |---|---|---|---|
   | `http://localhost:8465` | Alice (demo) | `alice@example.test` | `Alice-demo-pass-1!` |
   | `http://localhost:8465` | Bob (demo) | `bob@example.test` | `Bob-demo-pass-2!` |
   | `http://localhost:8466` | Carol (demo) | `carol@example.test` | `Carol-demo-pass-3!` |
   | `http://login.localhost:8465` | Dave (demo) | `dave@example.test` | `Dave-demo-pass-4!` |
3. **Serve the demo site:** run `npm run demo` (or `sh demo/serve.sh`). It needs Python 3.
4. Open <http://localhost:8465/>. The popup opens by itself (or click the toolbar icon); pick an account
   and an unlock method, and press **Unlock, fill & sign in**. The page reports which synthetic account signed in.
5. Try the refusal pages linked at the bottom of the demo page, <http://localhost:8466/> (single
   account, preselected), <http://login.localhost:8465/> (subdomain: Dave exact and preselected, Alice/Bob
   via the parent domain), and <http://127.0.0.1:8465/> (different origin, no accounts).

When you save an account, Chrome asks to allow that site. If you allow it, the
toolbar icon shows a mint badge with the number of matching accounts whenever a password field appears there,
and the popup opens by itself (once per page, in the focused window). With device unlock set up and a single
exact match, that means the Touch ID / PIN prompt appears right away and you are signed in once you verify.
The options page likewise asks for device verification as soon as it opens locked.
After an account's first successful sign-in, the extension remembers which form fields it used (inside the
encrypted entry). That lets it fill pages with several login forms; see the two-form demo page.

If the system passkey prompt closes the popup, unlock with the master password instead, or unlock with
the device on the options page (with Stay unlocked on, the popup then fills without asking again).

## Screenshots

Taken by the end-to-end test (`npm run test:e2e`) against the demo site with synthetic accounts. Details for each are in the [evidence index](docs/evidence/README.md).

### Managing the vault

<table>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/01-options-accounts.png" alt="Options page with the four synthetic demo accounts"><br><sub>Options page with the four synthetic demo accounts</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/02-options-device-unlock.png" alt="Device unlock set up, with diagnostics open"><br><sub>Device unlock set up, with diagnostics open</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/08-options-unlocked-with-device.png" alt="Options page unlocked by device verification"><br><sub>Options page unlocked by device verification</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/15-delete-wrong-password.png" alt="Deleting the vault needs the master password; a wrong one deletes nothing"><br><sub>Deleting the vault needs the master password; a wrong one deletes nothing</sub></td>
</tr>
</table>

### Signing in

<table>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/03-popup-8465-two-accounts.png" alt="Two matching accounts: you choose one"><br><sub>Two matching accounts: you choose one</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/05-popup-password-ready.png" alt="Account and master password chosen, one button"><br><sub>Account and master password chosen, one button</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/04-popup-wrong-password.png" alt="Wrong master password: error, nothing filled"><br><sub>Wrong master password: error, nothing filled</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/06-site-signed-in-bob-password.png" alt="Demo site after fill and submit"><br><sub>Demo site after fill and submit</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/07-popup-8466-preselected-device.png" alt="One match: preselected, device verification starts by itself"><br><sub>One match: preselected, device verification starts by itself</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/20-popup-opened-automatically.png" alt="Popup opened by itself when the login form appeared"><br><sub>Popup opened by itself when the login form appeared</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/16-popup-unlocked-session.png" alt="Stay-unlocked session: no unlock controls"><br><sub>Stay-unlocked session: no unlock controls</sub></td>
<td width="50%"></td>
</tr>
</table>

### Subdomains and remembered fields

<table>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/17-popup-subdomain-groups.png" alt="Subdomain page: exact match first, parent-domain accounts after"><br><sub>Subdomain page: exact match first, parent-domain accounts after</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/18-site-subdomain-signed-in-alice.png" alt="Parent-domain account signed in on login.localhost"><br><sub>Parent-domain account signed in on login.localhost</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/19-site-ambiguous-filled-with-remembered-fields.png" alt="Two-form page: remembered fields pick the right form"><br><sub>Two-form page: remembered fields pick the right form</sub></td>
<td width="50%"></td>
</tr>
</table>

### Refusals (nothing filled)

<table>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/10-refuse-ambiguous.png" alt="Two login forms and no remembered fields"><br><sub>Two login forms and no remembered fields</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/11-refuse-signup.png" alt="Sign-up form"><br><sub>Sign-up form</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/12-refuse-cross-origin-action.png" alt="Form posts to another origin"><br><sub>Form posts to another origin</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/13-no-match-127.png" alt="Same host, different origin: no accounts offered"><br><sub>Same host, different origin: no accounts offered</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/14-refuse-origin-changed.png" alt="Tab navigated after the popup opened"><br><sub>Tab navigated after the popup opened</sub></td>
<td width="50%" valign="top"><img src="docs/evidence/screenshots/09-popup-device-copied-credential-fails-closed.png" alt="Passkey without its PRF secret: device unlock fails closed"><br><sub>Passkey without its PRF secret: device unlock fails closed</sub></td>
</tr>
</table>

## Tests

```sh
npm test                  # 25 unit tests: crypto, key slots, tamper detection, origin/subdomain matching, settings, sessions (no deps)
npm install               # dev only: Puppeteer
npx puppeteer browsers install chrome
npm run test:e2e          # real extension in Chrome for Testing + virtual PRF authenticator
```

`test:e2e` rewrites the screenshots and results in `docs/evidence/`.

## Security design in brief

- One random AES-256-GCM **vault key** encrypts all accounts as **one** ciphertext.
- Two **key slots** wrap that same key: PBKDF2-SHA-256 (600k iterations, random salt) from the master password, and
  HKDF-SHA-256 (separate salt and context) from the WebAuthn **PRF** output, with user verification required.
- `chrome.storage.local` holds only the ciphertext, slot metadata, and a salted-hash account index.
  The index is authenticated as AES-GCM associated data. Storage is restricted to trusted extension contexts.
- Required permissions are `storage`, `activeTab`, `scripting` and `alarms`. Host access is optional and
  requested per saved site, so the badge and the automatic popup work there. The extension fills only after a
  click or a fresh device verification, only in the top-level page, only if the origin matches (exactly, or as
  a subdomain of the saved one) at three separate checks, and only if there is one clear login form that
  submits to the same origin.

- **Stay unlocked for 1 hour** (a setting on the options page, on by default) caches only the vault key in RAM-only
  `chrome.storage.session`. It expires 1 hour after unlock, and the popup's Lock link ends it at once.

Details, threat model and limitations: [docs/report.md](docs/report.md).

## Repository layout

```
extension/          The Chrome MV3 extension (load this folder unpacked)
  manifest.json     Permissions: storage, activeTab, scripting, alarms; optional per-site host access
  content/detect.js Login-field detector (badge only; registered for granted sites)
  _locales/en/      Product name strings
  lib/              Crypto, vault, storage, WebAuthn, origin, and page-action modules
demo/
  site/             Synthetic demo login pages (one normal page + refusal cases)
  serve.sh          Serves the demo site on http://localhost:8465 and :8466
tests/              Unit tests (node:test) and end-to-end test (Puppeteer)
docs/               Report, time log, and evidence
```

## Renaming

The product name appears in one code location: `appName`/`appShortName` in
`extension/_locales/en/messages.json`. `extension/lib/brand.js` reads it, and so does the manifest.
Cryptographic context strings use a fixed internal identifier (`lv1`), so renaming the product
does not affect existing vaults. After renaming, search the docs for "Local Vault".
