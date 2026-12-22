import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LabStore, canonicalJson, gitInfo, hashOf, parseJson, SCHEMA_VERSION } from "../src/store.js";

const GIT = { commit: "abc123", dirty: false };

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-store-"));
  return { dir, file: path.join(dir, "lab.db") };
}

const strategy = (count, extra = {}) => ({ count, fitness: count ? 100 : null, deaths: 0, kills: 0, betrayals: 0, giftsGiven: 0, giftsRepaid: 0, ejects: 0, foodIncome: 0, giftIncome: 0, killIncome: 0, ...extra });
const generation = (overrides = {}) => ({ strategies: [strategy(25), strategy(25), strategy(25), strategy(25)], partnerships: [], separations: 0, ms: 5, ...overrides });

function sweepWithRun(store, { generations = 3 } = {}) {
  const sweepId = store.createSweep({ name: "t", preset: null, config: { a: 1 }, git: GIT });
  store.ensureRuns(sweepId, [{ killerGain: 0.5, meanPartnership: 60, seed: 1, generations, config: { c: 1 }, labels: [0, 1, 2, 3] }], GIT.commit);
  return { sweepId, run: store.pendingRuns(sweepId)[0] };
}

test("configs are hashed as text with sorted keys, so equal configs are equal and any change is a different one", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), canonicalJson({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  assert.equal(hashOf({ a: 1, b: 2 }), hashOf({ b: 2, a: 1 }));
  assert.notEqual(hashOf({ a: 1, b: 2 }), hashOf({ a: 1, b: 3 }));
  assert.notEqual(hashOf({ a: 1 }), hashOf({ a: "1" }));
  assert.match(hashOf({}), /^[0-9a-f]{16}$/);
});

test("Infinity and NaN, which JSON cannot hold, survive a config's round trip", () => {
  const config = { never: Infinity, down: -Infinity, none: NaN, nested: [1, { inf: Infinity }], text: "ok" };
  const back = parseJson(canonicalJson(config));
  assert.equal(back.never, Infinity);
  assert.equal(back.down, -Infinity);
  assert.ok(Number.isNaN(back.none));
  assert.equal(back.nested[1].inf, Infinity);
  assert.equal(back.text, "ok");
  assert.notEqual(hashOf({ x: Infinity }), hashOf({ x: null }), "never is not the same config as nothing");
});

test("git info names the commit of this code", () => {
  const info = gitInfo();
  assert.match(info.commit, /^[0-9a-f]{40}$/);
  assert.equal(typeof info.dirty, "boolean");
  assert.deepEqual(gitInfo(os.tmpdir()), { commit: "unknown", dirty: null }, "outside a repository there is nothing to record");
});

