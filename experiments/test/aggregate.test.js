// What the lab reports, checked against arithmetic done here, on a store filled with numbers chosen so that
// the right answers can be worked out by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { EXPERIMENT } from "@arena/shared";
import { METRICS, cellDetail, getSweep, listSweeps, progress, sweepSummary, tailLength } from "../src/aggregate.js";
import { LabStore } from "../src/store.js";
import { bootstrapMean, mean, rngFor } from "../src/stats.js";

const NAMES = ["ALLC", "ALLD", "TFT", "BETRAYER"];
const POP = 100;
const SECONDS = 300;
const GENERATIONS = 8; // the tail is the last two
const AXES = { killerGain: [0, 1], meanPartnershipSeconds: [15, 240] };
const config = {
  axes: AXES,
  seeds: 4,
  generations: GENERATIONS,
  engine: { eject: { giftBenefit: 24, giftCost: 12 } },
  experiment: { strategies: NAMES.map((name) => ({ name })), population: POP, generationSeconds: SECONDS, timeoutSeconds: 30 },
};

// How each cell's TFT share moves: [start, change per generation].
const TRACK = { "0|15": [0.25, -0.03], "1|15": [0.25, 0.0], "0|240": [0.25, 0.04], "1|240": [0.3, 0.02] };
// `spread` is how much more TFT each seed has than the one before; with it, BETRAYER differs from seed to seed too, which it otherwise does not
const tftCount = (cell, seed, g, spread = 0.005) => Math.max(0, Math.min(75, Math.round((TRACK[cell][0] + TRACK[cell][1] * g + spread * seed) * POP)));
// TFT and BETRAYER as above; what is left is shared among the others, the last of them taking what a whole share each leaves over
const countsOf = (cell, seed, g, names = NAMES, spread = undefined) => {
  const tft = tftCount(cell, seed, g, spread);
  const betrayer = 20 + (spread === undefined ? 0 : (seed * 3) % 7);
  const rest = POP - tft - betrayer;
  const others = names.filter((n) => n !== "TFT" && n !== "BETRAYER");
  const each = Math.floor(rest / others.length);
  return names.map((n) => (n === "TFT" ? tft : n === "BETRAYER" ? betrayer : n === others.at(-1) ? rest - each * (others.length - 1) : each));
};

// Rows of partnerships per generation, the same for every run: no BETRAYER ones give w = 50 / 60 and M = 200.
const PARTNERSHIPS = [
  { reason: "separation", betrayer: 0, n: 10, durSum: 300, exchSum: 40, massSum: 40 * 200, massN: 40 },
  { reason: "generation_end", betrayer: 0, n: 5, durSum: 200, exchSum: 25, massSum: 25 * 200, massN: 25 },
  { reason: "betrayal", betrayer: 1, n: 4, durSum: 60, exchSum: 8, massSum: 8 * 900, massN: 8 },
  { reason: "inactivity", betrayer: 1, n: 2, durSum: 100, exchSum: 6, massSum: 6 * 900, massN: 6 },
];

function stats(cell, seed, g, names = NAMES, spread = undefined) {
  const counts = countsOf(cell, seed, g, names, spread);
  return names.map((name, k) => ({
    count: counts[k],
    fitness: counts[k] ? 100 + 50 * k + seed : null,
    deaths: k === 0 ? 2 : 0,
    kills: k === 3 ? 4 : 0,
    betrayals: k === 3 ? 3 : 0,
    giftsGiven: [20, 0, 50 + g, 10, 0][k],
    giftsRepaid: [5, 0, 30, 2, 0][k],
    ejects: [20, 0, 50, 10, 0][k],
    foodIncome: counts[k] * 300,
    giftIncome: counts[k] * 100,
    killIncome: k === 3 ? 400 : 0,
  }));
}

