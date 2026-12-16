# Local Vault: a local-only password-manager prototype for Chrome

CS 465, Fall 2026, final project, Option B (personal security project). Individual work.

> **Draft:** written with AI assistance, for the author to revise. Edit sections 4 and 5 in your
> own words before submitting. They describe *your* learning and *your* use of AI.
> The product name "Local Vault" is temporary.

## 1. What I built

Local Vault is a Chrome Manifest V3 extension that stores website credentials in an encrypted vault
inside the browser. It runs no server and syncs nothing; the vault never leaves the extension's own
storage. A user visits a login page and clicks the toolbar button. The popup then shows:

- the page's **exact origin** (scheme, host and port, for example `http://localhost:8465`);
- a **dropdown of saved accounts for that origin only**, preselected when exactly one matches;
- an **unlock-method choice**: *master password* or *device verification* (a WebAuthn passkey with
  user verification, such as Touch ID, Windows Hello, or a security-key PIN);
- a master-password field (shown only for that method); and
- **one button**: *Unlock, fill & sign in*.

Clicking the button (1) unlocks the vault with the chosen method, (2) fills the single clear login
form on the active tab, and (3) submits it. There is no auto-fill on page load. If no account
matches, or the page has no single clear login form, the popup says why and the button stays
disabled. A full-page options screen handles vault creation, adding and editing accounts, device-unlock
enrollment, master-password changes, and deletion.

The repository also contains a synthetic demo site (`demo/site/`). It has a normal login page and
three pages built to trigger refusals. It is served on two loopback origins so exact-origin matching can be shown.
Twenty unit tests cover the crypto, vault and session layer. A nineteen-step end-to-end test drives the real extension in
Chrome for Testing.

**Size:** about 1,350 lines of extension JavaScript/HTML/CSS, using only the browser's WebCrypto
and WebAuthn APIs. There are no third-party runtime dependencies.

## 2. Security design

### 2.1 Assets and threat model

| Asset | Why it matters |
|---|---|
| Site passwords and usernames | The thing being protected |
| Master password | Unlocks everything and is often reused elsewhere |
| Vault key, PRF output, derived keys | Equivalent to the plaintext vault |
| List of sites with accounts | Privacy metadata |

**Threats in scope:**

- **T1. Someone obtains the extension's on-disk storage** (a stolen laptop without disk encryption, a
  backup, malware that copies files but is not running while the vault is in use). Chrome does
  *not* encrypt `chrome.storage.local`. It is a LevelDB directory in the profile.
- **T2. Malicious or confused web pages** trying to trick the extension into filling credentials for the
  wrong site: look-alike origins, a different port or scheme on the same host, forms that post
  to an attacker's server, and pages that navigate between "user opened popup" and "extension fills".
- **T3. Ambiguous pages** where a password could go into the wrong form, such as a sign-up or
  change-password form, or a page with several login forms.
- **T4. Tampering with stored metadata** by something that can write the storage file and wants to
  redirect a password or weaken the vault.
- **T5. Online guessing via the popup** by someone at an unlocked computer.

**Out of scope (see Limitations):** malware running inside the browser or OS while the user
unlocks, a compromised Chrome, a compromised origin (XSS on the real site), and physical
coercion.

### 2.2 Cryptographic design

```
                  ┌────────────── master password ──────────────┐
                  │ PBKDF2-HMAC-SHA-256, 600,000 iter, 16-B salt │──► KEK₁ ─┐
                  └──────────────────────────────────────────────┘          │ AES-256-GCM wrap
 random vault key (AES-256) ◄────────────────────────────────────────────────┤ (AAD = slot metadata)
                  ┌───── WebAuthn PRF(credential secret, 32-B prfSalt) ─────┐│
                  │ HKDF-SHA-256(PRF output, separate 32-B salt,             │──► KEK₂ ─┘
                  │              info "lv1/webauthn-prf/vault-key-wrap")     │
                  └──────────────────────────────────────────────────────────┘
 vault key ──► AES-256-GCM( {entries:[origin, label, username, password]...} ), 96-bit random IV,
               AAD = "lv1|data|vaultId|<canonical account index>"
```

- **One vault key, one ciphertext.** A random 256-bit AES-GCM key encrypts *all* accounts together
  as one JSON blob. AES-GCM is authenticated encryption: any modification to the ciphertext fails
  decryption instead of producing garbage.
- **Two independent key slots wrap the same vault key.** Either slot alone unlocks the vault, and no
  site password is stored twice. Changing the master password re-wraps only that slot. The vault
  and the device slot are not touched (unit-tested).
