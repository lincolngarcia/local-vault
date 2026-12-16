// End-to-end test: loads the real, unmodified extension into Chrome for Testing,
// serves the synthetic demo site, and drives the toolbar popup through both unlock paths
// and the refusal cases. Device unlock uses a CDP *virtual* authenticator with PRF and
// user verification. That exercises our code path, not a real platform authenticator.
//
// Usage: npm run test:e2e            (headless)
//        HEADFUL=1 npm run test:e2e  (watch it)
// Screenshots go to docs/evidence/screenshots/, a summary to docs/evidence/e2e-results.md.
import puppeteer from "puppeteer";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, rm, cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { DEMO_ENTRIES } from "../fixtures/demo-entries.js";

/** Add the synthetic demo accounts by typing them into the options page's Add account form. */
async function addDemoAccounts(page) {
  for (const [i, d] of DEMO_ENTRIES.entries()) {
    await page.type("#entry-origin", d.origin);
    await page.type("#entry-label", d.label);
    await page.type("#entry-username", d.username);
    await page.type("#entry-password", d.password);
    await page.click("#entry-form button[type=submit]");
    await page.waitForFunction((n) => document.querySelectorAll("#rows tr").length === n, { timeout: 20000 }, i + 1);
  }
}


const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXT = path.join(ROOT, "extension");
const SHOTS = path.join(ROOT, "docs/evidence/screenshots");
const MASTER = "correct-horse-demo-465"; // synthetic
const A = "http://localhost:8465";
const B = "http://localhost:8466";

const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serveDemo() {
  const site = path.join(ROOT, "demo/site");
  return [8465, 8466].map((port) =>
    spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", site], { stdio: "ignore" }));
}

async function waitForServer(url) {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await sleep(100);
  }
  throw new Error(`demo server did not start: ${url}`);
}

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✔ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: e.message });
    console.log(`  ✖ ${name}\n      ${e.message}`);
  }
}

const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });

/**
 * A tab for an extension page without the enrolled passkey. WebAuthn's browser UI is turned off
 * (as on the authenticator tab), so the options page's automatic device prompt stays pending
 * quietly instead of opening a dialog that would swallow typed input; typing the master password
 * then stops it, as it would for a person.
 */
async function newQuietPage(browser) {
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable", { enableUI: false });
  return page;
}

