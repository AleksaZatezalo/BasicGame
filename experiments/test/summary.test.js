import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { LabStore } from "../src/store.js";
import { bootstrap, bootstrapMean, continuation, threshold } from "../src/stats.js";
import { openSweep, planSweep } from "../src/sweep.js";
import { cellDetail, cellSummaries, metricsOf, sweepContext, sweepOverview } from "../src/summary.js";
import { bootstrapSeries } from "../src/stats.js";
import { fakeRecord, tiny } from "./helpers.js";

const GIT = { commit: "d".repeat(40), dirty: false };
const config = tiny();
const GENERATIONS = 4; // so that the window of the last quarter is the last generation alone
const near = (a, b, tolerance = 1e-9, message = "") => assert.ok(Math.abs(a - b) <= tolerance, `${message} ${a} is not within ${tolerance} of ${b}`);

// A sweep of the four corners with three seeds each, filled with numbers that were made up so that the right
// answers can be worked out by hand. `fill(cell, seed, generation)` says what each generation holds.
function build(fill, { seeds = 3, upTo = () => GENERATIONS } = {}) {
  const store = new LabStore(":memory:");
  const plan = planSweep(config, { preset: "smoke", seeds, generations: GENERATIONS });
  const { id } = openSweep(store, plan, GIT);
  for (const run of store.runs(id)) {
    for (let g = 0; g < upTo(run); g++) store.saveGeneration(run.id, g, fakeRecord(fill(run.cell, run.seed, g)));
  }
  return { store, id };
}

// counts are [ALLC, ALLD, TFT, BETRAYER]; the population is 8
const counts = (tft, betrayer = 1) => [8 - tft - betrayer, 0, tft, betrayer];

test("the window is the last quarter of the generations, and what came before it does not count", () => {
  const tftInLast = { 0: [1, 2, 3], 1: [4, 4, 4], 2: [0, 0, 1], 3: [8, 8, 8] };
  const { store, id } = build((cell, seed, g) => ({ counts: g < 3 ? [0, 0, 8, 0] : counts(Math.min(7, tftInLast[cell][seed - 1]), tftInLast[cell][seed - 1] === 8 ? 0 : 1) }));
  const cells = cellSummaries(store, id);
  assert.equal(cells.length, 4);
  const share = (c) => c.metrics["share:TFT"];
  // per seed: that generation's share; across seeds: the mean and a bootstrap interval
  const options = sweepContext(store.sweepById(id)).stats;
  near(share(cells[0]).value, (1 / 8 + 2 / 8 + 3 / 8) / 3);
  near(share(cells[1]).value, 0.5);
  near(share(cells[2]).value, 1 / 24);
  near(share(cells[3]).value, 7 / 8);
  assert.deepEqual(share(cells[0]), bootstrapMean([1 / 8, 2 / 8, 3 / 8], options));
  assert.deepEqual([share(cells[1]).lo, share(cells[1]).hi], [0.5, 0.5], "three seeds that agree have no spread");
  for (const c of cells) {
    assert.ok(share(c).lo <= share(c).value && share(c).value <= share(c).hi);
    assert.equal(c.seeds, 3);
    assert.equal(c.complete, true);
  }
  store.close();
});

test("the share of each strategy is its count over the population, and the shares of a run add up to one", () => {
  const { store, id } = build(() => ({ counts: [1, 2, 3, 2] }));
  const [cell] = cellSummaries(store, id);
  const shares = CONFIG.lab.strategies.map((name) => cell.metrics[`share:${name}`].value);
  assert.deepEqual(shares, [1 / 8, 2 / 8, 3 / 8, 2 / 8]);
  near(shares.reduce((a, b) => a + b, 0), 1);
  store.close();
});

test("runs that are not finished do not count towards a cell's measures, and the cell is marked incomplete", () => {
  const { store, id } = build((cell, seed) => ({ counts: counts(seed === 3 ? 7 : 2) }), { upTo: (run) => (run.cell === 0 && run.seed === 3 ? 2 : run.cell === 1 ? 0 : GENERATIONS) });
  const cells = cellSummaries(store, id);
  assert.equal(cells[0].complete, false);
  assert.deepEqual([cells[0].seeds, cells[0].progress.runs, cells[0].progress.complete], [2, 3, 2]);
  near(cells[0].metrics["share:TFT"].value, 2 / 8, 1e-12, "the third seed, with another count, is left out");
  assert.deepEqual([cells[0].progress.generations, cells[0].progress.planned], [2 * 4 + 2, 12]);
  assert.equal(cells[1].complete, false);
  assert.equal(cells[1].seeds, 0);
  assert.deepEqual([cells[1].metrics["share:TFT"].value, cells[1].metrics["share:TFT"].lo], [null, null], "nothing to say yet");
  assert.equal(cells[1].w.value, null);
  assert.equal(cells[2].complete, true);
  store.close();
});

