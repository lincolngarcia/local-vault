import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryArea } from "../../extension/lib/storage.js";
import { createVault, unlockWithPassword, openEntries, saveEntries, normalizeEntry, loadRecord } from "../../extension/lib/vault.js";
import { startSession, resumeSession, sessionInfo, endSession, SESSION_STORAGE_KEY, SESSION_TTL_MS } from "../../extension/lib/session.js";
import { MIN_PBKDF2_ITERATIONS } from "../../extension/lib/crypto.js";

const MASTER = "correct-horse-demo-465";

async function setup() {
  const local = memoryArea();
  const session = memoryArea();
  const { record, vaultKey } = await createVault(local, MASTER, { iterations: MIN_PBKDF2_ITERATIONS });
  await saveEntries(local, record, vaultKey, [normalizeEntry({ origin: "http://localhost:8465", username: "alice", password: "Alice-demo-pass-1!" })]);
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  return { local, session, record: await loadRecord(local), clock };
}

test("start then resume gives a working, non-extractable key", async () => {
  const { session, record, clock } = await setup();
  const key = await unlockWithPassword(record, MASTER, { extractable: true });
  const info = await startSession(session, record, key, { now: clock.now });
  assert.equal(info.expiresAt - info.createdAt, SESSION_TTL_MS);
  const resumed = await resumeSession(session, record, { now: clock.now });
  assert.equal(resumed.extractable, false);
  assert.equal((await openEntries(record, resumed))[0].username, "alice");
});

test("session expires after 1 hour, is not extended by use, and the record is removed", async () => {
  const { session, record, clock } = await setup();
  await startSession(session, record, await unlockWithPassword(record, MASTER, { extractable: true }), { now: clock.now });
  clock.advance(SESSION_TTL_MS - 1000);
  assert.ok(await resumeSession(session, record, { now: clock.now }), "still valid just before expiry");
  clock.advance(1000);
  assert.equal(await resumeSession(session, record, { now: clock.now }), null);
  assert.equal(await session.get(SESSION_STORAGE_KEY), undefined);
  assert.equal(await sessionInfo(session, { now: clock.now }), null);
});

test("session for a different vault is rejected and removed", async () => {
  const { session, record, clock } = await setup();
  await startSession(session, record, await unlockWithPassword(record, MASTER, { extractable: true }), { now: clock.now });
  const other = { ...record, vaultId: "b3RoZXItdmF1bHQ=" };
  assert.equal(await resumeSession(session, other, { now: clock.now }), null);
  assert.equal(await session.get(SESSION_STORAGE_KEY), undefined);
});

test("endSession locks", async () => {
  const { session, record, clock } = await setup();
  await startSession(session, record, await unlockWithPassword(record, MASTER, { extractable: true }), { now: clock.now });
  await endSession(session);
  assert.equal(await resumeSession(session, record, { now: clock.now }), null);
});

test("non-extractable key cannot start a session; stored record holds no password", async () => {
  const { session, record, clock } = await setup();
  await assert.rejects(startSession(session, record, await unlockWithPassword(record, MASTER), { now: clock.now }));
  await startSession(session, record, await unlockWithPassword(record, MASTER, { extractable: true }), { now: clock.now });
  const raw = session._raw.get(SESSION_STORAGE_KEY);
  assert.ok(!raw.includes(MASTER));
  assert.ok(!raw.includes("Alice-demo-pass-1!"));
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ["createdAt", "expiresAt", "key", "vaultId"]);
});