async function addVirtualAuthenticator(page) {
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal",
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true,
      hasPrf: true, automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  const servers = serveDemo();
  await waitForServer(`${A}/`);
  await waitForServer(`${B}/`);

  const browser = await puppeteer.launch({
    headless: !process.env.HEADFUL,
    pipe: true,
    protocolTimeout: 60000,
    enableExtensions: [EXT],
    defaultViewport: { width: 900, height: 760 },
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  try {
    const exts = await browser.extensions();
    const ext = [...exts.values()].find((e) => e.path === EXT) ?? [...exts.values()][0];
    assert.ok(ext, "extension loaded");
    const extId = ext.id;
    const extUrl = (p) => `chrome-extension://${extId}/${p}`;
    console.log(`Extension ${ext.name} ${ext.version} id=${extId}`);

    // One tab for the options page. The virtual authenticator is attached to this tab.
    const mgr = (await browser.pages())[0] ?? (await browser.newPage());
    await mgr.goto(extUrl("options.html"));
    const { cdp, authenticatorId: mgrAuthId } = await addVirtualAuthenticator(mgr);
    let enrolledCreds = [];

    // ----- setup -----
    await step("Create vault with master password (options page)", async () => {
      await mgr.waitForSelector("#setup:not([hidden])");
      await mgr.type("#setup-pw", MASTER);
      await mgr.type("#setup-pw2", MASTER);
      await mgr.click("#setup-form button[type=submit]");
      await mgr.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
    });

    await step("Add synthetic demo accounts through the Add account form", async () => {
      await addDemoAccounts(mgr);
      await shot(mgr, "01-options-accounts");
    });

    await step("Enroll device unlock (WebAuthn PRF, virtual authenticator)", async () => {
      await mgr.click("#device-enroll");
      await mgr.waitForFunction(() => /set up/i.test(document.getElementById("msg").textContent) && document.getElementById("msg").classList.contains("ok"), { timeout: 20000 })
        .catch(async () => { throw new Error(await mgr.$eval("#msg", (e) => e.textContent)); });
      await mgr.click("#device-test");
      await mgr.waitForFunction(() => /Device unlock works/.test(document.getElementById("msg").textContent), { timeout: 20000 })
        .catch(async () => { throw new Error(await mgr.$eval("#msg", (e) => e.textContent)); });
      await mgr.click("summary");
      await shot(mgr, "02-options-device-unlock");
      enrolledCreds = (await cdp.send("WebAuthn.getCredentials", { authenticatorId: mgrAuthId })).credentials;
    });

    await step("Settings: 'stay unlocked' defaults on and can be turned off (authenticated with the vault)", async () => {
      assert.equal(await mgr.$eval("#set-stay", (e) => e.checked), true, "default on");
      await mgr.click("#set-stay");
      await mgr.waitForFunction(() => /Stay unlocked is off/.test(document.getElementById("msg").textContent), { timeout: 20000 });
      const rec = await mgr.evaluate(async () => (await chrome.storage.local.get("lv1.vault"))["lv1.vault"]);
      assert.deepEqual(rec.settings, { stayUnlocked: false });
    });

    await step("chrome.storage.local contains only ciphertext + slot metadata", async () => {
      const raw = await mgr.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));
      await writeFile(path.join(ROOT, "docs/evidence/storage-dump.json"), JSON.stringify(JSON.parse(raw), null, 2) + "\n");
      for (const secret of [MASTER, "Alice-demo-pass-1!", "Bob-demo-pass-2!", "Carol-demo-pass-3!", "Dave-demo-pass-4!", "alice@example.test", "localhost"]) {
        assert.ok(!raw.includes(secret), `storage contains "${secret}"`);
      }
      const rec = JSON.parse(raw)["lv1.vault"];
      assert.deepEqual(Object.keys(rec.slots).sort(), ["password", "webauthn"]);
      assert.equal(rec.slots.password.iterations, 600000);
    });

    // ----- popup flows (real toolbar action => real activeTab grant) -----
    const site = await browser.newPage();
    // An extension page used only to inspect chrome.storage.session (never focused).
    const insp = await browser.newPage();
    await insp.goto(extUrl("options.html"));
    const sessionRecord = () => insp.evaluate(async () => (await chrome.storage.session.get("lv1.session"))["lv1.session"] ?? null);

    async function openPopupFor(page) {
      await page.bringToFront();
      const targetP = browser.waitForTarget((t) => t.url() === extUrl("popup.html"), { timeout: 10000 });
      await page.triggerExtensionAction(ext);
      const popup = await (await targetP).asPage();
      await popup.waitForFunction(() => document.getElementById("origin").textContent !== "…");
      await sleep(400); // let the probe finish
      return popup;
    }
    const popupState = (popup) => popup.evaluate(() => ({
      origin: document.getElementById("origin").textContent,
      options: [...document.getElementById("account").options].map((o) => o.textContent),
      selected: document.getElementById("account").selectedOptions[0]?.textContent ?? null,
      pageMsg: document.getElementById("page-msg").textContent,
      status: document.getElementById("status").textContent,
      goDisabled: document.getElementById("go").disabled,
      deviceDisabled: document.getElementById("method-device").disabled,
    }));
    const demoResult = (page) => page.$eval("#result", (e) => e.textContent).catch(() => "");

    await step("No fill on page load: fields stay empty until the user acts", async () => {
      await site.goto(`${A}/`);
      await sleep(500);
      const vals = await site.$$eval("input", (els) => els.map((e) => e.value));
      assert.ok(vals.every((v) => v === ""), "fields were pre-filled");
    });

    await step("Popup on :8465 shows exact origin and both accounts (no preselect)", async () => {
      const popup = await openPopupFor(site);
      const s = await popupState(popup);
      await shot(popup, "03-popup-8465-two-accounts");
      assert.equal(s.origin, A);
      assert.deepEqual(s.options, ["Choose an account…", "Alice (demo)", "Bob (demo)"]);
      assert.equal(s.goDisabled, true, "button should wait for an account choice");
      await popup.close();
    });

    await step("Wrong master password: nothing filled or submitted", async () => {
      const popup = await openPopupFor(site);
      await popup.select("#account", await popup.$$eval("#account option", (o) => o[1].value));
      await popup.click('input[name=method][value=password]');
      await popup.type("#master", "not-the-master-password");
      await popup.click("#go");
      await popup.waitForFunction(() => document.getElementById("status").classList.contains("err"), { timeout: 15000 });
      const s = await popupState(popup);
      await shot(popup, "04-popup-wrong-password");
      assert.match(s.status, /Wrong master password/);
      const vals = await site.$$eval("input", (els) => els.map((e) => e.value));
      assert.ok(vals.every((v) => v === ""), "form was filled despite failed unlock");
      assert.equal(await demoResult(site), "");
      await popup.close();
    });

    await step("Master password path: unlock + fill + submit as Bob on :8465", async () => {
      const popup = await openPopupFor(site);
      const bobId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent === "Bob (demo)").value);
      await popup.select("#account", bobId);
      await popup.click('input[name=method][value=password]');
      await popup.type("#master", MASTER);
      await shot(popup, "05-popup-password-ready");
      await popup.click("#go");
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in"), { timeout: 20000 });
      assert.match(await demoResult(site), /Signed in as bob@example\.test on http:\/\/localhost:8465/);
      assert.equal(await sessionRecord(), null, "unchecked 'stay unlocked' must not cache the key");
      await shot(site, "06-site-signed-in-bob-password");
      if (!popup.isClosed()) await popup.close().catch(() => {});
    });

    await step("Single match on :8466: Carol preselected and device unlock starts by itself; options page unlocks by device automatically", async () => {
      await site.goto(`${B}/`);
      const popup = await openPopupFor(site);
      // The popup starts device verification on open. This popup has no authenticator, so the
      // prompt stays pending: nothing may be filled while it waits.
      await popup.waitForFunction(() => /Waiting for device verification/.test(document.getElementById("status").textContent), { timeout: 10000 });
      const s = await popupState(popup);
      await shot(popup, "07-popup-8466-preselected-device");
      assert.equal(s.selected, "Carol (demo)");
      assert.equal(s.deviceDisabled, false, "device method should be enabled");
      assert.equal(await popup.evaluate(() => document.querySelector('input[name=method][value=device]').checked), true, "device method should be the default when set up");
      assert.equal(s.goDisabled, true, "button is busy while the device prompt is pending");
      const shown = await popup.evaluate(() => ({ selector: !document.getElementById("account-row").hidden, name: document.getElementById("account-name").textContent }));
      assert.deepEqual(shown, { selector: false, name: "Carol (demo)" }, "one account: name shown, no dropdown");
      const vals = await site.$$eval("input", (els) => els.map((e) => e.value));
      assert.ok(vals.every((v) => v === ""), "nothing filled before device verification succeeds");
      await popup.close();
      // Virtual authenticators are per page and a copied passkey loses its PRF secret (next step),
      // so the device slot itself is exercised on the options page, which holds the authenticator.
      // Opening the options page starts device unlock by itself: no click.
      await mgr.bringToFront(); // WebAuthn requires a focused document
      await mgr.goto(extUrl("options.html"));
      await mgr.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
      await mgr.waitForFunction(() => document.querySelectorAll("#rows tr").length === 4);
      await shot(mgr, "08-options-unlocked-with-device");
    });

    await step("Toolbar popup device path with a passkey whose PRF secret is unavailable: fails closed, nothing submitted", async () => {
      // Real popups get their own virtual authenticator. It does not hold the enrolled passkey,
      // so we copy the credential across. If the PRF secret is not copied, unlock must FAIL CLOSED.
      await site.goto(`${A}/`);
      const popup = await openPopupFor(site);
      const pcdp = await popup.createCDPSession();
      await pcdp.send("WebAuthn.enable", { enableUI: false });
      const { authenticatorId: pid } = await pcdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
      for (const c of enrolledCreds) await pcdp.send("WebAuthn.addCredential", { authenticatorId: pid, credential: c });
      const aliceId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent === "Alice (demo)").value);
      await popup.select("#account", aliceId);
      await popup.click('input[name=method][value=device]');
      await popup.click("#go");
      const outcome = await Promise.race([
        site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in"), { timeout: 20000 }).then(() => "signed-in"),
        popup.waitForFunction(() => document.getElementById("status").classList.contains("err"), { timeout: 20000 }).then(() => "error"),
      ]);
      if (outcome === "signed-in") {
        assert.match(await demoResult(site), /Signed in as alice@example\.test/);
        console.log("      (copied credential carried its PRF secret: popup device unlock succeeded)");
      } else {
        const s = await popupState(popup);
        await shot(popup, "09-popup-device-copied-credential-fails-closed");
        console.log(`      (copied credential lacked the PRF secret; failed closed: "${s.status}")`);
        assert.equal(await demoResult(site), "", "must not submit on failed device unlock");
      }
      if (!popup.isClosed()) await popup.close().catch(() => {});
    });

    async function expectRefusal(url, pattern, shotName) {
      await site.goto(url);
      const popup = await openPopupFor(site);
      const s = await popupState(popup);
      await shot(popup, shotName);
      await popup.close();
      assert.match(s.pageMsg, pattern);
      assert.equal(s.goDisabled, true, "button should be disabled");
      const vals = await site.$$eval("input", (els) => els.map((e) => e.value));
      assert.ok(vals.every((v) => v === ""), "page was modified");
    }

    await step("Two login forms: refused without remembered fields; Bob's remembered fields pick the personal form", async () => {
      await site.goto(`${A}/ambiguous.html`);
      let popup = await openPopupFor(site);
      const s0 = await popupState(popup);
      assert.match(s0.pageMsg, /2 login forms/);
      const pick = async (p, label) => {
        const id = await p.$$eval("#account option", (o, l) => o.find((x) => x.textContent === l).value, label);
        await p.select("#account", id);
        await p.click('input[name=method][value=password]');
        await p.type("#master", MASTER);
        await p.click("#go");
      };
      await pick(popup, "Alice (demo)"); // never filled before: no remembered fields
      await popup.waitForFunction(() => document.getElementById("status").classList.contains("err"), { timeout: 20000 });
      assert.match((await popupState(popup)).status, /no remembered fields/);
      await shot(popup, "10-refuse-ambiguous");
      assert.ok((await site.$$eval("input", (els) => els.map((e) => e.value))).every((v) => v === ""), "page was modified");
      await popup.close();

      popup = await openPopupFor(site);
      await pick(popup, "Bob (demo)"); // learned #email/#password on index.html in an earlier step
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in"), { timeout: 20000 });
      assert.match(await demoResult(site), /Signed in as bob@example\.test/);
      await shot(site, "19-site-ambiguous-filled-with-remembered-fields");
      if (!popup.isClosed()) await popup.close().catch(() => {});
    });
    await step("Refuses: sign-up form", () => expectRefusal(`${A}/signup.html`, /more than one password field|new password/, "11-refuse-signup"));
    await step("Refuses: form submits to another origin", () => expectRefusal(`${A}/external-action.html`, /submits to https:\/\/collector\.invalid/, "12-refuse-cross-origin-action"));
    await step("No accounts for http://127.0.0.1:8465 (same host, different origin)", () =>
      expectRefusal("http://127.0.0.1:8465/", /No saved accounts for http:\/\/127\.0\.0\.1:8465/, "13-no-match-127"));

    await step("Tab navigates to another origin after popup opens: refuses to fill", async () => {
      await site.goto(`${A}/`);
      const popup = await openPopupFor(site);
      const aliceId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent === "Alice (demo)").value);
      await popup.select("#account", aliceId);
      await popup.click('input[name=method][value=password]');
      await popup.type("#master", MASTER);
      // Navigate the tab in the background while the popup is open.
      await site.evaluate((u) => { location.href = u; }, `${B}/`);
      await site.waitForNavigation().catch(() => {});
      await popup.click("#go");
      await popup.waitForFunction(() => document.getElementById("status").classList.contains("err"), { timeout: 20000 });
      const s = await popupState(popup);
      await shot(popup, "14-refuse-origin-changed");
      assert.match(s.status, /navigated away|now http:\/\/localhost:8466|cannot access/);
      assert.equal(await demoResult(site), "");
      await popup.close();
    });

    await step("Subdomain: exact match listed first and preselected; parent-domain account fills on login.localhost", async () => {
      const SUB = "http://login.localhost:8465";
      await site.goto(`${SUB}/`);
      const popup = await openPopupFor(site);
      const st = await popup.evaluate(() => ({
        groups: [...document.querySelectorAll("#account optgroup")].map((g) => [g.label, [...g.children].map((o) => o.textContent)]),
        selected: document.getElementById("account").selectedOptions[0]?.textContent ?? null,
      }));
      await shot(popup, "17-popup-subdomain-groups");
      assert.deepEqual(st.groups, [["This site", ["Dave (demo)"]], ["Parent domain", ["Alice (demo) · localhost:8465", "Bob (demo) · localhost:8465"]]]);
      assert.equal(await popup.evaluate(() => document.getElementById("account-row").hidden), false, "several accounts: dropdown shown");
      assert.equal(st.selected, "Dave (demo)", "single exact match is preselected");
      const aliceId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent.startsWith("Alice")).value);
      // Dave's single exact match started device unlock by itself; choosing another account stops it.
      await popup.select("#account", aliceId);
      await popup.waitForFunction(() => /Device verification stopped/.test(document.getElementById("status").textContent), { timeout: 10000 });
      await popup.click('input[name=method][value=password]');
      await popup.type("#master", MASTER);
      await popup.waitForFunction(() => !document.getElementById("go").disabled);
      await popup.click("#go");
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in"), { timeout: 20000 });
      assert.match(await demoResult(site), /Signed in as alice@example\.test on http:\/\/login\.localhost:8465/);
      await shot(site, "18-site-subdomain-signed-in-alice");
      if (!popup.isClosed()) await popup.close().catch(() => {});
    });

    await step("Stay unlocked: second sign-in needs no password; key only in RAM session storage", async () => {
      // Turn the setting back on from the options page (this starts a session), then end it with the
      // popup's Lock link (the options page has no Lock button), so the
      // popup's own unlock is what starts the session below.
      const opt = await newQuietPage(browser);
      await opt.goto(extUrl("options.html"));
      await opt.waitForSelector("#locked:not([hidden])");
      await opt.type("#unlock-pw", MASTER);
      await opt.click("#unlock-form button[type=submit]");
      await opt.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
      await opt.click("#set-stay");
      await opt.waitForFunction(() => /Stay unlocked is on/.test(document.getElementById("msg").textContent), { timeout: 20000 });
      assert.ok(await sessionRecord(), "turning the setting on starts a session");
      await opt.close();
      await site.goto(`${A}/`);
      {
        const p = await openPopupFor(site);
        await p.waitForSelector("#session-row:not([hidden])");
        await p.click("#session-lock");
        await p.waitForSelector("#session-row[hidden]");
        await p.close();
      }
      assert.equal(await sessionRecord(), null, "popup Lock ends it");

      await site.goto(`${A}/`);
      let popup = await openPopupFor(site);
      const aliceId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent === "Alice (demo)").value);
      await popup.select("#account", aliceId);
      await popup.click('input[name=method][value=password]');
      await popup.type("#master", MASTER);
      await popup.click("#go");
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in as alice"), { timeout: 20000 });
      const rec = await sessionRecord();
      assert.ok(rec, "session should be cached");
      const ttl = rec.expiresAt - rec.createdAt;
      assert.equal(ttl, 3600000, "session lasts 1 hour");
      const local = await insp.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));
      assert.ok(!local.includes(rec.key), "vault key must never reach chrome.storage.local");
      if (!popup.isClosed()) await popup.close().catch(() => {});

      await site.goto(`${A}/`);
      popup = await openPopupFor(site);
      const st = await popup.evaluate(() => ({
        sessionShown: !document.getElementById("session-row").hidden,
        text: document.getElementById("session-text").textContent,
        methodHidden: document.getElementById("method-set").hidden,
        masterHidden: document.getElementById("master-row").hidden,
        button: document.getElementById("go").textContent,
      }));
      await shot(popup, "16-popup-unlocked-session");
      assert.ok(st.sessionShown && /Unlocked until/.test(st.text), "session indicator");
      assert.ok(st.methodHidden && st.masterHidden, "no unlock controls while unlocked");
      assert.equal(st.button, "Fill & sign in");
      const bobId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent === "Bob (demo)").value);
      await popup.select("#account", bobId);
      await popup.click("#go");
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in as bob"), { timeout: 20000 });
      if (!popup.isClosed()) await popup.close().catch(() => {});

      // The options page picks up the same session without asking for the password.
      const opt2 = await newQuietPage(browser);
      await opt2.goto(extUrl("options.html"));
      await opt2.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
      assert.match(await opt2.$eval("#session-until", (e) => e.textContent), /Unlocked until/);
      await opt2.close();
    });

    await step("Lock in the popup ends the session; next fill needs unlock", async () => {
      await site.goto(`${A}/`);
      const popup = await openPopupFor(site);
      await popup.click("#session-lock");
      await popup.waitForFunction(() => document.getElementById("session-row").hidden && !document.getElementById("method-set").hidden);
      assert.equal(await sessionRecord(), null);
      await popup.close();
    });

    await step("Expired session is treated as locked and wiped", async () => {
      await insp.evaluate(async () => {
        const v = (await chrome.storage.local.get("lv1.vault"))["lv1.vault"];
        await chrome.storage.session.set({ "lv1.session": { vaultId: v.vaultId, key: "AAAA", createdAt: Date.now() - 3600001, expiresAt: Date.now() - 1 } });
      });
      await site.goto(`${A}/`);
      const popup = await openPopupFor(site);
      assert.equal(await popup.$eval("#session-row", (e) => e.hidden), true, "expired session must not show as unlocked");
      assert.equal(await sessionRecord(), null, "expired record should be removed on read");
      await popup.close();
    });

    await step("Delete vault requires the master password (wrong one keeps the vault)", async () => {
      const opt = await newQuietPage(browser);
      await opt.goto(extUrl("options.html"));
      await opt.waitForSelector("#locked:not([hidden])");
      await opt.type("#unlock-pw", MASTER);
      await opt.click("#unlock-form button[type=submit]");
      await opt.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
      await opt.click("#delete-vault");
      await opt.waitForSelector("#delete-form:not([hidden])");
      await opt.type("#delete-pw", "not-the-master-password");
      await opt.click("#delete-form button[type=submit]");
      await opt.waitForFunction(() => document.getElementById("msg").classList.contains("err"), { timeout: 20000 });
      assert.match(await opt.$eval("#msg", (e) => e.textContent), /Wrong master password\. The vault was not deleted/);
      assert.ok(await opt.evaluate(async () => Boolean((await chrome.storage.local.get("lv1.vault"))["lv1.vault"])), "vault deleted by wrong password");
      await shot(opt, "15-delete-wrong-password");
      await opt.type("#delete-pw", MASTER);
      await opt.click("#delete-form button[type=submit]");
      await opt.waitForSelector("#setup:not([hidden])", { timeout: 20000 });
      assert.equal(await opt.evaluate(async () => (await chrome.storage.local.get("lv1.vault"))["lv1.vault"]), undefined);
      await opt.close();
    });

  } finally {
    await browser.close();
    try {
      await badgePhase();
    } finally {
      for (const s of servers) s.kill();
    }
  }
}

