# End-to-end test results

Run: 2026-12-16T22:04:31.135Z. Browser: Chrome for Testing (Puppeteer). Real extension, loaded unpacked. Synthetic demo site on localhost.
Device unlock uses a CDP virtual authenticator (ctap2.1, internal transport, user verification, PRF).

**25/25 passed**

| Result | Step | Time |
|---|---|---|
| PASS | Create vault with master password (options page) | 142 ms |
| PASS | Add synthetic demo accounts through the Add account form | 683 ms |
| PASS | Enroll device unlock (WebAuthn PRF, virtual authenticator) | 247 ms |
| PASS | Settings: 'stay unlocked' defaults on and can be turned off (authenticated with the vault) | 12 ms |
| PASS | chrome.storage.local contains only ciphertext + slot metadata | 2 ms |
| PASS | No fill on page load: fields stay empty until the user acts | 548 ms |
| PASS | Popup on :8465 shows exact origin and both accounts (no preselect) | 503 ms |
| PASS | Wrong master password: nothing filled or submitted | 695 ms |
| PASS | Master password path: unlock + fill + submit as Bob on :8465 | 696 ms |
| PASS | Single match on :8466: Carol preselected and device unlock starts by itself; device slot unlocks the vault | 715 ms |
| PASS | Toolbar popup device path with a passkey whose PRF secret is unavailable: fails closed, nothing submitted | 608 ms |
| PASS | Two login forms: refused without remembered fields; Bob's remembered fields pick the personal form | 1298 ms |
| PASS | Refuses: sign-up form | 528 ms |
| PASS | Refuses: form submits to another origin | 520 ms |
| PASS | No accounts for http://127.0.0.1:8465 (same host, different origin) | 524 ms |
| PASS | Tab navigates to another origin after popup opens: refuses to fill | 682 ms |
| PASS | Subdomain: exact match listed first and preselected; parent-domain account fills on login.localhost | 744 ms |
| PASS | Stay unlocked: second sign-in needs no password; key only in RAM session storage | 1974 ms |
| PASS | Lock in the popup ends the session; next fill needs unlock | 486 ms |
| PASS | Expired session is treated as locked and wiped | 493 ms |
| PASS | Delete vault requires the master password (wrong one keeps the vault) | 502 ms |
| PASS | Badge phase: create vault and add demo accounts (site access granted) | 346 ms |
| PASS | Badge shows matching-account count when a password field is present | 559 ms |
| PASS | No badge where site access was not granted (127.0.0.1) | 1226 ms |
| PASS | Badge appears when a login form is added after load | 1832 ms |
