// Sweeps, with real worker processes: what is stored must be what the simulation gives, whichever way it was run.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { LabStore, hashOf } from "../src/store.js";
import { lengthText, planSweep, runSweep, simulationPart } from "../src/sweep.js";
import { playRun } from "../src/worker.js";

const ENGINE = { ...CONFIG, world: { ...CONFIG.world, width: 600, height: 600, patches: 6 } };
const TINY = { ...EXPERIMENT, population: 12, generationSeconds: 10 };
const AXES = { killerGain: [0, 1], meanPartnershipSeconds: [10, Infinity] };
const GIT = { commit: "a".repeat(40), dirty: false };
const tiny = (name, over = {}) => planSweep({ name, axes: AXES, seeds: 2, generations: 3, engine: ENGINE, experiment: TINY, ...over });
const run = (store, plan, options = {}) => runSweep({ store, plan, procs: 4, git: GIT, ...options });

// Everything a sweep stored, without the bookkeeping that depends on when and how fast it ran.
function dump(store) {
  const rows = (sql) => store.db.prepare(sql).all().map((r) => ({ ...r }));
  return {
    runs: rows("SELECT killer_gain, mean_partnership, seed, generations, completed, labels, config_hash FROM runs ORDER BY killer_gain, mean_partnership, seed"),
    generations: rows("SELECT r.killer_gain, r.mean_partnership, r.seed, g.generation, g.separations FROM generations g JOIN runs r ON r.id = g.run_id ORDER BY 1, 2, 3, 4"),
    strategies: rows(
      `SELECT r.killer_gain, r.mean_partnership, r.seed, s.generation, s.strategy, s.count, s.fitness, s.deaths, s.kills, s.betrayals, s.gifts_given, s.gifts_repaid, s.ejects, s.food_income, s.gift_income, s.kill_income
       FROM strategy_stats s JOIN runs r ON r.id = s.run_id ORDER BY 1, 2, 3, 4, 5`,
    ),
    partnerships: rows(
      `SELECT r.killer_gain, r.mean_partnership, r.seed, p.generation, p.reason, p.betrayer, p.n, p.duration, p.exchanges, p.mass, p.mass_n
       FROM partnership_stats p JOIN runs r ON r.id = p.run_id ORDER BY 1, 2, 3, 4, 5, 6`,
    ),
  };
}

// ---- the plan --------------------------------------------------------------------------------------

test("the presets are the four the experiment names", () => {
  const smoke = planSweep({ preset: "smoke" });
  assert.deepEqual(smoke.config.axes, { killerGain: [0, 1], meanPartnershipSeconds: [15, 240] }, "2 x 2: the first and last value of each axis");
  assert.deepEqual([smoke.config.seeds, smoke.config.generations, smoke.runs.length], [2, 5, 2 * 2 * 2]);

  const pilot = planSweep({ preset: "pilot" });
  assert.deepEqual(pilot.config.axes, { killerGain: [0, 0.05, 1], meanPartnershipSeconds: [15, 240] }, "3 x 2: the values the pilot writes out");
  assert.deepEqual([pilot.config.seeds, pilot.config.generations, pilot.runs.length], [10, 100, 3 * 2 * 10]);
  assert.equal(pilot.runs.reduce((all, r) => all + r.generations, 0), 6000, "6 cells x 10 seeds x 100 generations");
  assert.deepEqual([...new Set(pilot.runs.map((r) => `${r.killerGain}|${r.meanPartnership}`))].sort(), ["0.05|15", "0.05|240", "0|15", "0|240", "1|15", "1|240"]);

  const full = planSweep({ preset: "full" });
  assert.deepEqual(full.config.axes, { killerGain: [0, 0.25, 0.5, 0.75, 1], meanPartnershipSeconds: [15, 30, 60, 120, 240] });
  assert.deepEqual([full.config.seeds, full.config.generations, full.runs.length], [30, 200, 5 * 5 * 30]);
  const longterm = planSweep({ preset: "longterm" });
  assert.deepEqual(longterm.config.axes, { killerGain: [0, 1], meanPartnershipSeconds: [2400] }, "2 x 1: no reward for a kill and the full reward, with long partnerships");
  assert.deepEqual([longterm.config.seeds, longterm.config.generations, longterm.runs.length], [10, 100, 2 * 10]);
  assert.equal(longterm.runs.reduce((all, r) => all + r.generations, 0), 2000, "2 cells x 10 seeds x 100 generations");
  assert.deepEqual([...new Set(longterm.runs.map((r) => `${r.killerGain}|${r.meanPartnership}`))].sort(), ["0|2400", "1|2400"]);
  assert.ok(longterm.runs.every((r) => r.config.engine.meanPartnershipSeconds === 2400 && [0, 1].includes(r.config.engine.killerGain)), "the engine gets the control as it is written");
  for (const plan of [smoke, pilot, full, longterm]) assert.equal(plan.config.experiment.population, 100);
});