test("a store is created with its tables, reopens with its data, and refuses a newer schema", () => {
  const { file } = tempFile();
  const a = new LabStore(file);
  a.createSweep({ name: "first", config: { x: Infinity }, git: GIT });
  a.close();
  const b = new LabStore(file);
  assert.equal(b.findSweep("first").config.x, Infinity);
  assert.equal(b.db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  b.close();
  const raw = new DatabaseSync(file);
  raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  raw.close();
  assert.throws(() => new LabStore(file), /newer version/);
});

test("a sweep has a unique name, a config, its hash and the commit it was made at", () => {
  const store = new LabStore(":memory:");
  const id = store.createSweep({ name: "s", preset: "smoke", config: { grid: [1, 2] }, git: { commit: "deadbeef", dirty: true } });
  const sweep = store.findSweep("s");
  assert.equal(sweep.id, id);
  assert.deepEqual(store.findSweep(id).config, { grid: [1, 2] });
  assert.equal(sweep.config_hash, hashOf({ grid: [1, 2] }));
  assert.equal(sweep.git_commit, "deadbeef");
  assert.equal(sweep.git_dirty, 1);
  assert.equal(sweep.preset, "smoke");
  assert.equal(store.findSweep("nope"), null);
  assert.throws(() => store.createSweep({ name: "s", config: {}, git: GIT }), /UNIQUE/);
});

test("a run keeps its full config, the hash of it, its seed and the commit, and a cell's seeds share the hash", () => {
  const store = new LabStore(":memory:");
  const id = store.createSweep({ name: "s", config: {}, git: GIT });
  const cell = (killerGain, meanPartnership, seed) => ({ killerGain, meanPartnership, seed, generations: 2, config: { killerGain, meanPartnershipSeconds: meanPartnership, rules: { x: Infinity } }, labels: [0, 1] });
  const added = store.ensureRuns(id, [cell(0, 15, 1), cell(0, 15, 2), cell(1, Infinity, 1)], "c1");
  assert.equal(added, 3);
  assert.equal(store.ensureRuns(id, [cell(0, 15, 1), cell(0, 15, 2), cell(1, Infinity, 1)], "c2"), 0, "asking again adds nothing");
  const rows = store.db.prepare("SELECT * FROM runs ORDER BY id").all();
  assert.equal(rows[0].config_hash, rows[1].config_hash);
  assert.notEqual(rows[0].config_hash, rows[2].config_hash);
  assert.deepEqual(parseJson(rows[2].config), cell(1, Infinity, 1).config);
  assert.equal(rows[2].mean_partnership, Infinity, "a cell that never separates is stored as it is");
  assert.deepEqual(rows.map((r) => [r.seed, r.git_commit]), [[1, "c1"], [2, "c1"], [1, "c1"]]);
});

test("a generation and its checkpoint are stored together, and the run is then one generation further", () => {
  const store = new LabStore(":memory:");
  const { run } = sweepWithRun(store);
  store.recordGeneration(
    run.id,
    0,
    generation({
      strategies: [strategy(30, { fitness: 120.5, giftsGiven: 7 }), strategy(20), strategy(25), strategy(25)],
      partnerships: [{ reason: "separation", betrayer: 0, n: 3, durSum: 90.5, exchSum: 9, massSum: 1800, massN: 9 }],
      separations: 4,
    }),
    [0, 0, 1, 2],
  );
  const after = store.pendingRuns(run.sweepId ?? store.findSweep("t").id)[0];
  assert.equal(after.completed, 1);
  assert.deepEqual(after.labels, [0, 0, 1, 2]);
  const stat = store.db.prepare("SELECT * FROM strategy_stats WHERE strategy = 0").get();
  assert.deepEqual([stat.count, stat.fitness, stat.gifts_given], [30, 120.5, 7]);
  const part = store.db.prepare("SELECT * FROM partnership_stats").get();
  assert.deepEqual([part.reason, part.betrayer, part.n, part.duration, part.exchanges, part.mass, part.mass_n], ["separation", 0, 3, 90.5, 9, 1800, 9]);
  assert.equal(store.db.prepare("SELECT separations FROM generations").get().separations, 4);
});

test("a generation that cannot be stored in full is not stored at all", () => {
  const store = new LabStore(":memory:");
  const { run } = sweepWithRun(store);
  const broken = generation({ strategies: [strategy(25), strategy(25), strategy(25), { ...strategy(25), deaths: null }] }); // the fourth row violates NOT NULL
  assert.throws(() => store.recordGeneration(run.id, 0, broken, [3, 3, 3, 3]), /NOT NULL/);
  const count = (table) => store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  assert.deepEqual([count("generations"), count("strategy_stats"), count("partnership_stats")], [0, 0, 0]);
  const state = store.db.prepare("SELECT completed, labels FROM runs").get();
  assert.equal(state.completed, 0);
  assert.equal(state.labels, "[0,1,2,3]", "and the checkpoint did not move");
});

test("generations are stored in order and once: a repeat or a gap is refused", () => {
  const store = new LabStore(":memory:");
  const { run } = sweepWithRun(store);
  assert.throws(() => store.recordGeneration(run.id, 1, generation(), [0]), /cannot store generation 1/);
  store.recordGeneration(run.id, 0, generation(), [0]);
  assert.throws(() => store.recordGeneration(run.id, 0, generation(), [0]), /cannot store generation 0/);
  assert.throws(() => store.recordGeneration(999, 0, generation(), [0]), /no run 999/);
  store.recordGeneration(run.id, 1, generation(), [1]);
});

test("a run is finished when it has stored all its generations, and is no longer pending", () => {
  const store = new LabStore(":memory:");
  const { sweepId, run } = sweepWithRun(store, { generations: 2 });
  assert.equal(store.pendingRuns(sweepId).length, 1);
  store.recordGeneration(run.id, 0, generation(), [0]);
  assert.equal(store.db.prepare("SELECT finished_at FROM runs").get().finished_at, null);
  store.recordGeneration(run.id, 1, generation(), [1]);
  assert.notEqual(store.db.prepare("SELECT finished_at FROM runs").get().finished_at, null);
  assert.deepEqual(store.pendingRuns(sweepId), []);
});

test("pending runs come one seed at a time across the cells, so that every cell fills in together", () => {
  const store = new LabStore(":memory:");
  const id = store.createSweep({ name: "s", config: {}, git: GIT });
  const runs = [];
  // Stored cell by cell, so that the order they come back in is the store's doing and not the order they went in.
  for (const [g, l] of [[1, 240], [0, 15], [1, 15], [0, 240]]) for (const seed of [3, 1, 2]) runs.push({ killerGain: g, meanPartnership: l, seed, generations: 1, config: {}, labels: [] });
  store.ensureRuns(id, runs, "c");
  const pending = store.pendingRuns(id);
  assert.deepEqual(pending.map((r) => r.seed), [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
  assert.deepEqual(pending.slice(0, 4).map((r) => [r.killerGain, r.meanPartnership]), [[0, 15], [0, 240], [1, 15], [1, 240]]);
});

test("a run records every commit that worked on it, once each", () => {
  const store = new LabStore(":memory:");
  const { run } = sweepWithRun(store);
  store.startRun(run.id, "abc123");
  store.startRun(run.id, "def456");
  store.startRun(run.id, "def456");
  store.startRun(run.id, "abc123");
  assert.equal(store.db.prepare("SELECT git_commit FROM runs").get().git_commit, "abc123,def456");
  assert.notEqual(store.db.prepare("SELECT started_at FROM runs").get().started_at, null);
});

test("another process can read a store that is being written to, but not change it", () => {
  const { file } = tempFile();
  const writer = new LabStore(file);
  const { sweepId, run } = sweepWithRun(writer);
  writer.recordGeneration(run.id, 0, generation(), [0]);
  const reader = new LabStore(file, { readonly: true });
  assert.equal(reader.findSweep("t").id, sweepId);
  assert.equal(reader.db.prepare("SELECT COUNT(*) AS n FROM strategy_stats").get().n, 4);
  writer.recordGeneration(run.id, 1, generation(), [0]); // and sees the next generation when it is stored
  assert.equal(reader.db.prepare("SELECT completed FROM runs").get().completed, 2);
  assert.throws(() => reader.createSweep({ name: "x", config: {}, git: GIT }), /readonly/i);
  assert.throws(() => reader.db.exec("DELETE FROM runs"), /readonly/i);
  reader.close();
  writer.close();
  assert.throws(() => new LabStore(path.join(path.dirname(file), "missing.db"), { readonly: true }));
});

test("deleting a sweep removes its runs and everything stored for them", () => {
  const store = new LabStore(":memory:");
  const { sweepId, run } = sweepWithRun(store);
  store.recordGeneration(run.id, 0, generation({ partnerships: [{ reason: "inactivity", betrayer: 0, n: 1, durSum: 40, exchSum: 2, massSum: 200, massN: 2 }] }), [0]);
  store.db.prepare("DELETE FROM sweeps WHERE id = ?").run(sweepId);
  for (const table of ["runs", "generations", "strategy_stats", "partnership_stats"]) assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
});
