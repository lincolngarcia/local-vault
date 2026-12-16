# End-to-end test results

Run: 2026-12-16T05:19:03.302Z. Browser: Chrome for Testing (Puppeteer). Real extension, loaded unpacked. Synthetic demo site on localhost.
Device unlock uses a CDP virtual authenticator (ctap2.1, internal transport, user verification, PRF).

**19/19 passed**

| Result | Step | Time |
|---|---|---|
| PASS | Create vault with master password (options page) | 155 ms |
| PASS | Add synthetic demo accounts | 96 ms |
| PASS | Enroll device unlock (WebAuthn PRF, virtual authenticator) | 254 ms |
| PASS | chrome.storage.local contains only ciphertext + slot metadata | 3 ms |
| PASS | No fill on page load: fields stay empty until the user acts | 536 ms |
| PASS | Popup on :8465 shows exact origin and both accounts (no preselect) | 545 ms |
| PASS | Wrong master password: nothing filled or submitted | 663 ms |
| PASS | Master password path: unlock + fill + submit as Bob on :8465 | 701 ms |
| PASS | Single match on :8466 is preselected; device path signs in as Carol | 2200 ms |
| PASS | Toolbar popup device path with a passkey whose PRF secret is unavailable: fails closed, nothing submitted | 617 ms |
| PASS | Refuses: two login forms (ambiguous) | 539 ms |
| PASS | Refuses: sign-up form | 531 ms |
| PASS | Refuses: form submits to another origin | 538 ms |
| PASS | No accounts for http://127.0.0.1:8465 (same host, different origin) | 500 ms |
| PASS | Tab navigates to another origin after popup opens: refuses to fill | 685 ms |
| PASS | Stay unlocked: second sign-in needs no password; key only in RAM session storage | 1234 ms |
| PASS | Lock in the popup ends the session; next fill needs unlock | 494 ms |
| PASS | Expired session is treated as locked and wiped | 485 ms |
| PASS | Delete vault requires the master password (wrong one keeps the vault) | 484 ms |
