// The evolution loop around the engine: generations, fitness, selection. Worlds here are small and
// short so that the whole file runs in seconds; what is tested is the loop, not the experiment.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { composition, engineConfigFor, evolve, generationStreams, initialLabels, runGeneration, strategyList } from "../src/index.js";

const ENGINE = { ...CONFIG, world: { ...CONFIG.world, width: 800, height: 800, patches: 8 } };
const SMALL = { ...EXPERIMENT, population: 24, generationSeconds: 40 };
const withStrategies = (strategies) => ({ ...SMALL, strategies });
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ${expected} ± ${tolerance}, got ${actual}`);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};

// Every generation's labels and fitness, as a run reports them.
function trace(options) {
  const generations = [];
  const final = evolve({
    engineConfig: engineConfigFor({}, ENGINE),
    experiment: SMALL,
    ...options,
    onGeneration: ({ generation, labels, fitness, next }) => generations.push({ generation, labels: [...labels], fitness: Array.from(fitness), next: [...next] }),
  });
  return { generations, final };
}

test("the same seed gives the same run, to the last digit, and another seed does not", () => {
  const a = trace({ seed: 11, generations: 3 });
  const b = trace({ seed: 11, generations: 3 });
  assert.deepEqual(b, a);
  const c = trace({ seed: 12, generations: 3 });
  assert.notDeepEqual(c.generations[0].fitness, a.generations[0].fitness);
});

test("a run does not read the clock or Math.random", () => {
  const real = { now: Date.now, perf: performance.now, random: Math.random };
  const refuse = (what) => () => {
    throw new Error(`${what} was read during a run`);
  };
  Date.now = refuse("Date.now");
  performance.now = refuse("performance.now");
  Math.random = refuse("Math.random");
  let result;
  try {
    result = trace({ seed: 5, generations: 2 });
  } finally {
    Date.now = real.now;
    performance.now = real.perf;
    Math.random = real.random;
  }
  assert.deepEqual(result, trace({ seed: 5, generations: 2 }));
});

test("the population keeps its size, and every individual is one of the strategies", () => {
  const { generations, final } = trace({ seed: 3, generations: 6, experiment: { ...SMALL, mutationRate: 0.2 } });
  const k = strategyList().length;
  for (const g of generations) {
    assert.equal(g.labels.length, SMALL.population);
    assert.equal(g.fitness.length, SMALL.population);
    assert.equal(g.next.length, SMALL.population);
    assert.ok(g.labels.every((l) => Number.isInteger(l) && l >= 0 && l < k));
    assert.equal(composition(g.labels, k).reduce((a, b) => a + b, 0), SMALL.population);
  }
  assert.equal(final.length, SMALL.population);
});

test("a run starts from equal shares, and a population that doesn't divide evenly is as close as it can be", () => {
  const k = strategyList().length;
  assert.equal(k, 5);
  assert.deepEqual(composition(trace({ seed: 1, generations: 1 }).generations[0].labels, k), [5, 5, 5, 5, 4], "24 players: the first four get one more");
  assert.deepEqual(composition(trace({ seed: 1, generations: 1, experiment: { ...SMALL, population: 10 } }).generations[0].labels, k), [2, 2, 2, 2, 2]);
  assert.deepEqual(composition(trace({ seed: 1, generations: 1, experiment: { ...SMALL, population: 12 } }).generations[0].labels, k), [3, 3, 2, 2, 2]);
  assert.equal(EXPERIMENT.population, 100);
  assert.deepEqual(composition(initialLabels(EXPERIMENT.population, k), k), [20, 20, 20, 20, 20], "a fifth each, so the neutral baseline is 0.20");
});

test("a generation starts everyone at the spawn mass, at random places, and nobody is added afterwards", () => {
  const strategies = strategyList(SMALL);
  const labels = initialLabels(SMALL.population, strategies.length);
  const starts = [];
  for (let generation = 0; generation < 2; generation++) {
    const spawns = [];
    let before;
    runGeneration({
      labels,
      seed: 4,
      generation,
      engineConfig: ENGINE,
      experiment: SMALL,
      strategies,
      observer: {
        start(world, { players }) {
          before = players.map((p) => ({ mass: world.mass(p), x: p.cells[0].x, y: p.cells[0].y, cells: p.cells.length }));
        },
        afterStep(world) {
          for (const record of world.drainLifecycle()) if (record.type === "spawned") spawns.push(record.tick);
        },
      },
    });
    starts.push(before);
    assert.ok(before.every((s) => s.mass === ENGINE.spawn.mass && s.cells === 1), "everyone starts at the spawn mass, in one cell");
    const margin = ENGINE.spawn.margin;
    assert.ok(before.every((s) => s.x >= margin && s.x <= ENGINE.world.width - margin && s.y >= margin && s.y <= ENGINE.world.height - margin));
    assert.equal(new Set(before.map((s) => s.x)).size, SMALL.population, "every player has its own x");
    assert.equal(new Set(before.map((s) => s.y)).size, SMALL.population, "and its own y");
    const spread = (values, width) => sd(values) / (((width - 2 * margin) / Math.sqrt(12)));
    near(spread(before.map((s) => s.x), ENGINE.world.width), 1, 0.35, "x is spread like a uniform draw over the spawn area");
    near(spread(before.map((s) => s.y), ENGINE.world.height), 1, 0.35, "and so is y");
    assert.equal(spawns.length, SMALL.population, "everyone is spawned once");
    assert.ok(spawns.every((tick) => tick === 0), "and all of them before the first tick: nobody respawns");
  }
  assert.notDeepEqual(starts[0], starts[1], "the places differ from one generation to the next");
});

test("players enter the world in a shuffled order, so no strategy owns the lowest ids", () => {
  const experiment = { ...SMALL, generationSeconds: 1 };
  const strategies = strategyList(experiment);
  const labels = initialLabels(experiment.population, strategies.length);
  const slotsOfLabel = strategies.map(() => []);
  const seeds = 40;
  for (let seed = 1; seed <= seeds; seed++) {
    const { order } = runGeneration({ labels, seed, generation: 0, engineConfig: ENGINE, experiment, strategies });
    assert.deepEqual([...order].sort((a, b) => a - b), labels.map((_, i) => i), "every individual plays exactly once");
    order.forEach((individual, slot) => slotsOfLabel[labels[individual]].push(slot));
  }
  const slots = slotsOfLabel.flat();
  for (const [k, mine] of slotsOfLabel.entries()) {
    const z = (mean(mine) - mean(slots)) / (sd(slots) / Math.sqrt(mine.length));
    assert.ok(Math.abs(z) < 4, `strategy ${k} sits at slot ${mean(mine).toFixed(2)} on average of ${mean(slots).toFixed(2)} (z = ${z.toFixed(2)})`);
  }
});

test("a generation is a function of its labels, its seed and its number alone: nothing is remembered from the one before", () => {
  const strategies = strategyList(SMALL);
  const labels = initialLabels(SMALL.population, strategies.length);
  const play = (generation) => Array.from(runGeneration({ labels, seed: 9, generation, engineConfig: ENGINE, experiment: SMALL, strategies }).fitness);
  const fresh = play(1);
  play(0);
  play(2);
  assert.deepEqual(play(1), fresh);
  assert.notDeepEqual(play(0), fresh);
});

test("fitness is the mass averaged over the whole generation, counting zero from the tick a player dies", () => {
  // A crowded little arena with killers, so that some players die.
  const engineConfig = engineConfigFor({}, { ...ENGINE, world: { ...ENGINE.world, width: 500, height: 500, patches: 5 } });
  const experiment = { ...SMALL, population: 28, generationSeconds: 60 };
  const strategies = strategyList(experiment);
  const labels = initialLabels(experiment.population, strategies.length).map((l) => (l === 1 ? 3 : l)); // no ALLD: more kills

  let masses; // by slot
  let diedAt;
  let slotOf;
  let alive;
  const result = runGeneration({
    labels,
    seed: 21,
    generation: 0,
    engineConfig,
    experiment,
    strategies,
    observer: {
      start(world, context) {
        slotOf = context.slotOf;
        masses = new Float64Array(context.players.length);
        diedAt = new Array(context.players.length).fill(null);
        alive = context.players.length;
      },
      afterStep(world, tick) {
        for (const [id, slot] of slotOf) {
          const p = world.players.get(id);
          if (p) masses[slot] += world.mass(p);
          else if (diedAt[slot] === null) diedAt[slot] = tick;
        }
      },
    },
  });

  const { order, ticks } = result;
  assert.equal(ticks, experiment.generationSeconds * engineConfig.tickRate);
  const died = diedAt.filter((d) => d !== null).length;
  assert.ok(died >= 3 && died < alive, `${died} of ${alive} players died: the test needs some of each`);
  diedAt.forEach((tick, slot) => {
    assert.ok(Math.abs(result.fitness[order[slot]] - masses[slot] / ticks) < 1e-9, `individual ${order[slot]}${tick === null ? "" : `, who died at tick ${tick}`}`);
  });
});

test("fitness is reported by individual, in the order of the labels, whoever played in which slot", () => {
  const strategies = strategyList(SMALL);
  // Half ALLD and half ALLC, interleaved: ALLD (which forages all the time) has to come out ahead of ALLC in its own entries.
  const labels = Array.from({ length: SMALL.population }, (_, i) => (i % 2 === 0 ? 1 : 0));
  const engineConfig = engineConfigFor({}, { ...ENGINE, world: { ...ENGINE.world, width: 600, height: 600, patches: 6 } });
  const gaps = [];
  for (let seed = 1; seed <= 6; seed++) {
    const { fitness } = runGeneration({ labels, seed, generation: 0, engineConfig, experiment: { ...SMALL, generationSeconds: 60 }, strategies });
    const byLabel = (l) => mean(labels.map((x, i) => (x === l ? fitness[i] : null)).filter((v) => v !== null));
    gaps.push(byLabel(1) - byLabel(0));
  }
  assert.ok(mean(gaps) > 0, `ALLD should out-earn ALLC on average (gaps ${gaps.map((g) => g.toFixed(0)).join(", ")}); a gap that goes the other way means fitness was filed under the wrong individuals`);
});

test("a run resumed from a checkpoint is the run that was never interrupted", () => {
  const whole = trace({ seed: 7, generations: 5 });
  const first = trace({ seed: 7, generations: 2 });
  const rest = trace({ seed: 7, generations: 5, labels: first.final, startGeneration: 2 });
  assert.deepEqual(rest.generations, whole.generations.slice(2));
  assert.deepEqual(rest.final, whole.final);
  assert.deepEqual(first.generations, whole.generations.slice(0, 2));
  assert.deepEqual(first.final, whole.generations[2].labels);
});

test("a generation's three random streams are independent of one another and of the other generations'", () => {
  const draw = (seed, generation) => {
    const s = generationStreams(seed, generation);
    return [s.world, s.placement(), s.reproduction()];
  };
  assert.deepEqual(draw(3, 4), draw(3, 4));
  const all = new Set();
  for (let seed = 1; seed <= 5; seed++) for (let g = 0; g < 5; g++) for (const x of draw(seed, g)) all.add(x);
  assert.equal(all.size, 75, "no two seeds or generations share a stream");
});

test("the two controls reach the engine, and the game's own rules are left as they are", () => {
  const cfg = engineConfigFor({ killerGain: 0.25, meanPartnershipSeconds: 30 });
  assert.equal(cfg.killerGain, 0.25);
  assert.equal(cfg.meanPartnershipSeconds, 30);
  assert.equal(cfg.eject, CONFIG.eject);
  assert.equal(CONFIG.killerGain, 1, "CONFIG itself is untouched");
  let world;
  runGeneration({
    labels: initialLabels(4, 4),
    seed: 1,
    generation: 0,
    engineConfig: engineConfigFor({ killerGain: 0.25, meanPartnershipSeconds: 30 }, ENGINE),
    experiment: { ...SMALL, population: 4, generationSeconds: 1 },
    strategies: strategyList(SMALL),
    observer: { start: (w) => (world = w) },
  });
  assert.equal(world.killerGain, 0.25);
  assert.equal(world.separation, true);
});
