# End-to-end test results

Run: 2026-12-16T22:19:18.826Z. Browser: Chrome for Testing (Puppeteer). Real extension, loaded unpacked. Synthetic demo site on localhost.
Device unlock uses a CDP virtual authenticator (ctap2.1, internal transport, user verification, PRF).

**25/25 passed**

| Result | Step | Time |
|---|---|---|
| PASS | Create vault with master password (options page) | 153 ms |
| PASS | Add synthetic demo accounts through the Add account form | 650 ms |
| PASS | Enroll device unlock (WebAuthn PRF, virtual authenticator) | 238 ms |
| PASS | Settings: 'stay unlocked' defaults on and can be turned off (authenticated with the vault) | 10 ms |
| PASS | chrome.storage.local contains only ciphertext + slot metadata | 1 ms |
| PASS | No fill on page load: fields stay empty until the user acts | 543 ms |
| PASS | Popup on :8465 shows exact origin and both accounts (no preselect) | 516 ms |
| PASS | Wrong master password: nothing filled or submitted | 676 ms |
| PASS | Master password path: unlock + fill + submit as Bob on :8465 | 693 ms |
| PASS | Single match on :8466: Carol preselected and device unlock starts by itself; options page unlocks by device automatically | 664 ms |
| PASS | Toolbar popup device path with a passkey whose PRF secret is unavailable: fails closed, nothing submitted | 603 ms |
| PASS | Two login forms: refused without remembered fields; Bob's remembered fields pick the personal form | 1336 ms |
| PASS | Refuses: sign-up form | 520 ms |
| PASS | Refuses: form submits to another origin | 515 ms |
| PASS | No accounts for http://127.0.0.1:8465 (same host, different origin) | 500 ms |
| PASS | Tab navigates to another origin after popup opens: refuses to fill | 687 ms |
| PASS | Subdomain: exact match listed first and preselected; parent-domain account fills on login.localhost | 689 ms |
| PASS | Stay unlocked: second sign-in needs no password; key only in RAM session storage | 2004 ms |
| PASS | Lock in the popup ends the session; next fill needs unlock | 513 ms |
| PASS | Expired session is treated as locked and wiped | 491 ms |
| PASS | Delete vault requires the master password (wrong one keeps the vault) | 551 ms |
| PASS | Badge phase: create vault and add demo accounts (site access granted) | 377 ms |
| PASS | Badge shows matching-account count when a password field is present | 558 ms |
| PASS | No badge where site access was not granted (127.0.0.1) | 1226 ms |
| PASS | Badge appears when a login form is added after load | 1835 ms |
