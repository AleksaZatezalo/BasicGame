import test from "node:test";
import assert from "node:assert/strict";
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
