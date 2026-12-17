# Local Vault: a local-only password manager for Chrome

*CS 465 final project, Option B. Rough draft. Sections (c) and (d) are prompts and notes for the
author to rewrite in their own words; everything in [brackets] is a note to remove before submitting.
"Local Vault" is a placeholder name.*

## (a) What I built

Local Vault is a Chrome extension (Manifest V3) that stores my website passwords in an encrypted
vault inside the browser. It has no server, no account and no sync: the vault exists only in the
extension's own storage on one computer.

The vault can be unlocked in two ways. The first is a master password. The second is "device
unlock": a passkey that uses the operating system's fingerprint or PIN check (Touch ID on my Mac),
through WebAuthn and its PRF extension. Either one opens the same vault.

Signing in to a site works like this. When a login form appears on a site I have saved an account
for, the extension's toolbar icon shows the number of matching accounts and its popup opens. The
popup shows the page's exact origin (scheme, host and port) and the matching accounts. If exactly
one account matches and device unlock is set up, the fingerprint prompt appears right away; once I
verify, the extension fills the username and password into the login form and submits it. Otherwise
I pick an account, choose how to unlock, and press one button. A separate options page lets me add
and edit accounts, set up device unlock, change the master password, choose whether to stay unlocked
for an hour, and delete the vault (which requires the master password).

To demonstrate it, I built a small local demo site with synthetic accounts, including pages designed
to be refused: a sign-up form, a form that sends the password to another server, a page with two
login forms, and a page on a subdomain. Automated tests drive the real extension in Chrome with a
simulated passkey and check 26 end-to-end scenarios, plus 25 unit tests of the vault code.

## (b) Security and privacy design

**What it protects, and from whom.** The assets are the saved passwords, the master password (often
reused elsewhere), the keys that open the vault, and the list of sites where I have accounts. I
designed against five threats: someone who copies the browser's files from disk (Chrome does not
encrypt extension storage); web pages that try to get a password filled into the wrong site;
ambiguous pages where a password could land in the wrong form; someone who edits the stored data to
redirect a password or weaken the vault; and someone guessing at an unlocked computer. Malware
running inside the browser or operating system while I use the vault is out of scope.

**One key, two locks.** The vault is encrypted once, with a random 256-bit key, using AES-GCM, which
both hides the data and detects any change to it. That vault key is then stored twice, each time
wrapped (encrypted) by a different "key slot". The master-password slot derives a wrapping key from
the password with PBKDF2 (600,000 iterations, random salt). The device slot derives its wrapping key
from the passkey's PRF output, which the authenticator computes only after verifying me, using HKDF
with its own salt and context label. Because both slots wrap the same key, either one unlocks the
same vault, there is only one encrypted copy of each password, and changing the master password just
re-wraps the key. Only ciphertext and slot metadata are written to disk; the master password, the
PRF output, the derived keys and the plaintext passwords never are. The extension also restricts its
storage so that scripts it injects into web pages cannot read it.

**Showing accounts before unlocking.** The popup lists account names before the vault is unlocked,
so some information has to live outside the ciphertext. I store each account's site only as a salted
hash, plus its label, and bind this index into the vault's encryption so that editing it is
detected. The cost is that the number of accounts and their labels are visible to anyone with the
files, and a list of popular sites could be tested against the hashes.

**Filling only the right form.** Most real attacks on password managers target the autofill step,
not the cryptography, so this is where most of the checks are. A password is offered only on a
page whose scheme and port match the saved account, and whose host is the same or a subdomain of it.
Exact matches come first, and only an exact match is ever chosen automatically. Just before filling,
the extension re-checks that the tab has not navigated elsewhere, and the decrypted account must
match the page. The page itself must have one clear login form in the top frame: it refuses sign-up
and change-password forms, read-only or hidden fields, forms with two password fields, and forms that
submit to another origin. On pages with several login forms it fills only an account that remembers
which fields it used the first time.