test("with a single seed there is a value and no interval", () => {
  const { store, id } = build(() => ({ counts: counts(2) }), { seeds: 1 });
  const m = cellSummaries(store, id)[0].metrics["share:TFT"];
  assert.deepEqual(m, { value: 0.25, lo: null, hi: null, n: 1 });
  store.close();
});

test("rates are measured against the player-minutes that were lived", () => {
  const { store, id } = build(() => ({
    counts: [2, 2, 2, 2],
    strategy: {
      0: { given: 30, aliveSeconds: 120 },
      2: { given: 90, aliveSeconds: 480, betrayals: 0 },
      3: { given: 60, aliveSeconds: 600, betrayals: 15, kills: 15, fitness: 300 },
      1: { fitness: 200, aliveSeconds: 600 },
    },
  }));
  const m = cellSummaries(store, id)[0].metrics;
  const minutes = (120 + 480 + 600 + 600) / 60;
  near(m.gift_rate.value, (30 + 90 + 60) / minutes);
  near(m.betrayal_rate.value, 15 / minutes);
  // fitness is the mean over the population: (2 * 100 + 2 * 200 + 2 * 100 + 2 * 300) / 8
  near(m.mean_fitness.value, (2 * 100 + 2 * 200 + 2 * 100 + 2 * 300) / 8);
  store.close();
});

test("the share of income that came from gifts counts every source", () => {
  const { store, id } = build(() => ({
    counts: [2, 2, 2, 2],
    strategy: { 0: { food: 100, gift: 300 }, 1: { food: 500, gift: 100, own: 50 }, 3: { kill: 150, gift: 50 } },
  }));
  const m = cellSummaries(store, id)[0].metrics.gift_income_share;
  near(m.value, (300 + 100 + 50) / (100 + 300 + 500 + 100 + 50 + 150 + 50));
  store.close();
});

test("w is pooled over everything stored, from the partnerships without a betrayer, and the threshold uses the mass that was measured", () => {
  const w = { 0: { continuations: 30, terminations: 10, massSum: 6000, massN: 20 }, 1: { continuations: 10, terminations: 10, massSum: 3000, massN: 10 } };
  const { store, id } = build((cell, seed, g) => ({ counts: counts(2), w: g < 2 ? (w[cell % 2] ?? {}) : {} }));
  const cells = cellSummaries(store, id);
  // each run has two generations with the same w numbers; three runs in a cell
  for (const cell of [0, 1, 2, 3]) {
    const c = cells[cell];
    const base = w[cell % 2];
    const continuations = base.continuations * 2 * 3;
    const terminations = base.terminations * 2 * 3;
    near(c.w.value, continuation({ continuations, terminations }));
    assert.deepEqual([c.w.continuations, c.w.terminations], [continuations, terminations]);
    near(c.meanMass, base.massSum / base.massN);
    near(c.threshold, threshold({ benefit: CONFIG.giftBenefit, cost: CONFIG.giftCost, killerGain: c.killerGain, meanMass: base.massSum / base.massN }));
    near(c.margin, c.w.value - c.threshold);
  }
  // cell 0 is killerGain 0 with a 15 second partnership: the threshold is 0.5 whatever the mass is
  near(cells[0].threshold, 0.5);
  assert.ok(cells[0].margin > 0.2, "w = 0.75 against 0.5");
  assert.ok(cells[3].margin < 0, "w = 0.5 against a threshold near 1");
  assert.ok(cells[0].w.lo <= cells[0].w.value && cells[0].w.value <= cells[0].w.hi);
  store.close();
});