// `finished` is how many seeds of each cell are done; `partial` is how many generations the next seed has stored.
function build({ finished = { "0|15": 4, "1|15": 4, "0|240": 4, "1|240": 2 }, partial = { "1|240": 3 }, seeds = config.seeds, names = NAMES, spread = undefined } = {}) {
  const store = new LabStore(":memory:");
  const sweepConfig = { ...config, seeds, experiment: { ...config.experiment, strategies: names.map((name) => ({ name })) } };
  const sweepId = store.createSweep({ name: "synthetic", preset: null, config: sweepConfig, git: { commit: "c0ffee", dirty: false } });
  const plan = [];
  for (const [cell, n] of Object.entries(finished)) {
    for (let seed = 1; seed <= seeds; seed++) plan.push({ cell, seed, upTo: seed <= n ? GENERATIONS : seed === n + 1 && partial[cell] ? partial[cell] : 0 });
  }
  store.ensureRuns(
    sweepId,
    plan.map(({ cell, seed }) => {
      const [g, l] = cell.split("|").map(Number);
      return { killerGain: g, meanPartnership: l, seed, generations: GENERATIONS, config: { cell }, labels: [0] };
    }),
    "c0ffee",
  );
  const runs = new Map(store.pendingRuns(sweepId).map((r) => [`${r.killerGain}|${r.meanPartnership}|${r.seed}`, r.id]));
  for (const { cell, seed, upTo } of plan) {
    const id = runs.get(`${cell}|${seed}`);
    for (let g = 0; g < upTo; g++) store.recordGeneration(id, g, { strategies: stats(cell, seed, g, names, spread), partnerships: PARTNERSHIPS, separations: 7, ms: 1 }, [0]);
  }
  return { store, sweepId };
}

const cellOf = (summary, g, l) => summary.cells.find((c) => c.killerGain === g && c.meanPartnership === l);
const OPTIONS = { bootstrapResamples: 600, bandResamples: 200 };
const LEAST = EXPERIMENT.stats.minBootstrapSeeds; // seeds from which an interval is a bootstrap, and below which it is the range

test("the tail is the last quarter of the generations, and at least one", () => {
  assert.equal(tailLength(200, 0.25), 50);
  assert.equal(tailLength(8, 0.25), 2);
  assert.equal(tailLength(5, 0.25), 2);
  assert.equal(tailLength(1, 0.25), 1);
  assert.equal(tailLength(3, 0.01), 1);
  assert.equal(tailLength(200), Math.ceil(EXPERIMENT.stats.tailFraction * 200));
});

test("reciprocity survival of a cell is the mean over its seeds of each seed's mean TFT share in the last quarter of the generations", () => {
  const { store } = build();
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  assert.equal(summary.tailGenerations, 2);
  assert.equal(summary.baseline, 0.25);
  for (const cell of ["0|15", "1|15", "0|240"]) {
    const perSeed = [1, 2, 3, 4].map((seed) => mean([GENERATIONS - 2, GENERATIONS - 1].map((g) => tftCount(cell, seed, g) / POP)));
    const [g, l] = cell.split("|").map(Number);
    const c = cellOf(summary, g, l);
    assert.equal(c.metrics.tftShare.n, 4);
    assert.ok(Math.abs(c.metrics.tftShare.mean - mean(perSeed)) < 1e-12, `${cell}: ${c.metrics.tftShare.mean} against ${mean(perSeed)}`);
    assert.ok(c.metrics.tftShare.lo <= c.metrics.tftShare.mean && c.metrics.tftShare.mean <= c.metrics.tftShare.hi);
    assert.equal(c.seedsDone, 4);
    assert.equal(c.complete, true);
    const expected = bootstrapMean(perSeed, { resamples: OPTIONS.bootstrapResamples, confidence: EXPERIMENT.stats.confidence, minSeeds: LEAST, rng: rngFor(`${summary.sweep.configHash}|${g}|${l}|tftShare`) });
    assert.deepEqual(c.metrics.tftShare, expected, "the interval is made over SEEDS, with a generator named by the cell");
    assert.equal(c.metrics.tftShare.kind, "range", "and four seeds are too few for a bootstrap");
    assert.deepEqual([c.metrics.tftShare.lo, c.metrics.tftShare.hi], [Math.min(...perSeed), Math.max(...perSeed)]);
  }
  assert.ok(cellOf(summary, 0, 240).metrics.tftShare.mean > 0.25, "this cell's TFT grew");
  assert.ok(cellOf(summary, 0, 15).metrics.tftShare.mean < 0.25, "and this one's died back");
});

// ---- every strategy's share ---------------------------------------------------------------------------------------