test("every cell has the same seeds, 1 to the number asked for, and each run has its own copy of the full config", () => {
  const plan = tiny("t", { seeds: 3 });
  assert.deepEqual([...new Set(plan.runs.map((r) => r.seed))], [1, 2, 3]);
  const cells = new Map();
  for (const r of plan.runs) cells.set(`${r.killerGain}|${r.meanPartnership}`, (cells.get(`${r.killerGain}|${r.meanPartnership}`) ?? 0) + 1);
  assert.deepEqual([...cells.values()], [3, 3, 3, 3]);
  const r = plan.runs.find((x) => x.killerGain === 1 && x.meanPartnership === Infinity);
  assert.equal(r.config.killerGain, 1);
  assert.equal(r.config.meanPartnershipSeconds, Infinity);
  assert.equal(r.config.engine.killerGain, 1, "the control is in the engine's config");
  assert.equal(r.config.engine.meanPartnershipSeconds, Infinity);
  assert.equal(r.config.engine.world.width, 600);
  assert.equal(r.config.experiment.population, 12);
  assert.equal(r.config.generations, 3);
  assert.equal(Object.isFrozen(r.config.engine) || Object.isFrozen(r.config.experiment), false, "a run's config is a copy, not the frozen game config");
  assert.equal(CONFIG.killerGain, 1);
  assert.equal(CONFIG.meanPartnershipSeconds, Infinity);
});

test("the strategies are kept as an ordered list, and their order is part of what a sweep is", () => {
  const sim = simulationPart();
  assert.deepEqual(sim.strategies.map((s) => s.name), Object.keys(EXPERIMENT.strategies));
  assert.deepEqual(sim.strategies[3], { name: "BETRAYER", give: "reciprocate", kill: "partners" });
  assert.deepEqual(sim.strategies[4], { name: "PREDATOR", give: "never", kill: "anyone" });
  assert.equal("stats" in sim || "sweep" in sim || "live" in sim || "control" in sim, false, "how results are read and requested is not part of what is simulated");
  const reversed = { ...TINY, strategies: Object.fromEntries(Object.entries(TINY.strategies).reverse()) };
  assert.notEqual(tiny("t").hash, tiny("t", { experiment: reversed }).hash, "another order of the labels is another experiment");
});

