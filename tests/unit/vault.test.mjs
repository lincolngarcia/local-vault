import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryArea, VAULT_STORAGE_KEY } from "../../extension/lib/storage.js";
import {
  createVault, loadRecord, unlockWithPassword, unlockWithPrf, addWebAuthnSlot, saveEntries,
  openEntries, normalizeEntry, matchingAccounts, entryForFill, changeMasterPassword, VaultError,
  getSettings, updateSettings, rememberFields, sanitizeFields,
} from "../../extension/lib/vault.js";
import { DEMO_ENTRIES } from "../fixtures/demo-entries.js";
import { randomBytes } from "../../extension/lib/bytes.js";
import { MIN_PBKDF2_ITERATIONS } from "../../extension/lib/crypto.js";

// Minimum iteration count keeps the tests fast; the extension uses 600,000.
const ITER = { iterations: MIN_PBKDF2_ITERATIONS };
const MASTER = "correct-horse-demo-465";

async function demoVault() {
  const area = memoryArea();
  const { record, vaultKey } = await createVault(area, MASTER, ITER);
  const entries = DEMO_ENTRIES.map((e, i) => normalizeEntry(e, i));
  await saveEntries(area, record, vaultKey, entries);
  const prfSalt = randomBytes(32);
  const prfOutput = randomBytes(32); // stands in for the authenticator's PRF result
  await addWebAuthnSlot(area, record, vaultKey, { credentialId: "Y3JlZC1pZA", prfSalt, prfOutput });
  return { area, entries, prfOutput };
}

const reject = (code) => (e) => e instanceof VaultError && e.code === code;

test("master password unlocks; wrong password does not", async () => {
  const { area, entries } = await demoVault();
  const record = await loadRecord(area);
  const key = await unlockWithPassword(record, MASTER);
  assert.deepEqual(await openEntries(record, key), entries);
  await assert.rejects(unlockWithPassword(record, MASTER + "x"), reject("wrong-password"));
});

test("PRF slot unlocks the same single vault; wrong PRF output does not", async () => {
  const { area, entries, prfOutput } = await demoVault();
  const record = await loadRecord(area);
  const key = await unlockWithPrf(record, prfOutput);
  assert.deepEqual(await openEntries(record, key), entries);
  await assert.rejects(unlockWithPrf(record, randomBytes(32)), reject("prf-mismatch"));
  // One ciphertext for all accounts, two slots wrapping one key.
  assert.deepEqual(Object.keys(record.slots).sort(), ["password", "webauthn"]);
  assert.equal(typeof record.data.ct, "string");
  assert.notEqual(record.slots.password.salt, record.slots.webauthn.hkdfSalt);
});

test("storage holds no plaintext secrets, usernames or origins", async () => {
  const { area, entries } = await demoVault();
  const raw = area._raw.get(VAULT_STORAGE_KEY);
  for (const e of entries) {
    assert.ok(!raw.includes(e.password), "password leaked");
    assert.ok(!raw.includes(e.username), "username leaked");
    assert.ok(!raw.includes(e.origin), "origin leaked");
    assert.ok(!raw.includes("localhost"), "host leaked");
  }
  assert.ok(!raw.includes(MASTER), "master password leaked");
});

test("exact-origin account matching before unlock", async () => {
  const { area } = await demoVault();
  const record = await loadRecord(area);
  const labels = async (o) => (await matchingAccounts(record, o)).map((a) => a.label);
  assert.deepEqual(await labels("http://localhost:8465/index.html"), ["Alice (demo)", "Bob (demo)"]);
  assert.deepEqual(await labels("http://localhost:8466/"), ["Carol (demo)"]);
  assert.deepEqual(await labels("http://127.0.0.1:8465/"), []);
  assert.deepEqual(await labels("https://localhost:8465/"), []);
});

test("tampering with the account index is detected after unlock", async () => {
  const { area } = await demoVault();
  const record = await loadRecord(area);
  const key = await unlockWithPassword(record, MASTER);
  // Attacker relabels Carol's (port 8466) entry so it shows up on port 8465.
  const carol = record.index.entries[2];
  carol.tag = record.index.entries[0].tag;
  assert.equal((await matchingAccounts(record, "http://localhost:8465")).length, 3);
  await assert.rejects(openEntries(record, key), reject("tampered"));
  await assert.rejects(entryForFill(record, key, carol.id, "http://localhost:8465"), reject("tampered"));
});

test("entryForFill refuses an account for a different origin", async () => {
  const { area, entries } = await demoVault();
  const record = await loadRecord(area);
  const key = await unlockWithPassword(record, MASTER);
  const carol = entries[2];
  await assert.rejects(entryForFill(record, key, carol.id, "http://localhost:8465"), reject("origin-mismatch"));
  const ok = await entryForFill(record, key, carol.id, "http://localhost:8466/login");
  assert.equal(ok.username, "carol@example.test");
});

test("tampered slot metadata fails closed", async () => {
  const { area, prfOutput } = await demoVault();
  const record = await loadRecord(area);
  const lowered = structuredClone(record);
  lowered.slots.password.iterations = MIN_PBKDF2_ITERATIONS + 1; // AAD binds the count
  await assert.rejects(unlockWithPassword(lowered, MASTER), reject("wrong-password"));
  const tooLow = structuredClone(record);
  tooLow.slots.password.iterations = 1000;
  await assert.rejects(unlockWithPassword(tooLow, MASTER), reject("bad-slot"));
  const moved = structuredClone(record);
  moved.slots.webauthn.credentialId = "b3RoZXI"; // AAD binds the credential id
  await assert.rejects(unlockWithPrf(moved, prfOutput), reject("prf-mismatch"));
});