test("every strategy's share over the tail is in the summary, with the same interval as the metrics have: the mean over seeds of each seed's tail mean", () => {
  const { store } = build();
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  for (const cell of ["0|15", "1|15", "0|240"]) {
    const [g, l] = cell.split("|").map(Number);
    const c = cellOf(summary, g, l);
    assert.deepEqual(Object.keys(c.tailShares), NAMES, "by name, in the order of the sweep's strategies");
    NAMES.forEach((name, k) => {
      const perSeed = [1, 2, 3, 4].map((seed) => mean([GENERATIONS - 2, GENERATIONS - 1].map((gen) => countsOf(cell, seed, gen)[k] / POP)));
      const share = c.tailShares[name];
      assert.ok(Math.abs(share.mean - mean(perSeed)) < 1e-12, `${cell} ${name}: ${share.mean} against ${mean(perSeed)}`);
      assert.equal(share.n, 4);
      assert.equal(share.kind, "range");
      assert.deepEqual([share.lo, share.hi], [Math.min(...perSeed), Math.max(...perSeed)], `${cell} ${name}: four seeds, so their range`);
    });
    assert.ok(Math.abs(NAMES.reduce((sum, name) => sum + c.tailShares[name].mean, 0) - 1) < 1e-12, "the means add up to the whole population");
    assert.deepEqual(c.tailShares.TFT, c.metrics.tftShare, "TFT's share is the metric of that name, the same numbers");
    assert.deepEqual(c.tailShares.BETRAYER, c.metrics.betrayerShare);
  }
});

test("a strategy's share has a bootstrap interval from five seeds on, and TFT's and BETRAYER's are the metrics' own, with the same generator", () => {
  // seeds that differ enough for an interval to depend on which resamples were drawn, which they hardly do in the other fixtures
  const spread = 0.037;
  const { store } = build({ seeds: 6, finished: { "0|15": 6, "1|15": 6, "0|240": 6, "1|240": 6 }, partial: {}, spread });
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  for (const [g, l] of [[0, 15], [1, 15], [0, 240], [1, 240]]) {
    const c = cellOf(summary, g, l);
    for (const name of NAMES) {
      assert.equal(c.tailShares[name].kind, "bootstrap", `${g}|${l} ${name}`);
      assert.equal(c.tailShares[name].n, 6);
      assert.ok(c.tailShares[name].lo <= c.tailShares[name].mean && c.tailShares[name].mean <= c.tailShares[name].hi, name);
    }
    assert.ok(c.tailShares.TFT.hi > c.tailShares.TFT.lo && c.tailShares.BETRAYER.hi > c.tailShares.BETRAYER.lo, "the seeds differ, so there is an interval to compare");
    assert.deepEqual(c.tailShares.TFT, c.metrics.tftShare, `${g}|${l}: even where a bootstrap makes the interval depend on the generator`);
    assert.deepEqual(c.tailShares.BETRAYER, c.metrics.betrayerShare, `${g}|${l}`);
  }
  // each other strategy has a generator of its own, so no two of them are resampled in step
  const c = cellOf(summary, 0, 240);
  const perSeed = (k) => [1, 2, 3, 4, 5, 6].map((seed) => mean([GENERATIONS - 2, GENERATIONS - 1].map((gen) => countsOf("0|240", seed, gen, NAMES, spread)[k] / POP)));
  for (const [k, name] of [[0, "ALLC"], [1, "ALLD"]]) {
    const expected = bootstrapMean(perSeed(k), { resamples: OPTIONS.bootstrapResamples, confidence: EXPERIMENT.stats.confidence, minSeeds: LEAST, rng: rngFor(`${summary.sweep.configHash}|0|240|share|${name}`) });
    assert.deepEqual(c.tailShares[name], expected, name);
  }
  assert.notDeepEqual([c.tailShares.ALLC.lo, c.tailShares.ALLC.hi], [c.tailShares.ALLD.lo, c.tailShares.ALLD.hi], "two strategies with their own numbers have their own intervals");
});

test("a cell with no finished seed has no shares, and a sweep made with five strategies has five", () => {
  const { store } = build();
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  assert.deepEqual(Object.values(cellOf(summary, 1, 240).tailShares).map((s) => s.n), [2, 2, 2, 2]);
  const blank = build({ finished: { "0|15": 0, "1|15": 4, "0|240": 4, "1|240": 4 }, partial: {} });
  const empty = cellOf(sweepSummary(blank.store, "synthetic", OPTIONS), 0, 15);
  assert.deepEqual(Object.keys(empty.tailShares), NAMES);
  assert.ok(Object.values(empty.tailShares).every((s) => s === null));

  const five = ["ALLC", "ALLD", "TFT", "BETRAYER", "PREDATOR"];
  const withFive = build({ names: five });
  const s5 = sweepSummary(withFive.store, "synthetic", OPTIONS);
  assert.equal(s5.baseline, 0.2);
  const c = cellOf(s5, 0, 240);
  assert.deepEqual(Object.keys(c.tailShares), five);
  five.forEach((name, k) => {
    const perSeed = [1, 2, 3, 4].map((seed) => mean([GENERATIONS - 2, GENERATIONS - 1].map((gen) => countsOf("0|240", seed, gen, five)[k] / POP)));
    assert.ok(Math.abs(c.tailShares[name].mean - mean(perSeed)) < 1e-12, name);
  });
  assert.ok(Math.abs(five.reduce((sum, name) => sum + c.tailShares[name].mean, 0) - 1) < 1e-12);
  assert.deepEqual(c.tailShares.TFT, c.metrics.tftShare);
  assert.ok(c.tailShares.PREDATOR.mean > 0);
});