test("the interval of w is a bootstrap over seeds of the pooled estimate", () => {
  const perSeed = { 1: [3, 1], 2: [1, 1], 3: [6, 2] };
  const { store, id } = build((cell, seed) => ({ counts: counts(2), w: { continuations: perSeed[seed][0], terminations: perSeed[seed][1], massSum: 100, massN: 1 } }), { seeds: 3 });
  const c = cellSummaries(store, id)[0];
  const options = sweepContext(store.sweepById(id)).stats;
  const items = [1, 2, 3].map((s) => ({ continuations: perSeed[s][0] * GENERATIONS, terminations: perSeed[s][1] * GENERATIONS }));
  const sum = (list) => ({ continuations: list.reduce((a, x) => a + x.continuations, 0), terminations: list.reduce((a, x) => a + x.terminations, 0) });
  const expected = bootstrap(items, (list) => continuation(sum(list)), options);
  assert.equal(c.w.value, expected.value);
  assert.equal(c.w.lo, expected.lo);
  assert.equal(c.w.hi, expected.hi);
  store.close();
});

test("how partnerships ended, how long they lasted, and what rate of separations was measured", () => {
  const { store, id } = build((cell, seed, g) => ({
    counts: counts(2),
    ended: { separation: 6, betrayal: 2, third_party: 1, inactivity: 1, generation_end: 2 },
    partnershipTicks: 12 * 400,
    exchanges: 24,
    separations: 10,
    strategy: { 0: { aliveSeconds: 1200 }, 1: { aliveSeconds: 0 }, 2: { aliveSeconds: 600 }, 3: { aliveSeconds: 600 } },
  }));
  const p = cellSummaries(store, id)[0].partnerships;
  const generations = 3 * GENERATIONS; // runs x generations in a cell
  assert.deepEqual(p.ended, { separation: 6 * generations, betrayal: 2 * generations, third_party: generations, inactivity: generations, generation_end: 2 * generations });
  assert.equal(p.total, 12 * generations);
  near(p.meanSeconds, 400 / CONFIG.tickRate, 1e-9);
  near(p.meanExchanges, 2);
  const lived = 2400 * generations;
  near(p.separationsPerPlayerMinute, (10 * generations * 60) / lived);
  near(p.measuredMeanBetweenSeparations, lived / (10 * generations));
  store.close();
});

test("the list of measures names every strategy and gives the units", () => {
  const { store, id } = build(() => ({ counts: counts(2) }), { seeds: 1 });
  const ctx = sweepContext(store.sweepById(id));
  const metrics = metricsOf(ctx);
  assert.deepEqual(metrics.map((m) => m.id), ["share:ALLC", "share:ALLD", "share:TFT", "share:BETRAYER", "gift_rate", "betrayal_rate", "mean_fitness", "gift_income_share"]);
  for (const m of metrics) assert.ok(m.label && m.unit, m.id);
  assert.deepEqual(metrics.filter((m) => m.scale).map((m) => [m.id, m.scale]).slice(0, 4).map(([, s]) => s), [[0, 1], [0, 1], [0, 1], [0, 1]], "shares are on a fixed scale of 0 to 1");
  assert.equal(ctx.baseline, 0.25);
  assert.deepEqual(ctx.window, { start: 3, generations: 1 });
  assert.equal(ctx.reciprocator, 2);
  assert.equal(ctx.betrayer, 3);
  store.close();
});

test("a sweep is read with the configuration it was made with, not the one there is now", () => {
  const { store, id } = build(() => ({ counts: counts(2) }), { seeds: 2 });
  const before = cellSummaries(store, id);
  const stored = JSON.parse(store.get("SELECT config FROM sweeps WHERE id = ?", id).config);
  assert.equal(stored.config.giftBenefit, CONFIG.giftBenefit);
  assert.equal(stored.config.lab.stats.bootstrapResamples, CONFIG.lab.stats.bootstrapResamples);
  assert.deepEqual(cellSummaries(store, id), before, "and the same every time");
  store.close();
});