test("changing the master password keeps the vault and the device slot", async () => {
  const { area, entries, prfOutput } = await demoVault();
  let record = await loadRecord(area);
  const key = await unlockWithPassword(record, MASTER, { extractable: true });
  await changeMasterPassword(area, record, key, "a-new-master-password", ITER);
  record = await loadRecord(area);
  await assert.rejects(unlockWithPassword(record, MASTER), reject("wrong-password"));
  assert.deepEqual(await openEntries(record, await unlockWithPassword(record, "a-new-master-password")), entries);
  assert.deepEqual(await openEntries(record, await unlockWithPrf(record, prfOutput)), entries);
});

test("popup-path vault key is not extractable", async () => {
  const { area } = await demoVault();
  const record = await loadRecord(area);
  const key = await unlockWithPassword(record, MASTER);
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", key));
});

test("weak master password and duplicate vault are rejected", async () => {
  const area = memoryArea();
  await assert.rejects(createVault(area, "short", ITER), reject("weak-password"));
  await createVault(area, MASTER, ITER);
  await assert.rejects(createVault(area, MASTER, ITER), reject("exists"));
});

test("normalizeEntry validates origin and password", () => {
  assert.throws(() => normalizeEntry({ origin: "ftp://x", password: "p" }), reject("bad-entry"));
  assert.throws(() => normalizeEntry({ origin: "https://x.test", password: "" }), reject("bad-entry"));
  const e = normalizeEntry({ origin: "https://x.test/login", username: "u", password: "p" }, 4);
  assert.equal(e.origin, "https://x.test");
  assert.equal(e.label, "Account 5");
});

test("subdomain matching: exact first, parent-domain accounts after; fill allowed only for real matches", async () => {
  const { area, entries } = await demoVault();
  const record = await loadRecord(area);
  const found = await matchingAccounts(record, "http://login.localhost:8465/");
  assert.deepEqual(found.map((a) => [a.label, a.match]), [["Dave (demo)", "exact"], ["Alice (demo)", "subdomain"], ["Bob (demo)", "subdomain"]]);
  assert.equal(found[1].savedOrigin, "http://localhost:8465");
  // Child accounts never show on the parent; other ports never match.
  assert.deepEqual((await matchingAccounts(record, "http://localhost:8465")).map((a) => a.label), ["Alice (demo)", "Bob (demo)"]);
  assert.deepEqual(await matchingAccounts(record, "http://login.localhost:8466"), [{ id: entries[2].id, label: "Carol (demo)", match: "subdomain", savedOrigin: "http://localhost:8466" }]);

  const key = await unlockWithPassword(record, MASTER);
  const alice = entries[0];
  const dave = entries[3];
  assert.equal((await entryForFill(record, key, alice.id, "http://login.localhost:8465")).username, "alice@example.test");
  await assert.rejects(entryForFill(record, key, dave.id, "http://localhost:8465"), reject("origin-mismatch")); // child on parent
  await assert.rejects(entryForFill(record, key, alice.id, "http://login.localhost:8466"), reject("origin-mismatch")); // port
});

test("settings default to stay-unlocked, are saved, and are authenticated", async () => {
  const { area, entries } = await demoVault();
  let record = await loadRecord(area);
  assert.equal(getSettings(record).stayUnlocked, true);
  const key = await unlockWithPassword(record, MASTER);
  await updateSettings(area, record, key, { stayUnlocked: false });
  record = await loadRecord(area);
  assert.equal(getSettings(record).stayUnlocked, false);
  assert.deepEqual(await openEntries(record, key), entries);
  // Flipping or deleting the stored setting is detected after unlock.
  const flipped = structuredClone(record);
  flipped.settings.stayUnlocked = true;
  await assert.rejects(openEntries(flipped, key), reject("tampered"));
  const removed = structuredClone(record);
  delete removed.settings;
  await assert.rejects(openEntries(removed, key), reject("tampered"));
});

test("remembered fields: sanitized, stored encrypted, replaced when stale, kept by normalizeEntry", async () => {
  const { area, entries } = await demoVault();
  let record = await loadRecord(area);
  const key = await unlockWithPassword(record, MASTER);
  const alice = entries[0];
  assert.equal(await rememberFields(area, record, key, alice.id, { username: { id: "email" }, password: { bogus: 1 } }), false, "malformed");
  assert.equal(await rememberFields(area, record, key, alice.id, { username: { id: "email" }, password: { id: "password" } }), true);
  record = await loadRecord(area);
  const learned = (await openEntries(record, key)).find((e) => e.id === alice.id);
  assert.deepEqual(learned.fields, { username: { id: "email" }, password: { id: "password" } });
  assert.ok(!area._raw.get("lv1.vault").includes('"email"'), "field ids are inside the ciphertext");
  // The same fields again change nothing; different ones (stale fields, healed by a heuristic
  // fill) replace them; a stale record is ignored.
  assert.equal(await rememberFields(area, record, key, alice.id, { username: { id: "email" }, password: { id: "password" } }), false);
  assert.equal(await rememberFields(area, record, key, alice.id, { username: { id: "x" }, password: { id: "y" } }), true);
  record = await loadRecord(area);
  assert.deepEqual((await openEntries(record, key)).find((e) => e.id === alice.id).fields, { username: { id: "x" }, password: { id: "y" } });
  assert.equal(await rememberFields(area, { ...record, updatedAt: "old" }, key, entries[1].id, { username: { id: "a" }, password: { id: "b" } }), false);
  // Editing the entry keeps (or clears) them.
  assert.deepEqual(normalizeEntry(learned).fields, learned.fields);
  assert.equal(normalizeEntry({ ...learned, fields: null }).fields, undefined);
  assert.equal(sanitizeFields({ username: { id: "a".repeat(201) }, password: { id: "p" } }), null);
});