test("a sweep with no TFT has a null TFT metric and still has the shares of the strategies it has", () => {
  const names = ["ALLC", "ALLD", "BETRAYER"];
  const { store } = build({ names });
  const c = cellOf(sweepSummary(store, "synthetic", OPTIONS), 0, 240);
  assert.equal(c.metrics.tftShare, null);
  assert.deepEqual(Object.keys(c.tailShares), names);
  assert.ok(Math.abs(names.reduce((sum, name) => sum + c.tailShares[name].mean, 0) - 1) < 1e-12);
});

test("a cell with seeds still to finish says so, and its numbers come only from those that have", () => {
  const { store } = build();
  const c = cellOf(sweepSummary(store, "synthetic", OPTIONS), 1, 240);
  assert.deepEqual([c.seedsPlanned, c.seedsStarted, c.seedsDone, c.complete], [4, 3, 2, false]);
  assert.equal(c.metrics.tftShare.n, 2);
  const perSeed = [1, 2].map((seed) => mean([6, 7].map((g) => tftCount("1|240", seed, g) / POP)));
  assert.ok(Math.abs(c.metrics.tftShare.mean - mean(perSeed)) < 1e-12);
  assert.equal(c.generationsDone, 8 + 8 + 3 + 0);
  assert.equal(c.generationsPlanned, 32);
});

test("a seed that has run into the tail but not finished is left out of the numbers, however far it has got", () => {
  const { store } = build({ partial: { "1|240": 7 } }); // seven of eight generations: all but the last of the tail
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  const c = cellOf(summary, 1, 240);
  assert.deepEqual([c.seedsDone, c.seedsStarted, c.metrics.tftShare.n], [2, 3, 2]);
  assert.equal(c.theory.partnerships, 15 * 2 * GENERATIONS, "w and M leave it out too");
  assert.equal(cellDetail(store, "synthetic", 1, 240, OPTIONS).theory.partnerships, 15 * 2 * GENERATIONS);
  assert.equal(cellDetail(store, "synthetic", 1, 240, OPTIONS).shares[2].series[6].n, 3, "but the history shows it as far as it has got");
});

test("a cell with no finished seed has no values, not zeros", () => {
  const { store } = build({ finished: { "0|15": 4, "1|15": 0, "0|240": 4, "1|240": 2 }, partial: {} });
  const c = cellOf(sweepSummary(store, "synthetic", OPTIONS), 1, 15);
  assert.deepEqual([c.seedsDone, c.seedsStarted, c.complete], [0, 0, false]);
  assert.equal(c.metrics.tftShare, null);
  assert.equal(c.theory, null);
  assert.equal(c.seedsPlanned, 4);
});

test("the other metrics are rates over the same tail, in the units the dashboard labels them with", () => {
  const { store } = build();
  const c = cellOf(sweepSummary(store, "synthetic", OPTIONS), 0, 240);
  const minutes = SECONDS / 60;
  const tail = [6, 7];
  const perSeed = (f) => [1, 2, 3, 4].map((seed) => mean(tail.map((g) => f(seed, g))));
  const giftsPerMinute = perSeed((seed, g) => (20 + 0 + 50 + g + 10) / (POP * minutes));
  const betrayalsPerMinute = perSeed(() => 3 / (POP * minutes));
  const fitness = perSeed((seed, g) => {
    const counts = countsOf("0|240", seed, g);
    return counts.reduce((s, n, k) => s + (n ? n * (100 + 50 * k + seed) : 0), 0) / POP;
  });
  const betrayerShare = perSeed((seed, g) => countsOf("0|240", seed, g)[3] / POP);
  assert.ok(Math.abs(c.metrics.giftRate.mean - mean(giftsPerMinute)) < 1e-12);
  assert.ok(Math.abs(c.metrics.betrayalRate.mean - mean(betrayalsPerMinute)) < 1e-12);
  assert.ok(Math.abs(c.metrics.meanFitness.mean - mean(fitness)) < 1e-9);
  assert.ok(Math.abs(c.metrics.betrayerShare.mean - mean(betrayerShare)) < 1e-12);
  for (const key of Object.keys(METRICS)) {
    assert.equal(typeof METRICS[key].label, "string");
    assert.equal(typeof METRICS[key].unit, "string");
  }
  assert.deepEqual(METRICS.tftShare.scale, [0, 1]);
  assert.deepEqual(METRICS.betrayerShare.scale, [0, 1]);
  assert.equal(METRICS.giftRate.scale, null);
});

