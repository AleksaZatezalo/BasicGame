import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { World } from "@arena/engine";
import { LabStore, decode, planHash } from "../src/store.js";
import { gitInfo, gridCells, openSweep, planSweep, runConfigOf, startSweep } from "../src/sweep.js";
import { playRun } from "../src/worker.js";
import { tiny } from "./helpers.js";

const GIT = { commit: "b".repeat(40), dirty: false };
const config = tiny();

// ---- what a sweep is ---------------------------------------------------------------------------------

test("the presets are the ones that were asked for", () => {
  const plan = (preset) => planSweep(CONFIG, { preset });
  const corners = [[0, 15], [0, 240], [1, 15], [1, 240]];
  const smoke = plan("smoke");
  assert.deepEqual(smoke.cells, corners);
  assert.deepEqual([smoke.seeds.length, smoke.generations], [2, 5]);
  const pilot = plan("pilot");
  assert.deepEqual(pilot.cells, corners);
  assert.deepEqual([pilot.seeds.length, pilot.generations], [10, 50]);
  const full = plan("full");
  assert.equal(full.cells.length, 25);
  assert.deepEqual(full.axes.killGains, [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(full.axes.meanPartnerships, [15, 30, 60, 120, 240]);
  assert.deepEqual([full.seeds.length, full.generations], [30, 200]);
  assert.deepEqual(Object.keys(CONFIG.lab.presets), ["smoke", "pilot", "full"]);
});

test("the experiment's own numbers are the ones that were asked for", () => {
  const { lab } = CONFIG;
  assert.deepEqual(lab.strategies, ["ALLC", "ALLD", "TFT", "BETRAYER"]);
  assert.equal(lab.population, 100);
  assert.equal(lab.generationSeconds, 300);
  assert.equal(lab.startMass, 100);
  assert.equal(lab.mutationRate, 0.01);
  assert.equal(lab.stats.survivalWindow, 0.25);
  assert.equal(lab.stats.bootstrapResamples, 10000);
  assert.equal(lab.stats.confidence, 0.95);
});

test("the cells of a grid are every pair, or its corners", () => {
  const all = gridCells(CONFIG, "all");
  assert.equal(all.cells.length, 25);
  assert.deepEqual(all.cells.slice(0, 6), [[0, 15], [0, 30], [0, 60], [0, 120], [0, 240], [0.25, 15]]);
  assert.deepEqual(gridCells(CONFIG, "corners").axes, { killGains: [0, 1], meanPartnerships: [15, 240] });
  assert.throws(() => gridCells(CONFIG, "some"), /"all" or "corners"/);
});

test("a plan can change what a preset says, and refuses what makes no sense", () => {
  const p = planSweep(CONFIG, { preset: "smoke", name: "mine", seeds: 3, generations: 7, cells: "all" });
  assert.deepEqual([p.name, p.seeds, p.generations, p.cells.length], ["mine", [1, 2, 3], 7, 25]);
  assert.equal(planSweep(CONFIG, { preset: "pilot" }).name, "pilot");
  assert.throws(() => planSweep(CONFIG, { preset: "nope" }), /unknown preset "nope"/);
  assert.throws(() => planSweep(CONFIG, { preset: "smoke", seeds: 0 }), /seeds must be a whole number/);
  assert.throws(() => planSweep(CONFIG, { preset: "smoke", generations: 2.5 }), /generations must be a whole number/);
});

test("the configuration of a plan is the config but for the two numbers a cell sets and what only says how to run and show a sweep, and a run's is that with the cell's", () => {
  const p = planSweep(CONFIG, { preset: "smoke" });
  assert.equal("killerGain" in p.config, false);
  assert.equal("meanPartnershipSeconds" in p.config, false);
  // the plan spells out its cells, seeds and generations, so `presets` says nothing more; `runner` and `dashboard` change no result
  const { presets, runner, dashboard, ...experiment } = CONFIG.lab;
  assert.deepEqual(p.config.lab, JSON.parse(JSON.stringify(experiment)));
  for (const left of ["presets", "runner", "dashboard"]) assert.equal(left in p.config.lab, false, left);
  assert.equal(p.config.giftCost, CONFIG.giftCost);
  const run = runConfigOf(p)(2);
  assert.deepEqual([run.killerGain, run.meanPartnershipSeconds], [1, 15]);
  assert.doesNotThrow(() => new World(run, { seed: 1 }), "and it is a configuration that the game accepts");
});

test("changing how a sweep is run or shown does not change what it is, and changing what it is does", () => {
  const hash = (lab) => planHash(planSweep({ ...CONFIG, lab: { ...CONFIG.lab, ...lab } }, { preset: "smoke" }));
  const base = hash({});
  assert.equal(hash({ dashboard: { ...CONFIG.lab.dashboard, pollSecondsWhileRunning: 9 } }), base, "how often the page asks");
  assert.equal(hash({ runner: { ...CONFIG.lab.runner, staleSeconds: 99 } }), base, "when a sweep counts as abandoned");
  assert.equal(hash({ presets: { ...CONFIG.lab.presets, full: { cells: "all", seeds: 99, generations: 9 } } }), base, "a preset that was not asked for");
  assert.notEqual(hash({ population: CONFIG.lab.population + 1 }), base);
  assert.notEqual(hash({ stats: { ...CONFIG.lab.stats, survivalWindow: 0.5 } }), base);
  assert.notEqual(hash({ presets: { ...CONFIG.lab.presets, smoke: { ...CONFIG.lab.presets.smoke, seeds: 3 } } }), base, "but the plan of the preset that was asked for is part of it");
});

// ---- opening a sweep ---------------------------------------------------------------------------------

test("a sweep that is not there is made, and one that is there is found again", () => {
  const store = new LabStore(":memory:");
  const p = planSweep(config, { preset: "smoke" });
  const first = openSweep(store, p, GIT);
  assert.equal(first.created, true);
  assert.deepEqual(first.warnings, []);
  assert.equal(store.runs(first.id).length, 8);
  const second = openSweep(store, planSweep(config, { preset: "smoke" }), GIT);
  assert.deepEqual([second.created, second.id], [false, first.id]);
  assert.equal(store.runs(first.id).length, 8, "not made twice");
  store.close();
});

test("a sweep is not continued with another plan, another configuration or another version of the code", () => {
  const store = new LabStore(":memory:");
  openSweep(store, planSweep(config, { preset: "smoke" }), GIT);
  assert.throws(() => openSweep(store, planSweep(config, { preset: "smoke", seeds: 3 }), GIT), /different plan or configuration/);
  assert.throws(() => openSweep(store, planSweep(config, { preset: "smoke", generations: 4 }), GIT), /different plan or configuration/);
  const changed = tiny({ mutationRate: 0.02 });
  assert.throws(() => openSweep(store, planSweep(changed, { preset: "smoke" }), GIT), /different plan or configuration/);
  const rules = { ...config, giftCost: 13 };
  assert.throws(() => openSweep(store, planSweep(rules, { preset: "smoke" }), GIT), /different plan or configuration/);

  const elsewhere = { commit: "c".repeat(40), dirty: false };
  assert.throws(() => openSweep(store, planSweep(config, { preset: "smoke" }), elsewhere), /run by commit bbbbbbbbbb and this is cccccccccc/);
  const allowed = openSweep(store, planSweep(config, { preset: "smoke" }), elsewhere, { allowCommitChange: true });
  assert.equal(allowed.created, false);
  assert.match(allowed.warnings.join(" "), /started by commit bbbbbbbbbb with cccccccccc/);
  store.close();
});

test("work on files that are not committed is allowed, with a warning, because the commit does not say what ran", () => {
  const store = new LabStore(":memory:");
  const dirty = { commit: GIT.commit, dirty: true };
  assert.match(openSweep(store, planSweep(config, { preset: "smoke" }), dirty).warnings.join(" "), /uncommitted changes/);
  assert.match(openSweep(store, planSweep(config, { preset: "smoke" }), dirty).warnings.join(" "), /uncommitted changes/);
  assert.equal(store.listSweeps()[0].git_dirty, true);
  store.close();
});

test("the commit is read from git", () => {
  const info = gitInfo();
  assert.match(info.commit, /^[0-9a-f]{40}$/);
  assert.equal(typeof info.dirty, "boolean");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-nogit-"));
  try {
    assert.deepEqual(gitInfo(dir), { commit: "unknown", dirty: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- running one -------------------------------------------------------------------------------------

/** Everything a sweep stored about the results, without the numbers that depend on the order things were stored in. */
function dump(store, sweepId) {
  const q = (sql) => JSON.stringify(store.all(sql, sweepId));
  const by = "ORDER BY r.seed, r.cell";
  return [
    q(`SELECT r.seed, r.cell, r.status, r.done, g.* FROM runs r JOIN generations g ON g.run_id = r.id WHERE r.sweep_id = ? ${by}, g.generation`).replaceAll(/"run_id":\d+,/g, ""),
    q(`SELECT r.seed, r.cell, g.* FROM runs r JOIN strategy_generations g ON g.run_id = r.id WHERE r.sweep_id = ? ${by}, g.generation, g.strategy`).replaceAll(/"run_id":\d+,/g, ""),
    q(`SELECT r.seed, r.cell, g.* FROM runs r JOIN partnerships g ON g.run_id = r.id WHERE r.sweep_id = ? ${by}, g.generation, g.a, g.b, g.started`).replaceAll(/"run_id":\d+,/g, ""),
  ].join("\n");
}

function sweepOf(store, over = {}, cfg = config) {
  const p = planSweep(cfg, { preset: "smoke", ...over });
  return { p, id: openSweep(store, p, GIT).id };
}

const quiet = { log: () => {}, heartbeatMs: 50 };

test("a sweep plays every run to its last generation, in worker processes, and stores what they report", async () => {
  const store = new LabStore(":memory:");
  const { p, id } = sweepOf(store);
  const beats = [];
  const result = await startSweep(store, id, { ...quiet, workers: 3, onProgress: (x) => beats.push(x) }).finished;
  assert.deepEqual(result, { complete: 8, runs: 8, errors: 0, stopped: false, generations: 24 });
  const runs = store.runs(id);
  assert.ok(runs.every((r) => r.status === "complete" && r.done === 3));
  assert.equal(store.get("SELECT COUNT(*) AS n FROM generations").n, 24);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM strategy_generations").n, 24 * 4);
  assert.ok(store.get("SELECT COUNT(*) AS n FROM partnerships").n > 0);
  const progress = store.progress(id);
  assert.deepEqual([progress.state, progress.generations, progress.generationsPlanned], ["idle", 24, 24]);

  // the stored generations of a run are the ones that playing it directly gives
  const run = runs[5];
  const direct = [];
  await playRun({ config: decode(store.runConfigText(run.id)), seed: run.seed, generations: 3, emit: (generation, record) => direct.push([generation, record]) });
  const stored = store.all("SELECT generation, strategy, count, fitness, kills, given, repaid, income_gift FROM strategy_generations WHERE run_id = ? ORDER BY generation, strategy", run.id);
  const expected = direct.flatMap(([generation, record]) => record.strategies.map((s, strategy) => ({ generation, strategy, count: s.count, fitness: s.fitness, kills: s.kills, given: s.given, repaid: s.repaid, income_gift: s.gift })));
  assert.deepEqual(stored.map((r) => ({ ...r })), expected);
  assert.deepEqual(JSON.parse(store.get("SELECT next FROM generations WHERE run_id = ? AND generation = 2", run.id).next), direct[2][1].next);
  assert.ok(p);
  store.close();
});

test("each generation starts with the counts that the one before handed on", async () => {
  const store = new LabStore(":memory:");
  const { id } = sweepOf(store, { seeds: 1, generations: 4 }, tiny());
  // the preset is changed, so this is a sweep with its own name
  assert.ok(id);
  await startSweep(store, id, { ...quiet, workers: 2 }).finished;
  for (const run of store.runs(id)) {
    const gens = store.all("SELECT generation, next FROM generations WHERE run_id = ? ORDER BY generation", run.id);
    const counts = store.all("SELECT generation, strategy, count FROM strategy_generations WHERE run_id = ? ORDER BY generation, strategy", run.id);
    for (let g = 1; g < gens.length; g++) {
      assert.deepEqual(counts.filter((c) => c.generation === g).map((c) => c.count), JSON.parse(gens[g - 1].next));
    }
    for (const g of gens) assert.equal(JSON.parse(g.next).reduce((a, b) => a + b, 0), 8, "the population stays the same size");
  }
  store.close();
});

test("a sweep that was stopped continues where it was and ends with exactly what one that was never stopped has", async () => {
  // long enough runs, and a slow enough generation, that a run is certain to be caught half way
  const cfg = tiny({ population: 16, generationSeconds: 20 });
  const plan = { seeds: 1, generations: 12 };
  const whole = new LabStore(":memory:");
  const a = sweepOf(whole, plan, cfg);
  await startSweep(whole, a.id, { ...quiet, workers: 2 }).finished;

  const parts = new LabStore(":memory:");
  const b = sweepOf(parts, plan, cfg);
  const first = await startSweep(parts, b.id, { ...quiet, workers: 1, stopAfter: 5 }).finished;
  assert.equal(first.stopped, true);
  assert.ok(first.generations >= 5 && first.generations < 12, `${first.generations} generations before it stopped`);
  assert.equal(parts.progress(b.id).state, "idle");
  const halfway = parts.runs(b.id).filter((r) => r.done > 0 && r.done < 12);
  assert.equal(halfway.length, 1, "one run was left half way");

  const second = await startSweep(parts, b.id, { ...quiet, workers: 2 }).finished;
  assert.equal(second.stopped, false);
  assert.equal(second.generations, 48 - first.generations, "only what was left was played");
  assert.equal(parts.progress(b.id).runsComplete, 4);
  assert.equal(dump(parts, b.id), dump(whole, a.id));
  whole.close();
  parts.close();
});

test("the number of workers does not change a result", async () => {
  const dumps = [];
  for (const workers of [1, 4]) {
    const store = new LabStore(":memory:");
    const { id } = sweepOf(store);
    await startSweep(store, id, { ...quiet, workers }).finished;
    dumps.push(dump(store, id));
    store.close();
  }
  assert.equal(dumps[0], dumps[1]);
});

test("a run that fails is marked and the others carry on; a sweep that has no way of working still ends", async () => {
  const store = new LabStore(":memory:");
  const broken = tiny({ strategies: ["ALLC", "ALLD", "TFT", "MISSING"] });
  const { id } = sweepOf(store, { seeds: 1 }, broken);
  const result = await startSweep(store, id, { ...quiet, workers: 2, staleMs: 1 }).finished;
  assert.equal(result.errors, 4);
  assert.equal(result.complete, 0);
  const runs = store.runs(id);
  assert.ok(runs.every((r) => r.status === "error" && /no policy for the strategy MISSING/.test(r.error)));
  assert.equal(store.progress(id).state, "idle");
  // asking again plays them again, from where they were
  const again = await startSweep(store, id, { ...quiet, workers: 1 }).finished;
  assert.equal(again.errors, 4);
  store.close();
});

test("only one process works on a sweep at a time", () => {
  const store = new LabStore(":memory:");
  const { id } = sweepOf(store);
  assert.equal(store.beginSession(id, { workers: 1, now: Date.now(), staleMs: 60000 }), true);
  assert.throws(() => startSweep(store, id, { ...quiet }), /another process is working on this sweep/);
  store.close();
});

test("a sweep that is already complete has nothing to do, and says so", async () => {
  const store = new LabStore(":memory:");
  const { id } = sweepOf(store);
  await startSweep(store, id, { ...quiet, workers: 4 }).finished;
  const again = await startSweep(store, id, { ...quiet, workers: 4 }).finished;
  assert.deepEqual(again, { complete: 8, runs: 8, errors: 0, stopped: false, generations: 0 });
  store.close();
});

test("while a sweep is being worked on it says so, and how far it has got", async () => {
  const store = new LabStore(":memory:");
  const { id } = sweepOf(store, { seeds: 2, generations: 6 }, tiny({}, {}));
  const seen = [];
  const job = startSweep(store, id, { ...quiet, workers: 2, heartbeatMs: 20, onProgress: (p) => seen.push(p) });
  assert.equal(store.progress(id).state, "running");
  await job.finished;
  assert.ok(seen.length >= 1, "it reported while it worked");
  assert.ok(seen.every((p) => p.state === "running" && p.generationsPlanned === 48));
  assert.equal(store.progress(id).state, "idle");
  store.close();
});