- **Master-password slot.** PBKDF2-HMAC-SHA-256 with 600,000 iterations (OWASP 2023 guidance) and a
  random 16-byte salt. The password is NFC-normalized first. WebCrypto offers no memory-hard KDF
  (Argon2id or scrypt), so PBKDF2 was the strongest built-in choice; see Limitations.
- **WebAuthn slot.** During enrollment the extension creates a passkey with
  `userVerification: "required"` and the **PRF extension**. On unlock it asks the authenticator for
  `PRF(credential secret, prfSalt)`. The authenticator releases that 32-byte value only after a
  successful ceremony, and the value never leaves the authenticator as a stored secret. It feeds
  HKDF with a *separate* random salt and a slot-specific `info` string to produce KEK₂. The code
  also checks the **UV flag** in the authenticator data and refuses if the user was not verified.
- **Associated data binds every ciphertext to its role.** The password slot's AAD includes the vault
  ID and iteration count. The WebAuthn slot's AAD includes the vault ID and credential ID. The data
  blob's AAD includes the whole account index. Swapping slots between vaults, editing the iteration
  count, or changing the index makes decryption fail (tested; addresses T4).
- **Fixed context id.** All context strings use `lv1`, not the product name, so renaming the
  product never breaks existing vaults.
- **Non-extractable keys where possible.** The popup unwraps the vault key as a non-extractable
  `CryptoKey`, so its raw bytes cannot be read back even by our own code (tested). The options page
  needs an extractable key only to re-wrap it when adding or changing a slot.

### 2.3 What is stored, and where

`chrome.storage.local` holds one record, `lv1.vault`, with the ciphertext, the two key slots
(salts, IVs, wrapped keys, iteration count, credential ID), and a small **account index**. See
`docs/evidence/storage-dump.json`, a real dump from the e2e run. The end-to-end test asserts that this dump contains
none of the master password, any site password, any username, or any origin string.

**The account index is a deliberate trade-off.** The popup must list the matching accounts
*before* unlock, because the user picks the account and the method first and then presses one
button. So each entry stores `{id, label, tag}`, where `tag = SHA-256(random per-vault salt ‖ 0x00 ‖ origin)`.
The popup hashes the current origin and compares. This keeps origins out of plain view and defeats
precomputed tables across users. It does **not** stop someone with the file from testing a
dictionary of popular sites. Labels are shown before unlock and are chosen by the user (default
"Account N", never the username). Because the index is part of the data blob's AAD, an attacker who
edits it (for example, by copying one site's tag onto another entry) causes an authentication failure after unlock.
In addition, the decrypted entry's real origin must equal the tab's origin before anything is filled.

Secrets are never written anywhere else. The master password, PRF output, key-encryption keys and
decrypted entries live only in local variables for one button press. Inputs are cleared, and PRF
buffers are zeroed after use. There is no `console` logging in the extension; an audit grep confirms
this. Nothing secret appears in URLs (the demo site handles sign-in with a `submit` handler, not a
GET query). The only place a site password leaves the extension is the login form it is filled into.

**Remembered sessions ("Stay unlocked for 1 hour").** By default, a successful unlock caches the
*vault key*, and only the vault key, in `chrome.storage.session` as `lv1.session`
(`{vaultId, key, createdAt, expiresAt}`); the user can untick the checkbox to opt out. This storage
area lives in RAM, is never written to disk, is cleared when the browser exits, and is restricted to
trusted extension contexts. The session lasts a fixed **1 hour from unlock** and is not extended by use.
Expiry is checked on every read, and a `chrome.alarms` alarm in the service worker wipes the record on
time even if no page is open. The session is bound to the vault ID, a cached key is used only after
it successfully decrypts the vault, and **Lock** (popup or options page) or deleting the vault ends
the session immediately. While unlocked, the popup skips the method choice and shows "Unlocked until
…" with a Lock link. The master password and PRF output are still never stored. I chose this over
caching an encrypted master password (for example inside a token). Any key that could decrypt such a
token would have to be stored beside it. The master password is also often reused elsewhere, and
unlike a session it never expires.

**Storage access.** The service worker calls `setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"})`
on `storage.local` and `storage.session`, so content scripts cannot read the vault record. Chrome's
documentation is inconsistent about support on `local`, so the call is feature-detected and the
outcome reported. On Chrome for Testing 159 both report `trusted-only` (see the diagnostics panel in
screenshot 02). The extension also declares no persistent content scripts.

### 2.4 Form-handling defenses (T2, T3)

- **Least privilege.** Permissions are `storage`, `activeTab`, `scripting` and `alarms` (for session
  expiry; no install warning). There are **no host
  permissions**. The extension can touch a page only after the user clicks its toolbar button
  (activeTab), and only that tab.
- **Exact origin.** Accounts match on the URL parser's origin string, so `http://localhost:8465`,
  `http://localhost:8466`, `https://localhost:8465` and `http://127.0.0.1:8465` are four different
  origins. There is no subdomain matching.
- **Re-check at every stage.** The origin is read from the tab when the popup opens. It is checked
  again right after unlock, using the tab's current URL. The injected code checks it a third time
  (`location.origin === expectedOrigin`) immediately before filling. A page that navigates while the
  popup is open is refused (tested).
- **The injected code refuses to fill when:** the frame is not top-level; the page is not HTTPS
  (loopback is allowed for the demo); there is no visible password field; password fields sit in
  more than one form or outside a form; the form has more than one password field or is marked
  `autocomplete="new-password"` (sign-up or change-password); there is no clear username field, or more than one claims
  to be the username; or **the form's `action` (or the submit button's `formaction`) points to a
  different origin**, which a credential-harvesting form would do.
