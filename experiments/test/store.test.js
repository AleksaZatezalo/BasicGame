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

// ---- schema version 2 ---------------------------------------------------------------------------------

// The schema of version 1, as the first release of the lab created it.
const V1 = `
CREATE TABLE sweeps (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, preset TEXT, config TEXT NOT NULL, config_hash TEXT NOT NULL, git_commit TEXT NOT NULL, git_dirty INTEGER, created_at TEXT NOT NULL);
CREATE TABLE runs (id INTEGER PRIMARY KEY, sweep_id INTEGER NOT NULL REFERENCES sweeps(id) ON DELETE CASCADE, killer_gain REAL NOT NULL, mean_partnership REAL NOT NULL, seed INTEGER NOT NULL,
  generations INTEGER NOT NULL, completed INTEGER NOT NULL DEFAULT 0, labels TEXT NOT NULL, config TEXT NOT NULL, config_hash TEXT NOT NULL, git_commit TEXT NOT NULL, started_at TEXT, finished_at TEXT,
  UNIQUE (sweep_id, killer_gain, mean_partnership, seed));
CREATE INDEX runs_by_sweep ON runs (sweep_id, seed);
CREATE TABLE generations (run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE, generation INTEGER NOT NULL, separations INTEGER NOT NULL, ms REAL, stored_at TEXT NOT NULL, PRIMARY KEY (run_id, generation)) WITHOUT ROWID;
CREATE TABLE strategy_stats (run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE, generation INTEGER NOT NULL, strategy INTEGER NOT NULL, count INTEGER NOT NULL, fitness REAL, deaths INTEGER NOT NULL,
  kills INTEGER NOT NULL, betrayals INTEGER NOT NULL, gifts_given INTEGER NOT NULL, gifts_repaid INTEGER NOT NULL, ejects INTEGER NOT NULL, food_income REAL NOT NULL, gift_income REAL NOT NULL, kill_income REAL NOT NULL,
  PRIMARY KEY (run_id, generation, strategy)) WITHOUT ROWID;
CREATE TABLE partnership_stats (run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE, generation INTEGER NOT NULL, reason TEXT NOT NULL, betrayer INTEGER NOT NULL, n INTEGER NOT NULL,
  duration REAL NOT NULL, exchanges INTEGER NOT NULL, mass REAL NOT NULL, mass_n INTEGER NOT NULL, PRIMARY KEY (run_id, generation, reason, betrayer)) WITHOUT ROWID;
PRAGMA user_version = 1;
`;

function oldFile() {
  const { file } = tempFile();
  const raw = new DatabaseSync(file);
  raw.exec(V1);
  raw.exec("INSERT INTO sweeps VALUES (1, 'old', NULL, '{}', 'h', 'c', 0, '2026-01-01T00:00:00.000Z')");
  raw.exec("INSERT INTO runs (id, sweep_id, killer_gain, mean_partnership, seed, generations, completed, labels, config, config_hash, git_commit) VALUES (1, 1, 0, 15, 1, 3, 2, '[0]', '{}', 'h', 'c'), (2, 1, 0, 15, 2, 3, 0, '[0]', '{}', 'h', 'c')");
  raw.exec("INSERT INTO generations VALUES (1, 0, 1, 5, '2026-01-01T00:00:01.000Z'), (1, 1, 1, 5, '2026-01-01T00:00:02.000Z')");
  raw.exec(`INSERT INTO partnership_stats VALUES
    (1, 0, 'separation', 0, 2, 30.5, 6, 1200, 6), (1, 1, 'separation', 0, 3, 40.25, 9, 1800, 9),
    (1, 0, 'betrayal', 1, 1, 10, 2, 1500, 2), (1, 1, 'generation_end', 0, 1, 100, 5, 1000, 5)`);
  raw.close();
  return file;
}

test("a file from version 1 is brought up to date when a writer opens it, keeping everything in it", () => {
  const file = oldFile();
  const store = new LabStore(file);
  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, SCHEMA_VERSION);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM partnership_stats").get().n, 4, "what was stored is still stored");
  const totals = store.db.prepare("SELECT reason, betrayer, n, duration, exchanges, mass, mass_n FROM run_partnerships WHERE run_id = 1 ORDER BY reason").all().map((r) => ({ ...r }));
  assert.deepEqual(totals, [
    { reason: "betrayal", betrayer: 1, n: 1, duration: 10, exchanges: 2, mass: 1500, mass_n: 2 },
    { reason: "generation_end", betrayer: 0, n: 1, duration: 100, exchanges: 5, mass: 1000, mass_n: 5 },
    { reason: "separation", betrayer: 0, n: 5, duration: 70.75, exchanges: 15, mass: 3000, mass_n: 15 },
  ]);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM run_partnerships WHERE run_id = 2").get().n, 0);
  assert.deepEqual(store.db.prepare("SELECT id, updated_at FROM runs ORDER BY id").all().map((r) => [r.id, r.updated_at]), [[1, "2026-01-01T00:00:02.000Z"], [2, null]], "and a run knows when it last stored");
  // and it is a working store: the run can go on from where it was
  store.recordGeneration(1, 2, generation({ partnerships: [{ reason: "separation", betrayer: 0, n: 1, durSum: 9.25, exchSum: 3, massSum: 600, massN: 3 }] }), [0]);
  assert.deepEqual({ ...store.db.prepare("SELECT n, duration FROM run_partnerships WHERE run_id = 1 AND reason = 'separation'").get() }, { n: 6, duration: 80 });
  store.close();
  new LabStore(file).close(); // and opening it again changes nothing
});

