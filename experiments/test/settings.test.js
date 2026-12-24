// The settings of a whole sweep: killing, startingShares and giftBenefit.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { getSweep, sweepSummary } from "../src/aggregate.js";
import { compareCells, compareSvg, driftShare, pairedDifferences, pairsCsv, seedsCsv } from "../src/compare.js";
import { composition, initialLabels, labelsForShares } from "../src/population.js";
import { runRequest } from "../src/runner.js";
import { LabStore } from "../src/store.js";
import { planSweep, runSweep } from "../src/sweep.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ENGINE = { ...CONFIG, world: { ...CONFIG.world, width: 600, height: 600, patches: 6 } };
const TINY = { ...EXPERIMENT, population: 20, generationSeconds: 20 };
const GIT = { commit: "a".repeat(40), dirty: false };
const THREE = [{ name: "TFT", share: 10 }, { name: "ALLC", share: 45 }, { name: "ALLD", share: 45 }];
const tiny = (name, settings, over = {}) => planSweep({ name, axes: { killerGain: [0], meanPartnershipSeconds: [2400] }, seeds: 2, generations: 4, engine: ENGINE, experiment: TINY, settings, ...over });

test("with the default settings a sweep is the one it was before there were settings", () => {
  // the hashes that `full` and `longterm` were stored under before settings existed
  assert.equal(planSweep({ preset: "full" }).hash, "cec5f64b32cb0280");
  assert.equal(planSweep({ preset: "longterm" }).hash, "62b471b71df3cb07");
  const base = tiny("t", null);
  assert.equal("settings" in base.config || "settings" in base.runs[0].config || "settings" in base.config.experiment, false);
  const spelled = tiny("t", { killing: true, giftBenefit: 24, startingShares: Object.keys(EXPERIMENT.strategies).map((name) => ({ name, share: 1 })) });
  assert.equal(spelled.hash, base.hash, "the defaults written out are the defaults");
  assert.deepEqual(spelled.runs, base.runs);
});

test("each setting is saved with the sweep and every run, and changes the hash", () => {
  const plans = [null, { killing: false }, { giftBenefit: 48 }, { startingShares: THREE }, { startingShares: THREE.map((s) => ({ ...s, share: 1 })) }].map((s) => tiny("t", s));
  assert.equal(new Set(plans.map((p) => p.hash)).size, plans.length);
  for (const plan of plans.slice(1)) for (const config of [plan.config, ...plan.runs.map((r) => r.config)]) assert.deepEqual(Object.keys(config.settings), ["killing", "startingShares", "giftBenefit"]);
});

test("killing off makes every kill never, and changes nothing else that a run is given", () => {
  const on = tiny("t", null).runs[0].config;
  const { settings, ...off } = tiny("t", { killing: false }).runs[0].config;
  assert.equal(settings.killing, false);
  assert.deepEqual(off, { ...on, experiment: { ...on.experiment, strategies: on.experiment.strategies.map((s) => ({ ...s, kill: "never" })) } });
  assert.equal(EXPERIMENT.strategies.PREDATOR.kill, "anyone", "the config itself is as it was");
});

test("the gift benefit changes that rule alone", () => {
  const usual = tiny("t", null).runs[0].config;
  const { settings, ...rich } = tiny("t", { giftBenefit: 48 }).runs[0].config;
  assert.equal(settings.giftBenefit, 48);
  assert.deepEqual(rich, { ...usual, engine: { ...usual.engine, eject: { ...usual.engine.eject, giftBenefit: 48 } } });
});

test("starting shares list the strategies in the order of the config, and give whole players", () => {
  const plan = planSweep({ preset: "longterm", name: "t", settings: { startingShares: THREE } });
  assert.deepEqual(plan.config.experiment.strategies.map((s) => s.name), ["ALLC", "ALLD", "TFT"]);
  for (const r of plan.runs) assert.deepEqual(composition(r.labels, 3), [45, 45, 10]);
  assert.deepEqual(composition(labelsForShares(100, [0.4, 0.4, 0.2]), 3), [40, 40, 20]);
  assert.deepEqual(composition(labelsForShares(100, [0.25, 0.25, 0.5]), 3), [25, 25, 50]);
  for (const [n, k] of [[100, 5], [100, 3], [12, 5], [7, 4]]) assert.deepEqual(labelsForShares(n, new Array(k).fill(1 / k)), initialLabels(n, k), `${n} players of ${k}`);
});

test("settings that cannot be run are refused", () => {
  const refuses = (settings, why) => assert.throws(() => tiny("t", settings), why);
  refuses({ killing: "off" }, /true or false/);
  refuses({ giftBenefit: 0 }, /above 0/);
  refuses({ startingShares: [] }, /at least one/);
  refuses({ startingShares: [{ name: "NOBODY", share: 1 }] }, /no strategy called NOBODY/);
  refuses({ startingShares: [{ name: "TFT", share: 1 }, { name: "TFT", share: 1 }] }, /twice/);
  refuses({ startingShares: [{ name: "TFT", share: 0 }] }, /above 0/);
  refuses({ startingShares: [{ name: "TFT", share: 1 }, { name: "ALLC", share: 999 }] }, /not one player/);
  refuses({ kiling: false }, /no setting called kiling/);
});