- **Isolated world.** The fill runs in Chrome's isolated content-script world, so page JavaScript
  cannot monkey-patch the DOM methods it uses. Values are set through the native `value` setter
  followed by `input` and `change` events, so framework-driven forms see them. Submission uses
  `form.requestSubmit()`, so the page's normal validation and submit handlers run.
- **Probe before unlock.** When the popup opens it runs the same checks in "probe" mode. A refused
  page disables the button before the user types anything.
- **Online guessing (T5)** is rate-limited only by PBKDF2's cost, about 0.1–0.5 s per guess
  depending on hardware. See Limitations.

## 3. Testing

**Unit tests** (`npm test`, Node's built-in test runner with WebCrypto): 20 tests, all passing. They
cover: correct and wrong master passwords; correct and wrong PRF outputs; both slots opening the
same single ciphertext; no plaintext in storage; exact-origin matching (port, scheme and host
variants); detection of index tampering; refusal of an account for another origin; tampered slot
metadata (iteration count changed, iteration count below the minimum, credential ID swapped) failing
closed; master-password change preserving the device slot; non-extractable popup keys; input
validation; and sessions (a resumed key works, expiry at exactly 1 hour with no extension by use, rejection
of another vault's session, Lock, and no password in the cached record).

**End-to-end** (`npm run test:e2e`): Puppeteer loads the *unmodified* extension into Chrome for
Testing 159 and uses `page.triggerExtensionAction()`. That is a real toolbar click, so the real
`activeTab` grant applies. Device unlock uses a CDP **virtual authenticator** (CTAP 2.1, internal
transport, user verification, PRF). **19/19 steps pass** (`docs/evidence/e2e-results.md`):

1. Create vault; add synthetic accounts; enroll device unlock; "Test device unlock".
2. Storage dump contains only ciphertext and slot metadata.
3. No fill on page load.
4. `:8465` shows two accounts and requires a choice; a wrong master password fills nothing.
5. **Master-password path:** signs in as Bob on `:8465`.
6. **Device path:** on `:8466` the single account (Carol) is preselected and device verification is the
   default. It unlocks with the PRF slot and signs in.
7. A passkey copied into a *different* virtual authenticator without its PRF secret: the authenticator returns no PRF result, the popup reports it, and **nothing is submitted (fails closed)**.
8. Refusals: two login forms, sign-up form, form posting to another origin, and the same host with
   a different origin (`127.0.0.1`).
9. The tab navigates to another origin after the popup opens: refused.
10. **Stay unlocked:** after one sign-in the popup shows "Unlocked until…" and a second sign-in needs
    no password. The options page resumes the same session. The session lasts exactly 1 hour, and the key never
    appears in `chrome.storage.local`. With the box unticked, nothing is cached.
11. Lock in the popup ends the session; an expired session is treated as locked and wiped.
12. Deleting the vault requires the master password; a wrong one deletes nothing.

**Manual test with a real authenticator.** *To do (author):* load `extension/` unpacked in Chrome,
enroll device unlock with Touch ID (iCloud Keychain or Google Password Manager passkey), and confirm
that device unlock works from the toolbar popup. If the popup closes when the OS prompt appears, use
"Open in window" (see 6.2). Record the result and a screenshot here.

## 4. What I learned  *(author: rewrite in your own words)*

Points to consider:

- The **key-slot pattern** (LUKS, BitLocker, password managers): one data key, many wrapped copies.
  It is what makes "either method unlocks" cheap and makes password changes instant.
- **Authenticated encryption plus associated data** goes beyond confidentiality: binding metadata
  into the AAD turned "an attacker edits the index" from a silent redirect into a detectable failure.
- **WebAuthn is more than login.** The PRF extension turns a passkey into a source of a
  hardware-held secret. Support depends on the authenticator, not only on the browser, so "browser
  supports PRF" never means "this passkey will give a PRF result". The code has to check the result every time.
- The **form filler is where most real-world attacks happen**, not the crypto: wrong origin,
  cross-origin form actions, invisible forms, navigation races. Each check maps to a known
  password-manager attack class.
- **Usability vs. privacy:** showing accounts before unlock forces some metadata to exist outside the
  ciphertext. I had to choose and document what leaks.
- Practical Chrome lessons: `chrome.storage.local` is plaintext on disk; MV3 serializes injected
  functions, so they must be self-contained; and an extension's WebAuthn RP ID is its own
  extension ID, which the manifest `key` keeps stable.

## 5. How I used AI  *(author: confirm and edit)*

This project used AI at the course's Level 4 for the final project. I used Claude Code (Claude
Opus 5.5) in a dedicated project folder with a written specification. It proposed the file layout,
wrote most of the code, unit tests, end-to-end harness, and a first draft of this report, and ran
the tests. I reviewed the design decisions (key slots, account-index trade-off, refusal rules),
ran the extension myself, and edited the report. *(Describe what you changed, questioned, or
rejected; for example, the account-index trade-off or the popup-vs-window decision.)*

## 6. Limitations

### 6.1 Security limitations

- **PBKDF2 is not memory-hard.** A stolen vault with a weak master password can be attacked with
  GPUs. Argon2id (via WebAssembly) would be better; it needs `'wasm-unsafe-eval'` in the extension
  CSP and a vetted library. The 12-character minimum helps, but it does not measure strength.
- **The metadata index leaks:** the number of accounts, which accounts share a site (equal tags; for
  example, Alice and Bob in the dump), labels, and, through dictionary tests, *which popular sites* you use.
- **No protection against live malware** in the browser or OS, a malicious extension with
  debugger access, or a compromised site. Once the password is placed in the form, the page's own
  scripts can read it. That is inherent to form filling.
- **Visibility checks are heuristic.** A field with `opacity: 0`, or one covered by another element,
  still counts as visible. Shadow DOM and same-origin iframes are not searched, so those forms are
  refused rather than filled.
- **A remembered session trades exposure for convenience.** For up to 1 hour the raw vault key sits in
  the browser's memory (`chrome.storage.session`). Anything that can read the browser's memory, or run code in
  the extension's own pages, can decrypt the vault during that window without the master password.
  This is a deliberate, opt-out relaxation of the original "derived keys out of storage" requirement.
  Content scripts and web pages still cannot read it, and it never reaches disk. There is no lock on
  OS sleep or screen lock (that would need the `idle` permission).
- **JavaScript strings cannot be wiped.** The master password and site password exist as immutable
  strings until garbage collection. Only byte buffers (PRF output) are zeroed.
- **No online-guessing lockout** beyond PBKDF2's cost. Adding a delay counter would require storing state
  that an attacker with file access could reset.
- **No rollback protection:** an attacker with file write access could restore an *older* vault
  record, which would still decrypt.
- **WebAuthn assertions are not signature-verified** because there is no server. Security rests on the
  PRF secret, which a different authenticator cannot produce (tested: a copied credential without
  its PRF secret fails).
- **No recovery.** Losing the master password with no device slot, or losing both, loses the vault.

### 6.2 Browser and authenticator limitations

- **PRF support depends on the authenticator.** Google Password Manager passkeys and recent
  iCloud Keychain (macOS 15.4 or later) support PRF in Chrome. Many FIDO2 security keys support it
  through CTAP `hmac-secret`. Older keys, some password-manager passkey providers, and phones used
  over hybrid transport may not. The extension checks `getClientCapabilities()["extension:prf"]`
  before offering device unlock, verifies `prf.enabled` at enrollment, and requires a real PRF
  result at every unlock. Unsupported PRF is never treated as success.
- **The popup can lose focus to the OS prompt.** Chrome closes action popups when they lose focus, and
  a native passkey dialog can take focus on some platforms. The popup offers **"Open in window"**,
  which runs the same flow in a small extension window bound to the same tab. The e2e test exercises
  this detached mode. *(Author: record what happens on your Mac.)*
- **Passkey scope.** The passkey's RP ID is the extension ID (`ahngohgchoingipfepldehbjjeiomkec`,
  fixed by the manifest `key`). A different ID (for example, loading the extension without that
  key) cannot use the enrolled passkey. The master password still works.
- **Virtual authenticators are not real hardware.** The automated test proves the code path, not
  the behavior of any particular OS dialog.
- **Demo over HTTP.** The demo uses `http://localhost`, which the filler allows only for loopback hosts.

## Appendix A: Evidence index

See `docs/evidence/README.md` for the screenshot list, test output, and storage dump.

## Appendix B: Time log

See `docs/time-log.md`.