test("a migration that fails leaves the file as it was", () => {
  const file = oldFile();
  const raw = new DatabaseSync(file);
  raw.exec("CREATE TABLE run_partnerships (run_id INTEGER, reason TEXT)"); // in the way: the new table cannot be filled
  raw.close();
  assert.throws(() => new LabStore(file));
  const after = new DatabaseSync(file);
  assert.equal(after.prepare("PRAGMA user_version").get().user_version, 1);
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('runs') WHERE name = 'updated_at'").get().n, 0, "not half-migrated");
  after.close();
});

test("a reader that cannot upgrade a file says it is old, rather than failing on a missing table", () => {
  const file = oldFile();
  assert.throws(() => new LabStore(file, { readonly: true }), /older version of the lab \(schema 1, this is 2\)/);
  new LabStore(file).close();
  const reader = new LabStore(file, { readonly: true });
  assert.equal(reader.db.prepare("SELECT COUNT(*) AS n FROM run_partnerships").get().n, 3);
  reader.close();
});

test("a run's partnership totals are the sums of its generations', kept as each one is stored", () => {
  const store = new LabStore(":memory:");
  const { run } = sweepWithRun(store, { generations: 3 });
  const rows = (g) => [
    { reason: "separation", betrayer: 0, n: 2 + g, durSum: 10.5 * (g + 1), exchSum: 5, massSum: 1000 + g, massN: 5 },
    { reason: "betrayal", betrayer: 1, n: 1, durSum: 4, exchSum: 2, massSum: 900, massN: 2 },
    ...(g === 1 ? [{ reason: "killed", betrayer: 0, n: 1, durSum: 3, exchSum: 1, massSum: 100, massN: 1 }] : []),
  ];
  for (let g = 0; g < 3; g++) {
    store.recordGeneration(run.id, g, generation({ partnerships: rows(g) }), [0]);
    const totals = store.db.prepare("SELECT reason, betrayer, n, duration, exchanges, mass, mass_n FROM run_partnerships WHERE run_id = ? ORDER BY reason, betrayer").all(run.id);
    const sums = store.db.prepare("SELECT reason, betrayer, SUM(n) AS n, SUM(duration) AS duration, SUM(exchanges) AS exchanges, SUM(mass) AS mass, SUM(mass_n) AS mass_n FROM partnership_stats WHERE run_id = ? GROUP BY reason, betrayer ORDER BY reason, betrayer").all(run.id);
    assert.deepEqual(totals.map((r) => ({ ...r })), sums.map((r) => ({ ...r })), `after generation ${g}`);
  }
  assert.deepEqual({ ...store.db.prepare("SELECT n, duration FROM run_partnerships WHERE reason = 'separation'").get() }, { n: 9, duration: 63 });
  assert.ok(/^\d{4}-\d\d-\d\dT/.test(store.db.prepare("SELECT updated_at FROM runs").get().updated_at));
});

test("a generation that fails to store leaves the totals as they were", () => {
  const store = new LabStore(":memory:");
  const { run } = sweepWithRun(store);
  store.recordGeneration(run.id, 0, generation({ partnerships: [{ reason: "separation", betrayer: 0, n: 2, durSum: 5, exchSum: 4, massSum: 400, massN: 4 }] }), [0]);
  const broken = generation({ partnerships: [{ reason: "separation", betrayer: 0, n: 3, durSum: 6, exchSum: 5, massSum: 500, massN: 5 }, { reason: "killed", betrayer: 0, n: null, durSum: 1, exchSum: 1, massSum: 1, massN: 1 }] });
  assert.throws(() => store.recordGeneration(run.id, 1, broken, [0]), /NOT NULL/);
  assert.equal(store.db.prepare("SELECT n FROM run_partnerships WHERE reason = 'separation'").get().n, 2);
  assert.equal(store.db.prepare("SELECT completed FROM runs").get().completed, 1);
});
