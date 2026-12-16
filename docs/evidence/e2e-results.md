# End-to-end test results

Run: 2026-12-16T04:49:59.544Z. Browser: Chrome for Testing (Puppeteer). Real extension, loaded unpacked. Synthetic demo site on localhost.
Device unlock uses a CDP virtual authenticator (ctap2.1, internal transport, user verification, PRF).

**15/15 passed**

| Result | Step | Time |
|---|---|---|
| PASS | Create vault with master password (options page) | 187 ms |
| PASS | Add synthetic demo accounts | 622 ms |
| PASS | Enroll device unlock (WebAuthn PRF, virtual authenticator) | 492 ms |
| PASS | chrome.storage.local contains only ciphertext + slot metadata | 3 ms |
| PASS | No fill on page load: fields stay empty until the user acts | 546 ms |
| PASS | Popup on :8465 shows exact origin and both accounts (no preselect) | 515 ms |
| PASS | Wrong master password: nothing filled or submitted | 665 ms |
| PASS | Master password path: unlock + fill + submit as Bob on :8465 | 696 ms |
| PASS | Single match on :8466 is preselected; device path signs in as Carol | 2183 ms |
| PASS | Toolbar popup device path with a passkey whose PRF secret is unavailable: fails closed, nothing submitted | 623 ms |
| PASS | Refuses: two login forms (ambiguous) | 524 ms |
| PASS | Refuses: sign-up form | 535 ms |
| PASS | Refuses: form submits to another origin | 522 ms |
| PASS | No accounts for http://127.0.0.1:8465 (same host, different origin) | 503 ms |
| PASS | Tab navigates to another origin after popup opens: refuses to fill | 697 ms |