test("w, the mass at stake, the threshold and the margin come from partnerships no BETRAYER was in, with cut-off ones not counted as endings", () => {
  const { store } = build();
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  const free = cellOf(summary, 0, 240).theory;
  const gens = 4 * GENERATIONS; // seeds x generations pooled
  assert.equal(free.partnerships, 15 * gens);
  assert.equal(free.continuations, (30 + 20) * gens, "exchanges beyond the first of each partnership");
  assert.equal(free.endings, 10 * gens, "only the separations: the cut-off ones are unfinished");
  assert.ok(Math.abs(free.w.value - 50 / 60) < 1e-12);
  assert.equal(free.partnerMass, 200);
  assert.equal(free.threshold, 0.5, "with nothing to gain by eating a partner the threshold is c / b");
  assert.ok(Math.abs(free.margin.value - (50 / 60 - 0.5)) < 1e-12);
  assert.ok(free.w.lo <= free.w.value && free.w.value <= free.w.hi);

  const killer = cellOf(summary, 1, 240).theory;
  const needed = 1 - 12 / (24 + 1 * 200);
  assert.ok(Math.abs(killer.threshold - needed) < 1e-12);
  assert.ok(Math.abs(killer.margin.value - (50 / 60 - needed)) < 1e-12);
  assert.ok(killer.margin.value < 0, "when killing pays, the same w is not enough");
});

test("every cell is listed, in the order of the axes, with its place in the grid", () => {
  const { store } = build();
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  assert.deepEqual(summary.cells.map((c) => [c.killerGain, c.meanPartnership]), [[0, 15], [1, 15], [0, 240], [1, 240]]);
  assert.deepEqual(Object.keys(summary.metrics), Object.keys(METRICS));
  assert.equal(summary.sweep.name, "synthetic");
  assert.deepEqual(summary.sweep.strategies, NAMES);
  assert.equal(summary.sweep.gitCommit, "c0ffee");
});

test("sweeps are found by name or id and listed newest first, with their progress", () => {
  const { store, sweepId } = build();
  store.createSweep({ name: "later", config, git: { commit: "x", dirty: true } });
  assert.equal(getSweep(store, "synthetic").id, sweepId);
  assert.equal(getSweep(store, sweepId).name, "synthetic");
  assert.equal(getSweep(store, "nope"), null);
  assert.equal(sweepSummary(store, "nope"), null);
  const list = listSweeps(store);
  assert.deepEqual(list.map((s) => s.name), ["later", "synthetic"]);
  assert.equal(list[0].gitDirty, true);
  assert.equal(list[1].progress.runs, 16);
});

test("progress counts runs and generations, and says whether the sweep is running and how long it has to go", () => {
  const { store, sweepId } = build();
  const now = new Date();
  const p = progress(store, sweepId, { now });
  assert.equal(p.runs, 16);
  assert.equal(p.runsDone, 14);
  assert.equal(p.runsStarted, 15);
  assert.equal(p.generationsDone, 14 * GENERATIONS + 3);
  assert.equal(p.generationsTotal, 16 * GENERATIONS);
  assert.equal(p.complete, false);
  assert.equal(p.active, true, "something was stored a moment ago");
  assert.ok(p.generationsPerMinute > 0);
  assert.ok(p.secondsRemaining > 0);
  assert.ok(Math.abs(p.secondsRemaining - ((p.generationsTotal - p.generationsDone) / p.generationsPerMinute) * 60) < 1e-6);

  const later = progress(store, sweepId, { now: new Date(now.getTime() + (EXPERIMENT.live.activeSeconds + 5) * 1000) });
  assert.deepEqual([later.active, later.generationsPerMinute, later.secondsRemaining], [false, null, null], "a sweep that has stored nothing for a while is not running");
  assert.equal(later.generationsDone, p.generationsDone);

  const done = build({ finished: { "0|15": 4, "1|15": 4, "0|240": 4, "1|240": 4 }, partial: {} });
  const finished = progress(done.store, done.sweepId, { now: new Date() });
  assert.equal(finished.complete, true);
  assert.equal(finished.secondsRemaining, null);
});

