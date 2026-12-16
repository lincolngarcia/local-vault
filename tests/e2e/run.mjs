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
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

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

    // One tab for extension pages (options and, later, the detached popup). The virtual
    // authenticator is attached to this tab.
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

    await step("Add synthetic demo accounts", async () => {
      await mgr.click("#load-demo");
      await mgr.waitForFunction(() => document.querySelectorAll("#rows tr").length === 3);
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

    await step("chrome.storage.local contains only ciphertext + slot metadata", async () => {
      const raw = await mgr.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));
      await writeFile(path.join(ROOT, "docs/evidence/storage-dump.json"), JSON.stringify(JSON.parse(raw), null, 2) + "\n");
      for (const secret of [MASTER, "Alice-demo-pass-1!", "Bob-demo-pass-2!", "Carol-demo-pass-3!", "alice@example.test", "localhost"]) {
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
      await popup.click("#stay"); // opt out: this step checks the one-shot path
      await shot(popup, "05-popup-password-ready");
      await popup.click("#go");
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in"), { timeout: 20000 });
      assert.match(await demoResult(site), /Signed in as bob@example\.test on http:\/\/localhost:8465/);
      assert.equal(await sessionRecord(), null, "unchecked 'stay unlocked' must not cache the key");
      await shot(site, "06-site-signed-in-bob-password");
      if (!popup.isClosed()) await popup.close().catch(() => {});
    });

    await step("Single match on :8466 is preselected; device path signs in as Carol", async () => {
      await site.goto(`${B}/`);
      // Detached mode ("Open in window"), so the device prompt runs in the tab that has
      // the virtual authenticator. The activeTab grant comes from a real action click.
      const popup = await openPopupFor(site);
      const s = await popupState(popup);
      await shot(popup, "07-popup-8466-preselected-device");
      assert.equal(s.selected, "Carol (demo)");
      assert.equal(s.deviceDisabled, false, "device method should be enabled");
      const siteTabId = await popup.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
      await popup.close();
      console.log(`      site tab id ${siteTabId}; opening detached popup in the authenticator tab`);
      await mgr.bringToFront(); // WebAuthn requires a focused document
      await mgr.goto(extUrl(`popup.html?tabId=${siteTabId}`));
      await mgr.waitForFunction(() => !document.getElementById("go").disabled, { timeout: 10000 });
      const d = await popupState(mgr);
      assert.equal(d.selected, "Carol (demo)");
      assert.equal(await mgr.evaluate(() => document.querySelector('input[name=method][value=device]').checked), true, "device method should be the default when set up");
      await mgr.click("#stay"); // opt out so later steps still exercise unlock
      await mgr.click("#go");
      await site.waitForFunction(() => document.getElementById("result").textContent.includes("Signed in"), { timeout: 20000 });
      assert.match(await demoResult(site), /Signed in as carol@example\.test on http:\/\/localhost:8466/);
      await shot(site, "08-site-signed-in-carol-device");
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
      await popup.click("#stay");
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

    await step("Refuses: two login forms (ambiguous)", () => expectRefusal(`${A}/ambiguous.html`, /2 login forms/, "10-refuse-ambiguous"));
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

    await step("Stay unlocked: second sign-in needs no password; key only in RAM session storage", async () => {
      await site.goto(`${A}/`);
      let popup = await openPopupFor(site);
      const aliceId = await popup.$$eval("#account option", (o) => o.find((x) => x.textContent === "Alice (demo)").value);
      await popup.select("#account", aliceId);
      await popup.click('input[name=method][value=password]');
      assert.equal(await popup.$eval("#stay", (e) => e.checked), true, "stay unlocked should default to on");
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
      const opt = await browser.newPage();
      await opt.goto(extUrl("options.html"));
      await opt.waitForSelector("#unlocked:not([hidden])", { timeout: 20000 });
      assert.match(await opt.$eval("#session-until", (e) => e.textContent), /Unlocked until/);
      await opt.close();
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
      const opt = await browser.newPage();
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
    for (const s of servers) s.kill();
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
