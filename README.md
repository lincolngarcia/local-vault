# Local Vault

> "Local Vault" is a working name. To rename the product, see [Renaming](#renaming).

Local Vault is a local-only password-manager prototype, built as a Chrome Manifest V3 extension for the CS 465 Option B personal security project. All saved accounts are encrypted together in a single vault inside the extension. There are two independent ways to unlock it:

- a **master password** (PBKDF2-SHA-256 key slot), and
- **device verification** (a WebAuthn passkey with the PRF extension and user verification, via a key slot).

When you click the toolbar button on a login page, the popup shows that page's exact origin and the saved accounts for it. Exact matches are listed first; accounts saved for a parent domain (same scheme and port) appear after them. You pick an account and an unlock method, then press one button. The extension unlocks the vault, fills the login form and submits it. If device unlock is set up and only one account matches the page exactly, the popup starts device verification as soon as it opens and signs in once you verify. It never fills anything on page load.

This is a **prototype for a class project** and has not been audited. Do not store real passwords in it.

## Status

Working prototype. Both unlock paths, fill-and-submit, and all refusal cases pass the automated
end-to-end test (see [docs/evidence/e2e-results.md](docs/evidence/e2e-results.md)). Device unlock still
needs a manual check with a real authenticator. See the [report](docs/report.md) and [time log](docs/time-log.md).

## Try it

1. **Load the extension.** Open `chrome://extensions`, turn on *Developer mode*, choose *Load unpacked*,
   and select the `extension/` folder. The manifest `key` fixes the extension ID at
   `ahngohgchoingipfepldehbjjeiomkec`, which is also the WebAuthn RP ID.
2. **Create a vault.** The options page opens on first install. Choose a master password of at least
   12 characters. For the demo, use the synthetic `correct-horse-demo-465`.
3. **Add the synthetic demo accounts** with the *Add account* form (they are also in
   `tests/fixtures/demo-entries.js`):

   | Website | Label | Username | Password |
   |---|---|---|---|
   | `http://localhost:8465` | Alice (demo) | `alice@example.test` | `Alice-demo-pass-1!` |
   | `http://localhost:8465` | Bob (demo) | `bob@example.test` | `Bob-demo-pass-2!` |
   | `http://localhost:8466` | Carol (demo) | `carol@example.test` | `Carol-demo-pass-3!` |
   | `http://login.localhost:8465` | Dave (demo) | `dave@example.test` | `Dave-demo-pass-4!` |
4. *(Optional)* Click **Set up device unlock** and create a passkey that supports PRF. Google Password Manager,
   iCloud Keychain on macOS 15.4 or later, and most FIDO2 security keys do. Then click **Test device unlock**.
5. **Serve the demo site:** run `npm run demo` (or `sh demo/serve.sh`). It needs Python 3.
6. Open <http://localhost:8465/>, click the toolbar icon, pick an account and an unlock method,
   and press **Unlock, fill & sign in**. The page reports which synthetic account signed in.
7. Try the refusal pages linked at the bottom of the demo page, <http://localhost:8466/> (single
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
  requested per saved site, only to light up the toolbar badge when a login field appears there. The extension fills only after a click, only
  in the top-level page, only if the origin matches (exactly, or as a subdomain of the saved one) at three separate checks, and only if there is one clear login form
  that submits to the same origin.

- **Stay unlocked for 1 hour** (a setting on the options page, on by default) caches only the vault key in RAM-only
  `chrome.storage.session`. It expires 1 hour after unlock, and Lock ends it at once.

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