test("a sweep with nothing in it yet has nothing to report, and no rate", () => {
  const store = new LabStore(":memory:");
  const id = store.createSweep({ name: "empty", config, git: { commit: "x", dirty: false } });
  const p = progress(store, id);
  assert.deepEqual([p.runs, p.generationsDone, p.active, p.complete, p.lastStoredAt], [0, 0, false, false, null]);
  const summary = sweepSummary(store, "empty", OPTIONS);
  assert.ok(summary.cells.every((c) => c.seedsPlanned === 0 && c.metrics.tftShare === null));
});

// ---- one cell ---------------------------------------------------------------------------------------

test("a cell's history has each strategy's share generation by generation: the mean over seeds, an interval, and every seed on its own", () => {
  const { store } = build();
  const d = cellDetail(store, "synthetic", 0, 240, OPTIONS);
  assert.deepEqual(d.cell, { killerGain: 0, meanPartnership: 240 });
  assert.equal(d.baseline, 0.25);
  assert.deepEqual(d.shares.map((s) => s.name), NAMES);
  const tft = d.shares[2];
  assert.equal(tft.series.length, GENERATIONS);
  for (const point of tft.series) {
    const values = [1, 2, 3, 4].map((seed) => tftCount("0|240", seed, point.generation) / POP);
    assert.ok(Math.abs(point.mean - mean(values)) < 1e-12);
    assert.equal(point.n, 4);
    assert.ok(point.lo <= point.mean + 1e-12 && point.mean <= point.hi + 1e-12);
  }
  assert.deepEqual(tft.perSeed.map((s) => s.seed), [1, 2, 3, 4]);
  assert.deepEqual(tft.perSeed[1].values, Array.from({ length: GENERATIONS }, (_, g) => tftCount("0|240", 2, g) / POP));
  for (let g = 0; g < GENERATIONS; g++) assert.ok(Math.abs(d.shares.reduce((s, x) => s + x.series[g].mean, 0) - 1) < 1e-9, "shares add up to one");
});

test("a cell's detail says which generations are the tail and how its intervals were made, as the summary does", () => {
  const { store } = build();
  const d = cellDetail(store, "synthetic", 0, 240, OPTIONS);
  const s = sweepSummary(store, "synthetic", OPTIONS);
  assert.equal(d.tailGenerations, 2);
  assert.equal(d.tailGenerations, s.tailGenerations);
  assert.deepEqual(d.stats, { tailFraction: 0.25, confidence: 0.95, resamples: 600, minBootstrapSeeds: 5 });
  assert.deepEqual(d.stats, s.stats);
});

test("an interval is a bootstrap from five seeds on and the range of the seeds below that, in every place the numbers are given", () => {
  const { store } = build({ seeds: 6, finished: { "0|15": 6, "1|15": 5, "0|240": 4, "1|240": 3 }, partial: { "0|240": 3 } });
  const summary = sweepSummary(store, "synthetic", OPTIONS);
  const kinds = (c) => [...Object.values(c.metrics).map((m) => m.kind), c.theory.w.kind, c.theory.margin.kind];
  const expectKind = (g, l, kind, seeds) => {
    const c = cellOf(summary, g, l);
    assert.equal(c.seedsDone, seeds);
    assert.ok(kinds(c).every((k) => k === kind), `${g}|${l} with ${seeds} seeds: ${kinds(c)}`);
    for (const m of [...Object.values(c.metrics), c.theory.w, c.theory.margin]) assert.equal(m.n, seeds);
  };
  expectKind(0, 15, "bootstrap", 6);
  expectKind(1, 15, "bootstrap", 5);
  expectKind(0, 240, "range", 4);
  expectKind(1, 240, "range", 3);

  // the range is the smallest and the largest seed, whatever else is going on in the cell
  const four = cellOf(summary, 0, 240).metrics.tftShare;
  const perSeed = [1, 2, 3, 4].map((seed) => mean([GENERATIONS - 2, GENERATIONS - 1].map((g) => tftCount("0|240", seed, g) / POP)));
  assert.deepEqual([four.lo, four.hi], [Math.min(...perSeed), Math.max(...perSeed)]);
  assert.ok(four.lo < four.mean && four.mean < four.hi);

  // the headline numbers of the cell's detail, from the seeds that finished
  const d = cellDetail(store, "synthetic", 0, 240, OPTIONS);
  assert.ok([d.length.measured, d.length.measuredWithoutBetrayer, d.length.measuredFromSeparation, d.theory.w, d.theory.margin].every((m) => m.kind === "range" && m.n === 4));
  const full = cellDetail(store, "synthetic", 0, 15, OPTIONS);
  assert.ok([full.length.measured, full.length.measuredWithoutBetrayer, full.length.measuredFromSeparation, full.theory.w, full.theory.margin].every((m) => m.kind === "bootstrap" && m.n === 6));
  assert.ok(full.shares.every((x) => x.series.every((p) => p.n === 6 && p.kind === "bootstrap")));
  assert.ok(full.giftShare.every((p) => p.n === 6 && p.kind === "bootstrap"));
});

