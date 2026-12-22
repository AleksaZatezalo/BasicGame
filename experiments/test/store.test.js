import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { CAUSES } from "../src/index.js";
import { LabStore, SCHEMA_VERSION, canonical, decode, hashOf, planHash } from "../src/store.js";
import { gridCells, planSweep, runConfigOf } from "../src/sweep.js";
import { fakeRecord, tiny } from "./helpers.js";

const GIT = { commit: "a".repeat(40), dirty: false };
const config = tiny();
const plan = (over = {}) => planSweep(config, { preset: "smoke", ...over });
const made = (over = {}) => {
  const store = new LabStore(":memory:");
  const p = plan(over);
  const id = store.createSweep(p, GIT, runConfigOf(p), 1000);
  return { store, p, id };
};

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-store-"));
  return { file: path.join(dir, "nested", "lab.sqlite"), clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// ---- the text forms ----------------------------------------------------------------------------------

test("the same value is the same text, whatever order its keys were made in, and Infinity survives", () => {
  assert.equal(canonical({ b: 1, a: { d: [1, 2], c: 3 } }), canonical({ a: { c: 3, d: [1, 2] }, b: 1 }));
  const value = { meanPartnershipSeconds: Infinity, low: -Infinity, list: [1, Infinity], nested: { x: 0.1 } };
  assert.deepEqual(decode(canonical(value)), value);
  assert.equal(hashOf(value), hashOf({ nested: { x: 0.1 }, list: [1, Infinity], low: -Infinity, meanPartnershipSeconds: Infinity }));
  assert.notEqual(hashOf({ a: 1 }), hashOf({ a: 2 }));
  assert.notEqual(hashOf({ a: Infinity }), hashOf({ a: null }), "Infinity is not null");
  assert.match(hashOf({}), /^[0-9a-f]{64}$/);
});

// ---- creating a sweep --------------------------------------------------------------------------------

test("a sweep has a run for every cell and seed, and each run holds the whole configuration it uses, its hash, the commit and the seed", () => {
  const { store, p, id } = made();
  const runs = store.runs(id);
  assert.equal(runs.length, 4 * 2);
  assert.deepEqual(runs.map((r) => r.seed), [1, 1, 1, 1, 2, 2, 2, 2], "seed by seed: every cell of the first seed comes before any of the second");
  assert.deepEqual(runs.slice(0, 4).map((r) => [r.kill_gain, r.mean_partnership]), [[0, 15], [0, 240], [1, 15], [1, 240]]);
  for (const r of runs) {
    const text = store.runConfigText(r.id);
    const stored = decode(text);
    assert.equal(stored.killerGain, r.kill_gain);
    assert.equal(stored.meanPartnershipSeconds, r.mean_partnership);
    assert.deepEqual(stored, JSON.parse(JSON.stringify({ ...runConfigOf(p)(r.cell) })), "the whole configuration, not a part of it");
    assert.equal(r.config_hash, hashOf(text));
    assert.equal(r.git_commit, GIT.commit);
    assert.equal(r.status, "pending");
    assert.equal(r.done, 0);
    assert.equal(r.generations, 3);
  }
  assert.equal(new Set(runs.map((r) => r.config_hash)).size, 4, "a different configuration for each cell, the same for each seed");
  const sweep = store.sweepById(id);
  assert.equal(sweep.config_hash, planHash(p));
  assert.equal(sweep.git_commit, GIT.commit);
  assert.deepEqual(sweep.strategies, CONFIG.lab.strategies);
  assert.deepEqual(sweep.kill_gains, [0, 1]);
  assert.deepEqual(sweep.mean_partnerships, [15, 240]);
  assert.deepEqual(sweep.seeds, [1, 2]);
  assert.equal(sweep.population, 8);
  store.close();
});

test("a never-ending partnership is stored as itself", () => {
  const store = new LabStore(":memory:");
  const p = plan();
  p.cells = [[1, Infinity]];
  p.axes = { killGains: [1], meanPartnerships: [Infinity] };
  const id = store.createSweep(p, GIT, runConfigOf(p));
  const [run] = store.runs(id);
  assert.equal(run.mean_partnership, Infinity);
  assert.equal(decode(store.runConfigText(run.id)).meanPartnershipSeconds, Infinity);
  assert.deepEqual(store.sweepById(id).mean_partnerships, [Infinity]);
  store.close();
});

test("two sweeps cannot share a name, but the same cell and seed can be in two sweeps", () => {
  const { store, p } = made();
  assert.throws(() => store.createSweep(p, GIT, runConfigOf(p)), /UNIQUE|constraint/);
  const other = { ...p, name: "other" };
  store.createSweep(other, GIT, runConfigOf(other));
  assert.deepEqual(store.listSweeps().map((s) => s.name), ["smoke", "other"]);
  assert.equal(store.sweepByName("nothing"), null);
  assert.equal(store.sweepById(99), null);
  store.close();
});

// ---- storing generations -----------------------------------------------------------------------------

test("a generation is stored with its strategies and its partnerships, and the run moves on", () => {
  const { store, id } = made();
  const [run] = store.runs(id);
  const rows = [
    [0, 3, 0, 2, 100, 260, 2, 0],
    [1, 2, 0, 3, 50, 90, 1, 4],
  ];
  store.saveGeneration(run.id, 0, fakeRecord({ counts: [2, 2, 2, 2], next: [3, 2, 2, 1], rows, ended: { separation: 1, generation_end: 1 }, w: { continuations: 1, terminations: 1, massSum: 800, massN: 4 }, strategy: { 2: { given: 7, gift: 168, fitness: 123.5 } } }));
  const [after] = store.runs(id);
  assert.equal(after.done, 1);
  assert.equal(after.status, "running");
  assert.deepEqual(store.resumePoint(run.id), { from: 1, counts: [3, 2, 2, 1] });
  const g = store.get("SELECT * FROM generations WHERE run_id = ? AND generation = 0", run.id);
  assert.equal(g.ticks, 6000);
  assert.equal(g.ended_separation, 1);
  assert.equal(g.ended_generation_end, 1);
  assert.equal(g.w_continuations, 1);
  assert.equal(g.w_mass_sum, 800);
  const s = store.all("SELECT * FROM strategy_generations WHERE run_id = ? ORDER BY strategy", run.id);
  assert.deepEqual(s.map((x) => x.count), [2, 2, 2, 2]);
  assert.equal(s[2].given, 7);
  assert.equal(s[2].fitness, 123.5);
  const ps = store.all("SELECT p.*, c.name FROM partnerships p JOIN causes c ON c.id = p.cause WHERE run_id = ? ORDER BY a", run.id);
  assert.deepEqual(ps.map((x) => [x.a, x.b, x.strategy_a, x.strategy_b, x.started, x.ended, x.exchanges, x.name]), [
    [0, 3, 0, 2, 100, 260, 2, "separation"],
    [1, 2, 0, 3, 50, 90, 1, "generation_end"],
  ]);
  store.close();
});

test("the causes in the database are the causes in the code", () => {
  const { store } = made();
  assert.deepEqual(store.all("SELECT id, name FROM causes ORDER BY id").map((c) => c.name), CAUSES);
  store.close();
});

test("a run is complete when its last generation is in, and a generation can only follow the one before", () => {
  const { store, id } = made();
  const [run] = store.runs(id);
  assert.throws(() => store.saveGeneration(run.id, 1, fakeRecord()), /generation 1 cannot follow 0 stored/);
  store.saveGeneration(run.id, 0, fakeRecord());
  assert.throws(() => store.saveGeneration(run.id, 0, fakeRecord()), /generation 0 cannot follow 1 stored/);
  store.saveGeneration(run.id, 1, fakeRecord());
  assert.equal(store.runs(id)[0].status, "running");
  store.saveGeneration(run.id, 2, fakeRecord());
  assert.deepEqual([store.runs(id)[0].status, store.runs(id)[0].done], ["complete", 3]);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM generations WHERE run_id = ?", run.id).n, 3);
  store.close();
});

test("a generation is stored whole or not at all", () => {
  const { store, id } = made();
  const [run] = store.runs(id);
  const bad = fakeRecord({ rows: [[0, 1, 0, 0, 1, 2, 1, 9]] }); // there is no cause 9
  assert.throws(() => store.saveGeneration(run.id, 0, bad), /FOREIGN KEY|constraint/);
  assert.equal(store.runs(id)[0].done, 0);
  for (const table of ["generations", "strategy_generations", "partnerships"]) assert.equal(store.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
  store.saveGeneration(run.id, 0, fakeRecord());
  assert.equal(store.runs(id)[0].done, 1, "and the run can go on");
  store.close();
});

test("a run that has not started resumes from the start with the equal split", () => {
  const { store, id } = made();
  assert.deepEqual(store.resumePoint(store.runs(id)[0].id), { from: 0, counts: null });
  store.close();
});

// ---- who is working ----------------------------------------------------------------------------------

test("one process at a time works on a sweep, until it has not been heard from for a while", () => {
  const { store, id } = made();
  assert.equal(store.beginSession(id, { workers: 4, now: 1000, staleMs: 5000 }), true);
  assert.equal(store.beginSession(id, { workers: 4, now: 3000, staleMs: 5000 }), false, "it reported two seconds ago");
  store.heartbeat(id, 5000);
  assert.equal(store.beginSession(id, { workers: 4, now: 9000, staleMs: 5000 }), false);
  assert.equal(store.beginSession(id, { workers: 2, now: 11000, staleMs: 5000 }), true, "six seconds of silence");
  assert.equal(store.progress(id).workers, 2);
  store.endSession(id, 12000);
  assert.equal(store.progress(id).state, "idle");
  assert.equal(store.beginSession(id, { workers: 4, now: 12001, staleMs: 5000 }), true, "it said it had finished");
  store.close();
});

test("progress counts runs by how they stand, and generations out of those planned", () => {
  const { store, id } = made();
  const runs = store.runs(id);
  for (let g = 0; g < 3; g++) store.saveGeneration(runs[0].id, g, fakeRecord());
  store.saveGeneration(runs[1].id, 0, fakeRecord());
  store.setRunStatus(runs[2].id, "error", "it broke");
  const p = store.progress(id);
  assert.deepEqual([p.runs, p.runsComplete, p.runsRunning, p.runsError], [8, 1, 1, 1]);
  assert.deepEqual([p.generations, p.generationsPlanned], [4, 24]);
  store.releaseRuns(id);
  const after = store.progress(id);
  assert.deepEqual([after.runsComplete, after.runsRunning, after.runsError], [1, 0, 0], "a run that was interrupted or failed is to be played again, from where it was");
  assert.equal(store.runs(id)[1].done, 1);
  store.close();
});

// ---- the file ----------------------------------------------------------------------------------------

test("a database file is made, with its folder, and can be opened again, and read without being written", () => {
  const { file, clean } = tempFile();
  try {
    const store = new LabStore(file);
    const p = plan();
    const id = store.createSweep(p, GIT, runConfigOf(p));
    store.saveGeneration(store.runs(id)[0].id, 0, fakeRecord());
    store.close();

    const reader = new LabStore(file, { readOnly: true });
    assert.equal(reader.listSweeps().length, 1);
    assert.equal(reader.runs(id)[0].done, 1);
    assert.throws(() => reader.saveGeneration(reader.runs(id)[0].id, 1, fakeRecord()), /readonly|read-only|attempt to write/i);
    assert.throws(() => reader.createSweep({ ...p, name: "x" }, GIT, runConfigOf(p)), /readonly|read-only|attempt to write/i);
    reader.close();

    const again = new LabStore(file);
    assert.equal(again.listSweeps().length, 1, "nothing was lost, and the schema is not made twice");
    again.close();
  } finally {
    clean();
  }
});

test("a file that is not a lab database of this version is refused", () => {
  const { file, clean } = tempFile();
  try {
    const store = new LabStore(file);
    store.db.exec("UPDATE meta SET value = '999' WHERE key = 'schema'");
    store.close();
    assert.throws(() => new LabStore(file), new RegExp(`schema 999, expected ${SCHEMA_VERSION}`));
    assert.throws(() => new LabStore(path.join(path.dirname(file), "missing.sqlite"), { readOnly: true }));
  } finally {
    clean();
  }
});

test("the grid is the config's", () => {
  assert.equal(gridCells(CONFIG, "all").cells.length, 25);
});
