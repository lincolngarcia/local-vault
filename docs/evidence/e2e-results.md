# End-to-end test results

Run: 2026-12-16T22:20:42.912Z. Browser: Chrome for Testing (Puppeteer). Real extension, loaded unpacked. Synthetic demo site on localhost.
Device unlock uses a CDP virtual authenticator (ctap2.1, internal transport, user verification, PRF).

**26/26 passed**

| Result | Step | Time |
|---|---|---|
| PASS | Create vault with master password (options page) | 155 ms |
| PASS | Add synthetic demo accounts through the Add account form | 618 ms |
| PASS | Enroll device unlock (WebAuthn PRF, virtual authenticator) | 238 ms |
| PASS | Settings: 'stay unlocked' defaults on and can be turned off (authenticated with the vault) | 11 ms |
| PASS | chrome.storage.local contains only ciphertext + slot metadata | 1 ms |
| PASS | No fill on page load: fields stay empty until the user acts | 565 ms |
| PASS | Popup on :8465 shows exact origin and both accounts (no preselect) | 503 ms |
| PASS | Wrong master password: nothing filled or submitted | 678 ms |
| PASS | Master password path: unlock + fill + submit as Bob on :8465 | 671 ms |
| PASS | Single match on :8466: Carol preselected and device unlock starts by itself; options page unlocks by device automatically | 681 ms |
| PASS | Toolbar popup device path with a passkey whose PRF secret is unavailable: fails closed, nothing submitted | 623 ms |
| PASS | Two login forms: refused without remembered fields; Bob's remembered fields pick the personal form | 1323 ms |
| PASS | Refuses: sign-up form | 546 ms |
| PASS | Refuses: form submits to another origin | 527 ms |
| PASS | No accounts for http://127.0.0.1:8465 (same host, different origin) | 494 ms |
| PASS | Tab navigates to another origin after popup opens: refuses to fill | 680 ms |
| PASS | Subdomain: exact match listed first and preselected; parent-domain account fills on login.localhost | 707 ms |
| PASS | Stay unlocked: second sign-in needs no password; key only in RAM session storage | 2003 ms |
| PASS | Lock in the popup ends the session; next fill needs unlock | 503 ms |
| PASS | Expired session is treated as locked and wiped | 490 ms |
| PASS | Delete vault requires the master password (wrong one keeps the vault) | 514 ms |
| PASS | Badge phase: create vault and add demo accounts (site access granted) | 398 ms |
| PASS | Badge shows matching-account count when a password field is present | 559 ms |
| PASS | Popup opens by itself when a login form appears on a site with saved accounts | 129 ms |
| PASS | No badge where site access was not granted (127.0.0.1) | 1231 ms |
| PASS | Badge appears when a login form is added after load | 1832 ms |
