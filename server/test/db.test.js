import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CONFIG } from "@arena/shared";
import { Store } from "../src/db.js";

const account = (store, handle) => store.createAccount({ handle, salt: Buffer.alloc(16, 1), hash: Buffer.alloc(64, 2), token: `ba_${handle}` });

test("a config version is the same for the same rules, whatever the key order, and new when a rule changes", () => {
  const store = new Store(":memory:");
  try {
    const a = store.configVersion(CONFIG);
    assert.equal(store.configVersion(structuredClone(CONFIG)), a);
    const reordered = Object.fromEntries(Object.entries(CONFIG).reverse());
    assert.equal(store.configVersion(reordered), a, "key order doesn't matter");
    const tweaked = structuredClone(CONFIG);
    tweaked.eat.massRatio = 1.3;
    const b = store.configVersion(tweaked);
    assert.notEqual(b, a);
    assert.equal(store.configVersion(tweaked), b);
    // the experiment's numbers are not rules of the game: the arena's lives are not told apart by them
    const experiment = structuredClone(CONFIG);
    experiment.lab.population += 1;
    experiment.lab.dashboard.pollSecondsIdle += 1;
    experiment.lab.grid.killerGain = [0, 1];
    assert.equal(store.configVersion(experiment), a);
    const without = structuredClone(CONFIG);
    delete without.lab;
    assert.equal(store.configVersion(without), a, "or by there being none");
  } finally {
    store.close();
  }
});

test("lives left open by a crash are closed as 'restart' on the next start", () => {
  const store = new Store(":memory:");
  try {
    const id = account(store, "someone");
    const s = store.insertStrategy({ accountId: id, name: "S", source: "x", key: "k" });
    const config = store.configVersion(CONFIG);
    const open = store.insertLife({ accountId: id, strategyId: s.id, configVersion: config, spawnedAt: 1000 });
    const done = store.insertLife({ accountId: id, strategyId: s.id, configVersion: config, spawnedAt: 2000 });
    store.finishLife(done, { diedAt: 3000, peakMass: 150, finalMass: 120, kills: 1, cause: "eaten", killer: { name: "K" }, trace: [[0, 1, 2, 100]], mem: "{}", prints: ["a"] });

    assert.equal(store.endStaleLives(5000), 1, "only the open life is touched");
    const life = store.lifeById(open);
    assert.equal(life.cause, "restart");
    assert.equal(life.died_at, 5000);
    assert.equal(store.lifeById(done).cause, "eaten");
    assert.equal(store.endStaleLives(6000), 0, "nothing left to close");
  } finally {
    store.close();
  }
});

test("strategy versions count up per name and account, and identical source is found again", () => {
  const store = new Store(":memory:");
  try {
    const a = account(store, "alice");
    const b = account(store, "bob");
    const v1 = store.insertStrategy({ accountId: a, name: "Same", source: "one", key: "k1" });
    const v2 = store.insertStrategy({ accountId: a, name: "Same", source: "two", key: "k2" });
    const other = store.insertStrategy({ accountId: a, name: "Other", source: "three", key: "k3" });
    const theirs = store.insertStrategy({ accountId: b, name: "Same", source: "one", key: "k1" });
    assert.deepEqual([v1.version, v2.version, other.version, theirs.version], [1, 2, 1, 1]);
    assert.equal(store.strategyBySource(a, "k1", "one").id, v1.id);
    assert.equal(store.strategyBySource(a, "k1", "different text, same key"), undefined, "the key is a lookup aid, the source decides");
    assert.equal(store.strategyBySource(b, "k2", "two"), undefined, "other accounts' strategies are not found");
  } finally {
    store.close();
  }
});

test("sessions expire, and handles are unique regardless of case", () => {
  const store = new Store(":memory:");
  try {
    const id = account(store, "Casey");
    assert.throws(() => account(store, "casey"), /UNIQUE/);
    assert.equal(store.accountByHandle("CASEY").id, id);
    store.createSession("hash1", id, 10_000);
    assert.equal(store.sessionAccount("hash1", 9_999).id, id);
    assert.equal(store.sessionAccount("hash1", 10_000), undefined, "expired");
    store.createSession("hash2", id, 50_000);
    store.purgeSessions(20_000);
    assert.equal(store.sessionAccount("hash1", 1), undefined, "purged");
    assert.equal(store.sessionAccount("hash2", 20_001).id, id);
    store.deleteSession("hash2");
    assert.equal(store.sessionAccount("hash2", 1), undefined);
  } finally {
    store.close();
  }
});

test("the first account is the admin and nobody after it is", () => {
  const store = new Store(":memory:");
  try {
    const first = account(store, "first");
    const second = account(store, "second");
    assert.equal(store.accountById(first).is_admin, 1);
    assert.equal(store.accountById(second).is_admin, 0);
    assert.equal(store.accountByHandle("second").is_admin, 0);
  } finally {
    store.close();
  }
});

test("a database from before the admin role gets the column once, and its first account becomes the admin", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arena-migrate-"));
  const file = path.join(dir, "old.db");
  try {
    // an accounts table as the first version of the server made it
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE accounts (
      id INTEGER PRIMARY KEY, handle TEXT NOT NULL UNIQUE COLLATE NOCASE, pw_salt BLOB NOT NULL,
      pw_hash BLOB NOT NULL, api_token TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)`);
    const insert = old.prepare("INSERT INTO accounts (handle, pw_salt, pw_hash, api_token, created_at) VALUES (?, ?, ?, ?, ?)");
    for (const handle of ["early", "later"]) insert.run(handle, Buffer.alloc(16), Buffer.alloc(64), `ba_${handle}`, 1);
    old.close();

    let store = new Store(file);
    assert.equal(store.accountByHandle("early").is_admin, 1, "the first account to register");
    assert.equal(store.accountByHandle("later").is_admin, 0);
    const newcomer = account(store, "newcomer");
    assert.equal(store.accountById(newcomer).is_admin, 0, "and nobody else is promoted");
    store.db.exec("UPDATE accounts SET is_admin = 0 WHERE handle = 'early'; UPDATE accounts SET is_admin = 1 WHERE handle = 'later'");
    store.close();

    store = new Store(file); // the migration has run; it must not run again
    assert.equal(store.accountByHandle("early").is_admin, 0);
    assert.equal(store.accountByHandle("later").is_admin, 1);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("settings are kept as text and can be changed", () => {
  const store = new Store(":memory:");
  try {
    assert.equal(store.getSetting("bots"), null);
    store.setSetting("bots", '{"hunter":2}');
    assert.equal(store.getSetting("bots"), '{"hunter":2}');
    store.setSetting("bots", "{}");
    assert.equal(store.getSetting("bots"), "{}");
  } finally {
    store.close();
  }
});
