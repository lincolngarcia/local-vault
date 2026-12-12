# Local Vault

> "Local Vault" is a working name. To rename the product, see [Renaming](#renaming).

Local Vault is a local-only password-manager prototype, built as a Chrome Manifest V3 extension for the CS 465 Option B personal security project. All saved accounts are encrypted together in a single vault inside the extension. There are two independent ways to unlock it:

- a **master password** (PBKDF2-SHA-256 key slot), and
- **device verification** (a WebAuthn passkey with the PRF extension and user verification, via a key slot).

When you click the toolbar button on a login page, the popup shows that page's exact origin and the saved accounts for it. You pick an account and an unlock method, then press one button. The extension unlocks the vault, fills the login form and submits it. It never fills anything on page load.

This is a **prototype for a class project** and has not been audited. Do not store real passwords in it.

## Status

Work in progress. See the [work log](docs/time-log.md) and the [report](docs/report.md).

## Repository layout

```
extension/          The Chrome MV3 extension (load this folder unpacked)
  manifest.json     Permissions: storage, activeTab, scripting (no host permissions)
  _locales/en/      Product name strings
  lib/              Crypto, vault, storage, WebAuthn, origin, and page-action modules
demo/
  site/             Synthetic demo login pages (one normal page + refusal cases)
  serve.sh          Serves the demo site on http://localhost:8465 and :8466
tests/              Automated tests (Node unit tests + browser end-to-end)
docs/               Report, time log, and evidence
```

## Renaming

The product name appears in one code location: `appName`/`appShortName` in
`extension/_locales/en/messages.json`. `extension/lib/brand.js` reads it, and so does the manifest.
Cryptographic context strings use a fixed internal identifier (`lv1`), so renaming the product
does not affect existing vaults. After renaming, search the docs for "Local Vault".