test("a history drawn from five seeds at some generations and four at others has both kinds, each point saying which", () => {
  // seeds 1 to 4 of the cell have finished, the fifth has stored three generations, the sixth none
  const { store } = build({ seeds: 6, finished: { "0|15": 4, "1|15": 4, "0|240": 4, "1|240": 4 }, partial: { "0|15": 3 } });
  const d = cellDetail(store, "synthetic", 0, 15, OPTIONS);
  const at = (series) => series.map((p) => [p.n, p.kind]);
  const expected = [[5, "bootstrap"], [5, "bootstrap"], [5, "bootstrap"], [4, "range"], [4, "range"], [4, "range"], [4, "range"], [4, "range"]];
  assert.deepEqual(at(d.shares[2].series), expected);
  assert.deepEqual(at(d.giftShare), expected, "the same for the share of income that was gifts");
  const values = (g, seeds) => seeds.map((seed) => tftCount("0|15", seed, g) / POP);
  assert.deepEqual([d.shares[2].series[3].lo, d.shares[2].series[3].hi], [Math.min(...values(3, [1, 2, 3, 4])), Math.max(...values(3, [1, 2, 3, 4]))], "four seeds: their range");
  const five = d.shares[2].series[1];
  assert.ok(five.lo >= Math.min(...values(1, [1, 2, 3, 4, 5])) && five.hi <= Math.max(...values(1, [1, 2, 3, 4, 5])), "five: a bootstrap interval, inside their range");
  assert.equal(d.shares[2].series.length, GENERATIONS);
});

test("minBootstrapSeeds is an option like every other number here: it moves the line and is reported with the intervals", () => {
  const { store } = build();
  const lowered = { ...OPTIONS, minBootstrapSeeds: 3 };
  const c = cellOf(sweepSummary(store, "synthetic", lowered), 0, 240);
  assert.equal(c.metrics.tftShare.kind, "bootstrap");
  assert.equal(c.theory.w.kind, "bootstrap");
  assert.equal(sweepSummary(store, "synthetic", lowered).stats.minBootstrapSeeds, 3);
  assert.equal(cellDetail(store, "synthetic", 0, 240, lowered).stats.minBootstrapSeeds, 3);
  assert.equal(cellDetail(store, "synthetic", 0, 240, lowered).shares[2].series[7].kind, "bootstrap");
  const raised = { ...OPTIONS, minBootstrapSeeds: 5 };
  assert.equal(cellOf(sweepSummary(store, "synthetic", raised), 0, 240).metrics.tftShare.kind, "range");
});

test("the summary says how fine to look for the predicted boundary, from the config, and not as part of how intervals were made", () => {
  const { store } = build();
  const s = sweepSummary(store, "synthetic", OPTIONS);
  assert.deepEqual(s.boundary, { gainStep: EXPERIMENT.stats.boundaryGainStep, rowSteps: EXPERIMENT.stats.boundaryRowSteps });
  assert.deepEqual(sweepSummary(store, "synthetic", { ...OPTIONS, boundaryGainStep: 0.1, boundaryRowSteps: 4 }).boundary, { gainStep: 0.1, rowSteps: 4 }, "the options override it, as for every other number here");
  assert.equal("boundaryGainStep" in s.stats, false);
});

test("the history also shows the seeds that are still running, and says how many seeds each generation is from", () => {
  const { store } = build();
  const d = cellDetail(store, "synthetic", 1, 240, OPTIONS);
  assert.deepEqual(d.seeds.map((s) => [s.seed, s.completed, s.done]), [[1, 8, true], [2, 8, true], [3, 3, false], [4, 0, false]]);
  const tft = d.shares[2];
  assert.deepEqual(tft.series.map((p) => p.n), [3, 3, 3, 2, 2, 2, 2, 2]);
  assert.deepEqual(tft.perSeed[2].values, [0, 1, 2].map((g) => tftCount("1|240", 3, g) / POP), "a seed has as many values as it has stored generations");
  assert.deepEqual(tft.perSeed[3].values, [], "and one that has stored none has none");
  assert.equal(d.theory.partnerships, 15 * 2 * GENERATIONS, "while its numbers for the whole run use the two that have finished");
});