test("a sweep's hash changes with anything that changes what it simulates, and with nothing else", () => {
  const base = tiny("t");
  assert.equal(tiny("t").hash, base.hash);
  assert.equal(tiny("another name").hash, base.hash, "the name is not part of the config");
  const changed = (over) => tiny("t", over).hash;
  assert.notEqual(changed({ seeds: 3 }), base.hash);
  assert.notEqual(changed({ generations: 4 }), base.hash);
  assert.notEqual(changed({ experiment: { ...TINY, mutationRate: 0.02 } }), base.hash);
  assert.notEqual(changed({ experiment: { ...TINY, policy: { ...TINY.policy, reach: 91 } } }), base.hash);
  assert.notEqual(changed({ engine: { ...ENGINE, eject: { ...ENGINE.eject, giftCost: 13 } } }), base.hash);
  assert.notEqual(changed({ axes: { killerGain: [0, 0.5], meanPartnershipSeconds: [10, Infinity] } }), base.hash);
  assert.equal(changed({ experiment: { ...TINY, stats: { ...TINY.stats, bootstrapResamples: 5 }, live: { ...TINY.live, pollSeconds: 1 } } }), base.hash, "the settings for reading results are not part of the simulation");
  assert.equal(changed({ experiment: { ...TINY, control: { ...TINY.control, maxSeeds: 5, nameLength: 9, niceness: 0, stopSeconds: 1 } } }), base.hash, "nor are the limits on what the website may ask for, or how its runner behaves");
  assert.equal(hashOf(base.config), base.hash);
});

test("a plan needs a preset or axes, real counts and a name, and knows its presets", () => {
  assert.throws(() => planSweep({ preset: "enormous" }), /no preset called enormous/);
  assert.throws(() => planSweep({ name: "x" }), /preset or its own axes/);
  assert.throws(() => tiny("t", { seeds: 0 }), /at least one seed/);
  assert.throws(() => tiny("t", { generations: 2.5 }), /at least one generation/);
  assert.throws(() => tiny(""), /needs a name/);
  assert.equal(planSweep({ preset: "smoke", seeds: 3 }).runs.length, 12, "a preset's numbers can be overridden");
  assert.equal(planSweep({ preset: "smoke", name: "mine" }).name, "mine");
});

// ---- running ---------------------------------------------------------------------------------------

test("a sweep run in parallel stores exactly what each run gives when it is played alone", async () => {
  const plan = tiny("parallel");
  const store = new LabStore(":memory:");
  const result = await run(store, plan);
  assert.deepEqual([result.finished, result.failed, result.aborted], [8, [], false]);

  // The same runs, one after another in this process, put into a store of their own.
  const serial = new LabStore(":memory:");
  const id = serial.createSweep({ name: "serial", config: plan.config, git: GIT });
  serial.ensureRuns(id, plan.runs, GIT.commit);
  for (const r of serial.pendingRuns(id)) {
    playRun({ runId: r.id, seed: r.seed, generations: r.generations, completed: 0, labels: r.labels, config: r.config }, (m) => serial.recordGeneration(m.runId, m.generation, m, m.next));
  }
  const a = dump(store);
  assert.equal(a.runs.length, 8);
  assert.ok(a.runs.every((r) => r.completed === 3));
  assert.equal(a.strategies.length, 8 * 3 * Object.keys(EXPERIMENT.strategies).length, "a row for each strategy in each generation of each run");
  assert.deepEqual(a, dump(serial));
  assert.ok(a.partnerships.length > 0 && a.strategies.some((s) => s.gifts_given > 0), "the tiny worlds were lively enough for the comparison to mean something");
});

test("a sweep that is stopped and run again gives exactly the results of one that was never stopped", async () => {
  const whole = new LabStore(":memory:");
  await run(whole, tiny("s"));

  const store = new LabStore(":memory:");
  const stop = new AbortController();
  let stored = 0;
  const first = await run(store, tiny("s"), { signal: stop.signal, onGenerationStored: () => ++stored === 7 && stop.abort() });
  assert.equal(first.aborted, true);
  assert.ok(first.finished < 8);
  const partial = dump(store);
  assert.ok(partial.generations.length >= 7 && partial.generations.length < 24, `${partial.generations.length} generations are stored`);
  // Whatever was stored is whole: a run that has stored n generations has exactly n of them, and a checkpoint to go on from.
  for (const r of partial.runs) assert.equal(partial.generations.filter((g) => g.seed === r.seed && g.killer_gain === r.killer_gain && g.mean_partnership === r.mean_partnership).length, r.completed);

  const second = await run(store, tiny("s"));
  assert.deepEqual([second.failed, second.aborted], [[], false]);
  assert.deepEqual(dump(store), dump(whole));
});