test("the overview says what the sweep is and how far it has got, and whether it is being worked on", () => {
  const { store, id } = build((cell, seed) => ({ counts: counts(2) }), { upTo: (run) => (run.seed === 1 ? GENERATIONS : 1) });
  store.beginSession(id, { workers: 4, now: 1_000_000, staleMs: 10_000 });
  // the session began with 4 runs complete and 8 with one generation each, and nothing has been stored since
  const sweep = store.sweepById(id);
  let o = sweepOverview(store, sweep, 1_005_000);
  assert.deepEqual([o.name, o.preset, o.seeds, o.generations, o.population], ["smoke", "smoke", 3, GENERATIONS, 8]);
  assert.deepEqual([o.progress.runs, o.progress.runsComplete, o.progress.generations, o.progress.generationsPlanned], [12, 4, 4 * 4 + 8 * 1, 48]);
  assert.equal(o.progress.running, true);
  assert.equal(o.progress.rate, null, "nothing has been done since the session began");
  assert.deepEqual(o.gift, { benefit: 24, cost: 12 });
  assert.equal(o.baseline, 0.25);
  assert.equal(o.gitCommit, GIT.commit);

  store.heartbeat(id, 1_010_000);
  for (const run of store.runs(id).filter((r) => r.done === 1).slice(0, 4)) store.saveGeneration(run.id, 1, fakeRecord());
  o = sweepOverview(store, store.sweepById(id), 1_012_000);
  assert.equal(o.progress.rate, 4 / 10, "4 generations in the 10 seconds up to the last heartbeat");
  assert.equal(o.progress.etaSeconds, (48 - 28) / 0.4);
  assert.equal(o.progress.running, true);
  o = sweepOverview(store, store.sweepById(id), 1_100_000);
  assert.equal(o.progress.running, false, "it has not been heard from for a long time");
  store.endSession(id, 1_020_000);
  assert.equal(sweepOverview(store, store.sweepById(id), 1_021_000).progress.running, false);
  store.close();
});

// ---- one cell in detail --------------------------------------------------------------------------------

test("a cell in detail: the share of each strategy in every generation, as the mean over seeds with a band, and the seeds themselves", () => {
  const tft = { 1: [1, 2, 3, 4], 2: [2, 2, 2, 2], 3: [0, 4, 4, 6] };
  const { store, id } = build((cell, seed, g) => ({ counts: [8 - tft[seed][g] - 1, 0, tft[seed][g], 1] }));
  const d = cellDetail(store, id, 2);
  assert.deepEqual([d.cell, d.killerGain, d.meanPartnership], [2, 1, 15]);
  assert.deepEqual(d.seedList, [1, 2, 3]);
  assert.deepEqual(d.strategies, CONFIG.lab.strategies);
  assert.equal(d.generations, GENERATIONS);
  assert.deepEqual(d.window, { start: 3, generations: 1 });
  assert.equal(d.baseline, 0.25);
  const t = d.sharesOver[2];
  assert.equal(t.strategy, "TFT");
  assert.deepEqual(t.runs, [[1 / 8, 2 / 8, 3 / 8, 4 / 8], [2 / 8, 2 / 8, 2 / 8, 2 / 8], [0, 4 / 8, 4 / 8, 6 / 8]]);
  near(t.mean[0], (1 / 8 + 2 / 8 + 0) / 3);
  near(t.mean[3], (4 / 8 + 2 / 8 + 6 / 8) / 3);
  assert.deepEqual(t.n, [3, 3, 3, 3]);
  const options = sweepContext(store.sweepById(id)).stats;
  assert.deepEqual({ mean: t.mean, lo: t.lo, hi: t.hi, n: t.n }, bootstrapSeries(t.runs, options));
  assert.deepEqual([t.lo[1], t.hi[1]].map((v) => v === 2 / 8 || v > 0), [true, true]);
  for (let g = 0; g < GENERATIONS; g++) near(d.sharesOver.reduce((sum, s) => sum + s.mean[g], 0), 1, 1e-12, "the shares add up to one");
  // and it is the cell's summary as well
  assert.deepEqual(d.metrics, cellSummaries(store, id)[2].metrics);
  store.close();
});

test("a cell that is still being played has shorter runs, and the band says how many each point is made from", () => {
  const { store, id } = build(() => ({ counts: counts(2) }), { upTo: (run) => (run.cell === 0 ? [4, 2, 3][run.seed - 1] : GENERATIONS) });
  const d = cellDetail(store, id, 0);
  assert.deepEqual(d.sharesOver[2].n, [3, 3, 2, 1]);
  assert.deepEqual(d.sharesOver[2].runs.map((r) => r.length), [4, 2, 3]);
  assert.deepEqual(d.runStatus.map((r) => [r.seed, r.done, r.status]), [[1, 4, "complete"], [2, 2, "running"], [3, 3, "running"]]);
  store.close();
});