// ---- Phase 2: login-field detection + toolbar badge ----
// Chrome's site-permission prompt cannot be clicked in automation, so this phase loads a copy
// of the extension whose manifest pre-grants the demo sites, exactly the patterns the
// options page requests when the demo accounts are saved. Everything else is unchanged.
async function badgePhase() {
  console.log("\nPhase 2: field detection and toolbar badge (demo sites pre-granted)");
  const BUILD = path.join(ROOT, ".e2e-build/extension");
  await rm(path.join(ROOT, ".e2e-build"), { recursive: true, force: true });
  await cp(EXT, BUILD, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(BUILD, "manifest.json"), "utf8"));
  manifest.host_permissions = ["http://localhost:8465/*", "http://*.localhost:8465/*", "http://localhost:8466/*", "http://*.localhost:8466/*"];
  await writeFile(path.join(BUILD, "manifest.json"), JSON.stringify(manifest, null, 2));

  const browser = await puppeteer.launch({ headless: !process.env.HEADFUL, pipe: true, protocolTimeout: 60000, enableExtensions: [BUILD], args: ["--no-first-run"] });
  try {
    const ext = [...(await browser.extensions()).values()][0];
    const extUrl = (p) => `chrome-extension://${ext.id}/${p}`;
    const opt = (await browser.pages())[0] ?? (await browser.newPage());
    await opt.goto(extUrl("options.html"));
    await step("Badge phase: create vault and add demo accounts (site access granted)", async () => {
      await opt.waitForSelector("#setup:not([hidden])");
      await opt.type("#setup-pw", MASTER);
      await opt.type("#setup-pw2", MASTER);
      await opt.click("#setup-form button[type=submit]");
      await opt.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
      await addDemoAccounts(opt);
      const scripts = await opt.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map((c) => c.matches));
      assert.equal(scripts.length, 1, "detector registered");
      assert.ok(scripts[0].includes("http://*.localhost:8465/*"), "subdomain pattern registered");
    });

    const site = await browser.newPage();
    const badge = async () => opt.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const t = tabs.find((x) => x.url && /^http/.test(x.url));
      return t ? { text: await chrome.action.getBadgeText({ tabId: t.id }), title: await chrome.action.getTitle({ tabId: t.id }) } : null;
    });
    const expectBadge = async (url, text, ms = 4000) => {
      await site.goto(url);
      const t0 = Date.now();
      let b;
      while (Date.now() - t0 < ms) { b = await badge(); if (b?.text === text) break; await sleep(150); }
      assert.equal(b?.text, text, `badge on ${url}`);
      assert.ok((await site.$$eval("input", (els) => els.map((e) => e.value))).every((v) => v === ""), "detection must never fill");
      return b;
    };

    await step("Badge shows matching-account count when a password field is present", async () => {
      const b = await expectBadge(`${A}/`, "2");
      assert.match(b.title, /2 saved accounts for this site/);
      await expectBadge(`${B}/`, "1");
      await expectBadge("http://login.localhost:8465/", "3"); // Dave exact + Alice/Bob via parent
    });

    await step("Popup opens by itself when a login form appears on a site with saved accounts", async () => {
      const isPopup = (t) => t.url() === `chrome-extension://${opt.url().split("/")[2]}/popup.html`;
      for (const t of browser.targets().filter(isPopup)) await (await t.asPage())?.close().catch(() => {});
      await site.bringToFront();
      const targetP = browser.waitForTarget(isPopup, { timeout: 8000 });
      await site.goto(`${B}/`);
      const popup = await (await targetP).asPage();
      await popup.waitForFunction(() => document.getElementById("origin").textContent === "http://localhost:8466", { timeout: 8000 });
      assert.equal(await popup.$eval("#account-name", (e) => e.textContent), "Carol (demo)");
      assert.ok((await site.$$eval("input", (els) => els.map((e) => e.value))).every((v) => v === ""), "opening the popup fills nothing by itself (no device unlock here)");
      await shot(popup, "20-popup-opened-automatically");
      await popup.close().catch(() => {});
    });

    await step("No badge where site access was not granted (127.0.0.1)", async () => {
      await site.goto("http://127.0.0.1:8465/");
      await sleep(1200);
      assert.equal((await badge())?.text ?? "", "");
    });

    await step("Badge appears when a login form is added after load", async () => {
      await site.goto(`${A}/delayed.html`);
      await sleep(600);
      assert.equal((await badge())?.text, "", "no badge before the form appears");
      await site.waitForSelector('input[type="password"]', { timeout: 5000 });
      const t0 = Date.now();
      let b;
      while (Date.now() - t0 < 4000) { b = await badge(); if (b?.text === "2") break; await sleep(150); }
      assert.equal(b?.text, "2");
    });
  } finally {
    await browser.close();
  }
}

main()
  .catch((e) => { results.push({ name: "harness", ok: false, error: e.stack }); console.error(e); })
  .finally(async () => {
    const passed = results.filter((r) => r.ok).length;
    const lines = [
      "# End-to-end test results",
      "",
      `Run: ${new Date().toISOString()}. Browser: Chrome for Testing (Puppeteer). Real extension, loaded unpacked. Synthetic demo site on localhost.`,
      "Device unlock uses a CDP virtual authenticator (ctap2.1, internal transport, user verification, PRF).",
      "",
      `**${passed}/${results.length} passed**`,
      "",
      "| Result | Step | Time |",
      "|---|---|---|",
      ...results.map((r) => `| ${r.ok ? "PASS" : "FAIL"} | ${r.name}${r.error ? `<br><code>${r.error.replace(/\|/g, "\\|").split("\n")[0]}</code>` : ""} | ${r.ms ?? "-"} ms |`),
      "",
    ];
    await mkdir(path.join(ROOT, "docs/evidence"), { recursive: true });
    await writeFile(path.join(ROOT, "docs/evidence/e2e-results.md"), lines.join("\n"));
    console.log(`\n${passed}/${results.length} passed`);
    process.exitCode = passed === results.length ? 0 : 1;
  });