test("nobody is eaten with killing off, where the same seeds have kills with it on", async () => {
  const store = new LabStore(":memory:");
  await runSweep({ store, plan: tiny("on", null, { axes: { killerGain: [1], meanPartnershipSeconds: [2400] } }), procs: 2, git: GIT });
  await runSweep({ store, plan: tiny("off", { killing: false }, { axes: { killerGain: [1], meanPartnershipSeconds: [2400] } }), procs: 2, git: GIT });
  const deaths = (name) => store.db.prepare("SELECT SUM(deaths) AS d FROM strategy_stats s JOIN runs r ON r.id = s.run_id JOIN sweeps w ON w.id = r.sweep_id WHERE w.name = ?").get(name).d;
  assert.ok(deaths("on") > 0, "the world is one where players are eaten");
  assert.equal(deaths("off"), 0);
  store.close();
});

test("mutation produces only the sweep's strategies, and the baseline is one over their number", async () => {
  const store = new LabStore(":memory:");
  const plan = tiny("three", { killing: false, startingShares: [{ name: "ALLC", share: 1 }, { name: "ALLD", share: 1 }, { name: "TFT", share: 2 }] }, { experiment: { ...TINY, mutationRate: 1 } });
  await runSweep({ store, plan, procs: 2, git: GIT });
  const seen = store.db.prepare("SELECT DISTINCT strategy AS k FROM strategy_stats WHERE count > 0 ORDER BY k").all().map((r) => Number(r.k));
  assert.deepEqual(seen, [0, 1, 2], "every child mutates, and all are one of the three");
  assert.ok(store.db.prepare("SELECT labels FROM runs").all().every((r) => JSON.parse(r.labels).every((k) => k < 3)));
  const summary = sweepSummary(store, "three");
  assert.equal(summary.baseline, 1 / 3);
  assert.deepEqual(summary.sweep.settings, plan.config.settings);
  store.close();
});

test("a stored sweep without settings is read as having the defaults of the strategies it was made with", () => {
  const { PREDATOR, ...four } = EXPERIMENT.strategies;
  const plan = tiny("old", null, { experiment: { ...TINY, strategies: four } });
  const store = new LabStore(":memory:");
  store.createSweep({ name: "old", config: plan.config, git: GIT });
  assert.equal("settings" in store.findSweep("old").config, false);
  assert.deepEqual(getSweep(store, "old").settings, { killing: true, startingShares: Object.keys(four).map((name) => ({ name, share: 0.25 })), giftBenefit: 24 });
  store.close();
});

test("a stopped sweep with settings can be taken up again from the website, which does not say them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-settings-"));
  const db = path.join(dir, "lab.db");
  const store = new LabStore(db);
  const plan = tiny("s", { killing: false, giftBenefit: 48, startingShares: THREE });
  store.ensureRuns(store.createSweep({ name: "s", config: plan.config, git: GIT }), plan.runs, GIT.commit);
  store.close();
  const result = await runRequest({ request: { resume: "s", procs: 2 }, dbPath: db, cores: 4, git: GIT, experiment: TINY, engine: ENGINE });
  assert.equal(result.finished, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the share expected with no selection starts at the start and ends at the baseline", () => {
  const of = (start, generations, tail) => driftShare({ start, members: 1, strategies: 3, mutationRate: 0.01, generations, tail });
  assert.equal(of(0.1, 1, 1), 0.1);
  assert.ok(Math.abs(of(0.1, 5000, 25) - 1 / 3) < 1e-9);
  assert.ok(Math.abs(of(1 / 3, 100, 25) - 1 / 3) < 1e-12);
  // one step by hand: a TFT stays one with 0.99, another becomes one with 0.01 / 2
  assert.ok(Math.abs(driftShare({ start: 0.1, members: 1, strategies: 3, mutationRate: 0.01, generations: 2, tail: 1 }) - (0.1 * 0.99 + 0.9 * 0.005)) < 1e-12);
});

test("cells are compared within seeds, and only where they differ in one thing", async () => {
  const store = new LabStore(":memory:");
  const on = { axes: { killerGain: [0, 1], meanPartnershipSeconds: [2400] } };
  for (const [name, settings, over] of [["off", { killing: false }, {}], ["on", null, on], ["off48", { killing: false, giftBenefit: 48 }, {}]]) await runSweep({ store, plan: tiny(name, settings, over), procs: 4, git: GIT });
  const cells = compareCells(store, ["off", "on", "off48"]);
  assert.deepEqual(cells.map((c) => c.factors.killing), ["off", "on, g=0", "on, g=1", "off"]);
  for (const c of cells) {
    assert.deepEqual(c.seeds, [1, 2]);
    assert.equal(c.outcomes.tft.baseline, 0.2);
    assert.equal(c.outcomes.reciprocators.baseline, 0.4);
  }
  assert.equal(cells[1].outcomes.tft.summary.mean, sweepSummary(store, "on").cells[0].metrics.tftShare.mean, "the same number as the report's");
  const pairs = pairedDifferences(cells);
  assert.deepEqual(pairs.map((p) => [cells.indexOf(p.a), cells.indexOf(p.b), p.factor]), [[0, 1, "killing"], [0, 2, "killing"], [0, 3, "giftBenefit"], [1, 2, "killing"]]);
  assert.equal(pairs[0].outcomes.tft.values[1], cells[0].outcomes.tft.values[1] - cells[1].outcomes.tft.values[1]);
  assert.equal(seedsCsv(cells).trim().split("\n").length, 1 + 4 * 2);
  assert.equal(pairsCsv(pairs).trim().split("\n").length, 1 + 4 * 2);
  assert.equal((compareSvg(cells).match(/<circle/g) ?? []).length, 2 * 4 * 2, "every seed is a point in each panel");
  assert.throws(() => compareCells(store, ["nothing"]), /no sweep called nothing/);
  store.close();
});