test("how partnerships ended: the counts and shares of each of the five ways, with and without a BETRAYER", () => {
  const { store } = build();
  const d = cellDetail(store, "synthetic", 0, 240, OPTIONS);
  const per = 4 * GENERATIONS;
  const byReason = Object.fromEntries(d.endings.map((e) => [e.reason, e]));
  assert.deepEqual(d.endings.map((e) => e.reason), ["separation", "betrayal", "killed", "inactivity", "generation_end"]);
  assert.equal(byReason.separation.n, 10 * per);
  assert.equal(byReason.betrayal.n, 4 * per);
  assert.equal(byReason.killed.n, 0);
  assert.equal(byReason.inactivity.n, 2 * per);
  assert.equal(byReason.generation_end.n, 5 * per);
  assert.equal(byReason.inactivity.withBetrayer, 2 * per);
  assert.equal(byReason.separation.withoutBetrayer, 10 * per);
  const total = 21 * per;
  assert.ok(Math.abs(byReason.separation.share - 10 / 21) < 1e-12);
  assert.ok(Math.abs(d.endings.reduce((s, e) => s + e.share, 0) - 1) < 1e-12);
  assert.equal(d.length.partnerships, total);
});

test("how long partnerships lasted against how long they were set to last, allowing for the cut-off ones", () => {
  const { store } = build();
  const d = cellDetail(store, "synthetic", 0, 240, OPTIONS);
  assert.equal(d.length.configured, 240);
  assert.equal(d.length.expectedFromSeparation, 120, "either partner's separation ends it, so a partnership lasts half as long");
  const exposure = 300 + 200 + 60 + 100; // every partnership's time, per generation
  const ended = 10 + 4 + 2; // the cut-off ones are not endings
  assert.ok(Math.abs(d.length.measured.value - exposure / ended) < 1e-9, `${d.length.measured.value}`);
  assert.ok(Math.abs(d.length.measuredWithoutBetrayer.value - (300 + 200) / 10) < 1e-9);
  assert.ok(Math.abs(d.length.measuredFromSeparation.value - exposure / 10) < 1e-9, "time at risk per separation");
  assert.ok(Math.abs(d.length.endedMean - (300 + 60 + 100) / ended) < 1e-9, "the plain mean of those that ended, which is not the same");
  assert.ok(d.length.measured.lo <= d.length.measured.value && d.length.measured.value <= d.length.measured.hi);
});

test("income: where each strategy's mass came from, per player per minute, and the share that was gifts", () => {
  const { store } = build();
  const d = cellDetail(store, "synthetic", 0, 240, OPTIONS);
  const tft = d.income[2];
  assert.equal(tft.name, "TFT");
  assert.ok(Math.abs(tft.foodPerMinute - 300 / (SECONDS / 60)) < 1e-9);
  assert.ok(Math.abs(tft.giftPerMinute - 100 / (SECONDS / 60)) < 1e-9);
  assert.equal(tft.killPerMinute, 0);
  assert.ok(Math.abs(tft.giftShare - 100 / 400) < 1e-12);
  const betrayer = d.income[3];
  assert.ok(betrayer.killPerMinute > 0);
  assert.equal(d.giftShare.length, GENERATIONS);
  assert.ok(d.giftShare.every((p) => p.mean > 0 && p.mean < 1 && p.n === 4));
});

test("a cell that is not in the sweep has no detail, and a sweep that is not there has none", () => {
  const { store } = build();
  assert.equal(cellDetail(store, "synthetic", 0.5, 15, OPTIONS), null);
  assert.equal(cellDetail(store, "nope", 0, 15, OPTIONS), null);
});

test("the numbers do not depend on the order things were stored in, and asking twice gives the same answer", () => {
  const { store } = build();
  assert.deepEqual(sweepSummary(store, "synthetic", OPTIONS), sweepSummary(store, "synthetic", OPTIONS));
  assert.deepEqual(cellDetail(store, "synthetic", 0, 240, OPTIONS), cellDetail(store, "synthetic", 0, 240, OPTIONS));
});