**Convenience features and their cost.** Several features trade some safety for convenience, and I
chose each deliberately. "Stay unlocked" keeps the vault key in Chrome's memory-only session storage
for at most one hour, so anything that can run code in the extension during that hour can use it.
The automatic popup and automatic device unlock mean a sign-in can begin just by loading a page; the
fingerprint or PIN check is then the only confirmation. This is intended: I replaced my original rule
("nothing is filled on page load") with a narrower one, that nothing is ever filled without either a
click or a fresh fingerprint or PIN verification. It never happens for
parent-domain or ambiguous matches, and only on sites I granted, but a hostile page can still make
the prompt appear. To show the badge and popup, Chrome must be allowed to run on each saved site, so
Chrome's list of allowed sites reveals where I have accounts, in plain text.

**Other limitations.** PBKDF2 is the strongest password hash built into the browser, but unlike
Argon2id it does not make guessing expensive in memory, so a weak master password can still be
cracked offline. Once a password is in a form, the page's own scripts can read it; that is inherent
to form filling. Subdomain matching means a compromised subdomain, or one hosting user content, can
be offered the parent site's accounts, and without the Public Suffix List the extension cannot
recognize shared-hosting domains like `github.io`. The visibility checks are heuristics that a
determined page could fool. Device unlock depends on the authenticator supporting PRF, and on it
honestly reporting that it verified me. Finally, the tests use a simulated passkey: device unlock in
the real popup with Touch ID still has to be confirmed by hand.

## (c) What I learned

[Author: rewrite in your own words. Candidate points, drawn from this project:]

- [The key-slot pattern (one data key, several wrapped copies) is how disk encryption and real password
  managers support multiple unlock methods, and it made password changes and adding device unlock simple.]
- [Authenticated encryption with associated data does more than hide data: binding the account index
  to the ciphertext turned "an attacker edits the index" from a silent redirect into a detected failure.]
- [WebAuthn is more than a login protocol. PRF turns a passkey into a hardware-held secret, but support
  depends on the authenticator, so the code must check for a real result every time.]
- [The autofill step, not the crypto, is where the attacks are: origin confusion, cross-origin form
  actions, hidden forms, navigation races.]
- [Every convenience feature I asked for (stay unlocked, subdomain matching, the automatic popup,
  automatic device unlock) moved a security boundary, and I had to decide and document each trade-off.]
- [Chrome specifics: extension storage is plaintext on disk; an extension's WebAuthn identity is its own
  extension ID; scripts injected into pages must be self-contained.]
- [Anything that surprised you, or that you would design differently next time.]

## (d) How I used AI

[Author: confirm and edit; this should be your own account. Facts from the project history:]

I used Claude Code (Anthropic's Claude Opus 5.5) as a coding agent for this project, working from a
written specification I gave it. It proposed the file layout and permissions, wrote most of the code,
the unit and end-to-end tests, and first drafts of the report and this essay, and it ran the tests and
took the evidence screenshots. [Describe how you checked its work: reading the code, running the
extension yourself, reviewing test results.]

I made the design decisions, and several of them changed or overrode what the AI proposed:

- [For remembering unlock state, I first suggested a token holding an encrypted copy of the master
  password; after discussing the risks, I chose to cache the vault key in memory-only storage for one
  hour instead.]
- [I chose to widen matching from exact origins to subdomains, with exact matches first.]
- [I chose a toolbar badge at first, then decided the popup should open automatically and device unlock
  should start immediately, accepting the trade-off against the original "never fill on page load" rule.]
- [I directed the interface: the color theme, the shield icon, and removing elements I didn't need
  (the Lock button, the "Open in window" mode, the demo-accounts button, the remembered-fields display).]
- [I decided to publish the repository on GitHub.]

[Add what you learned about working with an AI agent: where it was reliable, where you had to correct
or question it, and what you would do differently.]
