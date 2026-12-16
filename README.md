# Local Vault

> "Local Vault" is a working name. To rename the product, see [Renaming](#renaming).

Local Vault is a local-only password-manager prototype, built as a Chrome Manifest V3 extension for the CS 465 Option B personal security project. All saved accounts are encrypted together in a single vault inside the extension. There are two independent ways to unlock it:

- a **master password** (PBKDF2-SHA-256 key slot), and
- **device verification** (a WebAuthn passkey with the PRF extension and user verification, via a key slot).

When you click the toolbar button on a login page, the popup shows that page's exact origin and the saved accounts for it. You pick an account and an unlock method, then press one button. The extension unlocks the vault, fills the login form and submits it. It never fills anything on page load.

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
3. Click **Add synthetic demo accounts**. This adds Alice and Bob for `http://localhost:8465` and Carol for `:8466`.
4. *(Optional)* Click **Set up device unlock** and create a passkey that supports PRF. Google Password Manager,
   iCloud Keychain on macOS 15.4 or later, and most FIDO2 security keys do. Then click **Test device unlock**.
5. **Serve the demo site:** run `npm run demo` (or `sh demo/serve.sh`). It needs Python 3.
6. Open <http://localhost:8465/>, click the toolbar icon, pick an account and an unlock method,
   and press **Unlock, fill & sign in**. The page reports which synthetic account signed in.
7. Try the refusal pages linked at the bottom of the demo page, <http://localhost:8466/> (single
   account, preselected), and <http://127.0.0.1:8465/> (different origin, no accounts).

If the system passkey prompt closes the popup, use **Open in window** in the popup footer.
That window runs the same flow for the same tab.

## Tests

```sh
npm test                  # 20 unit tests: crypto, key slots, tamper detection, origin matching, sessions (no deps)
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
- Permissions are `storage`, `activeTab`, `scripting` and `alarms`, with no host permissions. The extension fills only after a click, only
  in the top-level page, only if the exact origin matches at three separate checks, and only if there is one clear login form
  that submits to the same origin.

- **Stay unlocked for 1 hour** (on by default, opt-out per unlock) caches only the vault key in RAM-only
  `chrome.storage.session`. It expires 1 hour after unlock, and Lock ends it at once.

Details, threat model and limitations: [docs/report.md](docs/report.md).

## Repository layout

```
extension/          The Chrome MV3 extension (load this folder unpacked)
  manifest.json     Permissions: storage, activeTab, scripting, alarms (no host permissions)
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