test("stopping again and again, a few generations at a time, changes nothing either", async () => {
  const whole = new LabStore(":memory:");
  await run(whole, tiny("s", { seeds: 1 }), { procs: 2 });
  const store = new LabStore(":memory:");
  for (let attempt = 0; attempt < 6; attempt++) {
    const stop = new AbortController();
    let stored = 0;
    await run(store, tiny("s", { seeds: 1 }), { procs: 2, signal: stop.signal, onGenerationStored: () => ++stored === 2 && stop.abort() });
  }
  await run(store, tiny("s", { seeds: 1 }), { procs: 2 });
  assert.deepEqual(dump(store), dump(whole));
});

test("a sweep that is already complete does nothing when asked again", async () => {
  const store = new LabStore(":memory:");
  await run(store, tiny("s"));
  const before = dump(store);
  const again = await run(store, tiny("s"));
  assert.deepEqual([again.finished, again.failed, again.aborted], [0, [], false]);
  assert.deepEqual(dump(store), before);
});

test("a sweep is not continued with a different config, and a note is made when the code has changed", async () => {
  const store = new LabStore(":memory:");
  await run(store, tiny("s", { seeds: 1 }));
  await assert.rejects(run(store, tiny("s", { seeds: 1, generations: 4 })), /already exists with a different config/);
  await assert.rejects(run(store, tiny("s", { seeds: 1, experiment: { ...TINY, mutationRate: 0.5 } })), /different config/);
  const notes = [];
  await run(store, tiny("s", { seeds: 1 }), { git: { commit: "b".repeat(40), dirty: true }, log: (line) => notes.push(line) });
  assert.ok(notes.some((n) => n.includes("started at commit aaaaaaaaaa") && n.includes("now at bbbbbbbbbb")), notes.join("\n"));
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM sweeps").get().n, 1);
});

test("a partnership that never ends is called never in what a sweep says, as everywhere else, and not Infinity", async () => {
  assert.deepEqual([15, 0.5, Infinity].map(lengthText), ["15", "0.5", "never"]);
  const notes = [];
  await run(new LabStore(":memory:"), tiny("s", { seeds: 1 }), { log: (line) => notes.push(line) });
  const done = notes.filter((n) => /^run \d+\/\d+ done/.test(n));
  assert.equal(done.length, 4);
  assert.ok(done.some((n) => /meanPartnership never, seed 1$/.test(n)), done.join("\n"));
  assert.ok(done.some((n) => /meanPartnership 10, seed 1$/.test(n)));
  assert.ok(!notes.some((n) => /Infinity/.test(n)));
});

test("a sweep with more seeds is a new sweep, and leaves the old one as it was", async () => {
  const store = new LabStore(":memory:");
  await run(store, tiny("s", { seeds: 1 }));
  const before = dump(store);
  const more = await run(store, tiny("s2", { seeds: 2 }));
  assert.equal(more.finished, 8);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM sweeps").get().n, 2);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE sweep_id = 1").get().n, 4, "the first sweep still has its own four runs");
  assert.equal(before.runs.length, 4);
});

test("a run that fails is reported, stores nothing half-done, and the others carry on", async () => {
  const broken = { ...TINY, strategies: { ...TINY.strategies, ALLC: { give: "sometimes", kill: "never" } } };
  const store = new LabStore(":memory:");
  const result = await run(store, tiny("s", { experiment: broken, seeds: 1 }));
  assert.equal(result.failed.length, 4);
  assert.match(result.failed[0].message, /give must be one of/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM generations").get().n, 0);
  assert.equal(store.db.prepare("SELECT SUM(completed) AS n FROM runs").get().n, 0);
});

test("one process or many, the same sweep", async () => {
  const one = new LabStore(":memory:");
  await run(one, tiny("s", { seeds: 1 }), { procs: 1 });
  const many = new LabStore(":memory:");
  await run(many, tiny("s", { seeds: 1 }), { procs: 8 });
  assert.deepEqual(dump(one), dump(many));
});