test("gift income as a share of all income, and how long partnerships lasted, generation by generation", () => {
  const { store, id } = build((cell, seed, g) => ({
    counts: counts(2),
    strategy: g === 1 ? { 0: { food: 100, gift: 100 }, 2: { food: 200, gift: 100, own: 50, kill: 50 } } : g === 2 ? { 0: { food: 100 } } : {},
    ended: g === 3 ? { separation: 3, inactivity: 1 } : {},
    partnershipTicks: g === 3 ? 4 * 200 : 0,
  }));
  const d = cellDetail(store, id, 1);
  assert.deepEqual(d.giftIncomeShareOver.runs[0], [null, 200 / 600, 0, null], "no income at all is nothing to say, no gift income is zero");
  assert.deepEqual(d.giftIncomeShareOver.n, [0, 3, 3, 0]);
  assert.deepEqual(d.partnershipSecondsOver.runs[0], [null, null, null, 200 / CONFIG.tickRate]);
  near(d.partnershipSecondsOver.mean[3], 200 / CONFIG.tickRate);
  assert.deepEqual(d.configured, { meanPartnership: 240, pairSeparation: 120 });
  store.close();
});

test("the time between separations is the player-seconds lived for each separation, generation by generation", () => {
  const lived = { 0: { aliveSeconds: 10 }, 1: { aliveSeconds: 20 }, 2: { aliveSeconds: 30 }, 3: { aliveSeconds: 40 } }; // 100 in all
  const { store, id } = build((cell, seed, g) => ({ counts: counts(2), strategy: lived, separations: [2, 4, 0, 5][g] }));
  const d = cellDetail(store, id, 0);
  assert.deepEqual(d.secondsBetweenSeparationsOver.runs[0], [50, 25, null, 20]);
  assert.deepEqual(d.secondsBetweenSeparationsOver.n, [3, 3, 0, 3]);
  assert.deepEqual(d.secondsBetweenSeparationsOver.mean, [50, 25, null, 20]);
  store.close();
});

test("the shares have a neutral level that the map can mark, and the other measures do not", () => {
  const { store, id } = build(() => ({ counts: counts(2) }), { seeds: 1 });
  const metrics = metricsOf(sweepContext(store.sweepById(id)));
  assert.deepEqual(metrics.filter((m) => m.baseline !== undefined).map((m) => [m.id, m.baseline]), CONFIG.lab.strategies.map((name) => [`share:${name}`, 0.25]));
  store.close();
});

test("income by source is per player and per generation, over the window", () => {
  const { store, id } = build((cell, seed, g) => ({
    counts: [2, 2, 2, 2],
    strategy: g === 3 ? { 0: { food: 40, gift: 20 }, 3: { kill: 30, gift: 10 } } : { 0: { food: 9999 } },
  }));
  const d = cellDetail(store, id, 0);
  const [allc, alld, , betrayer] = d.income;
  assert.deepEqual([allc.strategy, allc.players, allc.food, allc.gift, allc.own, allc.kill], ["ALLC", 2 * 3, 40 / 2, 20 / 2, 0, 0], "over the three runs' last generation: 2 players each");
  assert.deepEqual([betrayer.kill, betrayer.gift], [15, 5]);
  assert.equal(alld.food, 0);
  store.close();
});

test("a cell that is not in the sweep has no detail, and a cell with no data has empty series", () => {
  const { store, id } = build(() => ({ counts: counts(2) }), { upTo: () => 0 });
  assert.equal(cellDetail(store, id, 9), null);
  assert.equal(cellDetail(store, 99, 0), null);
  const d = cellDetail(store, id, 0);
  assert.deepEqual(d.sharesOver[2].mean, []);
  assert.deepEqual(d.sharesOver[2].runs, [[], [], []]);
  assert.equal(d.complete, false);
  store.close();
});

test("one cell can be summarised on its own, with the same numbers as when all of them are", () => {
  const { store, id } = build((cell, seed, g) => ({ counts: counts(1 + seed), w: { continuations: cell + 1, terminations: 2, massSum: 500, massN: 2 } }));
  const all = cellSummaries(store, id);
  for (const cell of [0, 1, 2, 3]) assert.deepEqual(cellSummaries(store, id, { cell }), [all[cell]]);
  assert.deepEqual(cellSummaries(store, id, { cell: 17 }), []);
  assert.equal(cellSummaries(store, 99), null);
  store.close();
});
