import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { mulberry32 } from "@arena/engine";
import { POLICIES, evolve, generationSeeds, initialCounts, nextCounts, runGeneration } from "../src/index.js";

const names = CONFIG.lab.strategies;
const small = (over = {}, lab = {}) => ({ ...CONFIG, ...over, lab: { ...CONFIG.lab, population: 16, generationSeconds: 20, ...lab } });
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => sum(xs) / xs.length;
const sd = (xs) => Math.sqrt(sum(xs.map((x) => (x - mean(xs)) ** 2)) / (xs.length - 1));

// ---- the counts ------------------------------------------------------------------------------------

test("a population is split as evenly as it goes, and the leftovers go to the first strategies", () => {
  assert.deepEqual(initialCounts(100, names), [25, 25, 25, 25]);
  assert.deepEqual(initialCounts(10, names), [3, 3, 2, 2]);
  assert.deepEqual(initialCounts(3, names), [1, 1, 1, 0]);
  for (const n of [1, 4, 7, 99, 100, 101]) assert.equal(sum(initialCounts(n, names)), n);
});

// ---- selection -------------------------------------------------------------------------------------

const labelsFor = (n, k = 4) => Array.from({ length: n }, (_, i) => i % k);
const select = (labels, fitness, mutationRate, seed) => nextCounts({ strategies: names, labels, fitness, mutationRate, rng: mulberry32(seed) });

test("selection keeps the population the size it was, whatever the fitness", () => {
  const rand = mulberry32(1);
  for (let trial = 0; trial < 200; trial++) {
    const n = 1 + Math.floor(rand() * 150);
    const labels = Array.from({ length: n }, () => Math.floor(rand() * 4));
    const fitness = labels.map(() => (rand() < 0.3 ? 0 : rand() * 500));
    assert.equal(sum(select(labels, fitness, rand() < 0.5 ? 0.01 : 0.5, trial)), n);
  }
  assert.equal(sum(select(labelsFor(100), new Array(100).fill(0), 0.01, 3)), 100, "also when nobody has any fitness");
});

test("children are drawn in proportion to their parents' fitness", () => {
  const labels = labelsFor(100); // 25 of each, and a parent's fitness is 1, 2, 3 or 4 by its strategy
  const fitness = labels.map((l) => l + 1);
  const runs = 400;
  const totals = [0, 0, 0, 0];
  for (let r = 0; r < runs; r++) select(labels, fitness, 0, r).forEach((c, k) => (totals[k] += c));
  const share = totals.map((t) => t / (runs * 100));
  [0.1, 0.2, 0.3, 0.4].forEach((p, k) => assert.ok(Math.abs(share[k] - p) < 0.01, `strategy ${k}: ${share[k].toFixed(4)}, expected ${p}`));
});

test("with no fitness anywhere every parent is as likely as any other", () => {
  const labels = [0, 0, 0, 0, 1, 1, 2, 3, 3, 3]; // 4, 2, 1, 3
  const totals = [0, 0, 0, 0];
  const runs = 2000;
  for (let r = 0; r < runs; r++) select(labels, new Array(10).fill(0), 0, r).forEach((c, k) => (totals[k] += c));
  [0.4, 0.2, 0.1, 0.3].forEach((p, k) => assert.ok(Math.abs(totals[k] / (runs * 10) - p) < 0.01, `strategy ${k}: ${totals[k] / (runs * 10)}`));
});

test("a parent with no fitness is never chosen while anybody has some", () => {
  const labels = [...new Array(50).fill(0), ...new Array(50).fill(1)];
  const fitness = [...new Array(50).fill(0), ...new Array(50).fill(1e-9)];
  for (let r = 0; r < 50; r++) assert.deepEqual(select(labels, fitness, 0, r), [0, 100, 0, 0]);
});

test("without mutation nobody new appears, and with mutation at rate 1 every child differs from its parent", () => {
  const labels = new Array(100).fill(2);
  for (let r = 0; r < 20; r++) assert.deepEqual(select(labels, new Array(100).fill(1), 0, r), [0, 0, 100, 0]);
  const totals = [0, 0, 0, 0];
  const runs = 300;
  for (let r = 0; r < runs; r++) select(labels, new Array(100).fill(1), 1, r).forEach((c, k) => (totals[k] += c));
  assert.equal(totals[2], 0, "no child kept its parent's strategy");
  for (const k of [0, 1, 3]) assert.ok(Math.abs(totals[k] / (runs * 100) - 1 / 3) < 0.01, `a random OTHER strategy, uniformly: ${totals[k] / (runs * 100)}`);
});

test("mutation happens at the rate it is given", () => {
  const labels = new Array(100).fill(0);
  let mutants = 0;
  const runs = 600;
  for (let r = 0; r < runs; r++) mutants += 100 - select(labels, new Array(100).fill(1), CONFIG.lab.mutationRate, r)[0];
  const rate = mutants / (runs * 100);
  assert.ok(Math.abs(rate - CONFIG.lab.mutationRate) < 0.0015, `measured ${rate}, set ${CONFIG.lab.mutationRate}`);
});

test("selection is a function of its random stream: the same one gives the same children", () => {
  const labels = labelsFor(60);
  const fitness = labels.map((l) => 1 + l * 3.7);
  assert.deepEqual(select(labels, fitness, 0.05, 9), select(labels, fitness, 0.05, 9));
  const others = [10, 11, 12, 13, 14].map((seed) => JSON.stringify(select(labels, fitness, 0.05, seed)));
  assert.ok(others.some((o) => o !== JSON.stringify(select(labels, fitness, 0.05, 9))), "and other streams give other children");
});

// ---- a generation ----------------------------------------------------------------------------------

test("everybody starts alike: the same mass, somewhere in the arena, with the strategies dealt out in a random order", () => {
  const config = small({}, { population: 40 });
  const starts = [];
  const orders = new Set();
  for (let g = 0; g < 6; g++) {
    runGeneration({
      config,
      seed: 5,
      generation: g,
      counts: initialCounts(40, names),
      observer: {
        start: (world, labels) => {
          const cells = [...world.players.values()].map((p) => ({ mass: p.cells[0].mass, x: p.cells[0].x, y: p.cells[0].y }));
          starts.push(cells);
          orders.add(labels.join(""));
          assert.deepEqual([0, 1, 2, 3].map((k) => labels.filter((l) => l === k).length), [10, 10, 10, 10]);
          assert.notEqual(labels.join(""), labels.slice().sort().join(""), "not dealt out in blocks");
        },
        event() {},
        lifecycle() {},
        tick() {},
        finish() {},
      },
    });
  }
  assert.equal(orders.size, 6, "a different deal each generation");
  const { margin } = CONFIG.spawn;
  for (const cells of starts) {
    for (const c of cells) {
      assert.equal(c.mass, CONFIG.lab.startMass);
      assert.ok(c.x >= margin && c.x <= CONFIG.world.width - margin && c.y >= margin && c.y <= CONFIG.world.height - margin);
    }
    assert.ok(new Set(cells.map((c) => c.x)).size === cells.length, "places are random, not repeated");
  }
});

test("a generation is a function of the seed: the same one repeats exactly, another one does not", () => {
  const config = small({ killerGain: 1, meanPartnershipSeconds: 20 });
  const counts = initialCounts(16, names);
  const play = (seed, generation = 0) => {
    const r = runGeneration({ config, seed, generation, counts });
    return JSON.stringify([r.fitness, r.deaths, r.labels, r.world.snapshot({ full: true })]);
  };
  assert.equal(play(7), play(7));
  assert.notEqual(play(7), play(8));
  assert.notEqual(play(7, 0), play(7, 1), "and each generation of a run has its own streams");
});

test("the seed alone decides: no clock and no Math.random is used", () => {
  const config = small();
  const counts = initialCounts(16, names);
  const reference = runGeneration({ config, seed: 3, generation: 0, counts }).fitness;
  const { random, now } = { random: Math.random, now: Date.now };
  const hrtime = performance.now.bind(performance);
  Math.random = () => assert.fail("Math.random was used");
  Date.now = () => assert.fail("Date.now was used");
  performance.now = () => assert.fail("performance.now was used");
  let again;
  try {
    again = runGeneration({ config, seed: 3, generation: 0, counts }).fitness;
  } finally {
    Math.random = random;
    Date.now = now;
    performance.now = hrtime;
  }
  assert.deepEqual(again, reference);
});

test("fitness is a player's mass averaged over every tick of the generation, and zero from the moment it dies", () => {
  const config = small({ killerGain: 1 }, { population: 60, generationSeconds: 90 });
  const total = new Map();
  let lastSize = Infinity;
  let ticks = 0;
  const observer = {
    start() {},
    event() {},
    lifecycle() {},
    tick: (world) => {
      ticks++;
      assert.ok(world.players.size <= lastSize, "nobody respawns");
      lastSize = world.players.size;
      for (const p of world.players.values()) total.set(p.meta, (total.get(p.meta) ?? 0) + world.mass(p));
    },
    finish() {},
  };
  const r = runGeneration({ config, seed: 2, generation: 0, counts: initialCounts(60, names), observer });
  assert.equal(ticks, config.lab.generationSeconds * config.tickRate);
  assert.ok(r.deaths.length > 3, `some players died (${r.deaths.length}), so that the zeros count`);
  for (let slot = 0; slot < 60; slot++) {
    const expected = (total.get(slot) ?? 0) / ticks;
    assert.ok(Math.abs(r.fitness[slot] - expected) < 1e-9 * Math.max(1, expected), `slot ${slot}: ${r.fitness[slot]} vs ${expected}`);
  }
  for (const d of r.deaths) {
    const died = r.players[d.slot];
    assert.ok(r.fitness[d.slot] <= (died.peakMass * d.tick) / ticks + 1e-9, "a player that died early has less than it would have had alive");
  }
});

test("the books of a generation: income by source, kills, and who died of what", () => {
  const config = small({ killerGain: 0.5 }, { population: 60, generationSeconds: 90 });
  const r = runGeneration({ config, seed: 2, generation: 0, counts: initialCounts(60, names) });
  assert.ok(r.players.some((p) => p.income.food > 0) && r.players.some((p) => p.income.gift > 0) && r.players.some((p) => p.income.kill > 0));
  assert.equal(sum(r.players.map((p) => p.kills)), r.deaths.filter((d) => d.cause === "eaten").length);
  for (const d of r.deaths) assert.equal(d.cause, "eaten");
  assert.ok(r.players.every((p) => p.income.own >= 0));
});

// ---- who eats whom, in a whole generation ------------------------------------------------------------

test("only betrayers ever eat anyone, and never a player that has not traded with them: ALLD is never eaten", () => {
  const config = { ...CONFIG, killerGain: 1, meanPartnershipSeconds: 60, lab: { ...CONFIG.lab, generationSeconds: 120 } };
  const r = runGeneration({ config, seed: 4, generation: 0, counts: initialCounts(100, names) });
  const by = (slot) => names[r.labels[slot]];
  assert.ok(r.deaths.length >= 10, `there were kills to look at (${r.deaths.length})`);
  for (const d of r.deaths) {
    assert.equal(by(d.killerSlot), "BETRAYER", "only betrayers eat");
    assert.notEqual(by(d.slot), "ALLD", "a player that never gives is nobody's partner");
  }
  assert.ok(r.deaths.some((d) => by(d.slot) === "TFT") && r.deaths.some((d) => by(d.slot) === "ALLC"), "and the trusting ones are the victims");
});

// ---- a run -----------------------------------------------------------------------------------------

test("the population is the same size in every generation, whatever it is", () => {
  for (const population of [8, 10, 13]) {
    const config = small({ killerGain: 1, meanPartnershipSeconds: 30 }, { population, generationSeconds: 15 });
    const records = evolve({ config, seed: 11, generations: 4 });
    assert.equal(records.length, 4);
    for (const r of records) {
      assert.equal(sum(r.counts), population);
      assert.equal(sum(r.next), population);
      assert.equal(r.result.labels.length, population);
    }
    for (let g = 1; g < 4; g++) assert.deepEqual(records[g].counts, records[g - 1].next, "what one generation hands on is what the next starts with");
    assert.deepEqual(records[0].counts, initialCounts(population, names));
  }
});

test("a run repeats exactly from its seed, and can be continued from any generation", () => {
  const config = small({ killerGain: 0.5, meanPartnershipSeconds: 30 }, { generationSeconds: 15 });
  const pack = (rs) => JSON.stringify(rs.map((r) => [r.generation, r.counts, r.next, r.result.fitness, r.result.deaths]));
  const whole = evolve({ config, seed: 21, generations: 4 });
  assert.equal(pack(whole), pack(evolve({ config, seed: 21, generations: 4 })));
  assert.notEqual(pack(whole), pack(evolve({ config, seed: 22, generations: 4 })));
  const first = evolve({ config, seed: 21, generations: 2 });
  const rest = evolve({ config, seed: 21, generations: 4, from: 2, counts: first.at(-1).next });
  assert.equal(pack(rest), pack(whole.slice(2)), "resumed from the counts that generation 1 recorded");
});

test("the strategies are told apart only by what they do: with four that do the same, no one is favoured", () => {
  // Every label plays as a betrayer, the strategy with the most going on, so the kills, the gifts and the
  // separations all happen; a label is a name and nothing else. Over many runs the labels should do equally well.
  const same = Object.fromEntries(names.map((n) => [n, POLICIES.BETRAYER]));
  const config = small({ killerGain: 1, meanPartnershipSeconds: 20 }, { population: 24, generationSeconds: 30 });
  const seeds = 40;
  const ratios = names.map(() => []);
  const shares = names.map(() => []);
  for (let seed = 1; seed <= seeds; seed++) {
    const [g0] = evolve({ config, seed, generations: 1, policies: same });
    const overall = mean(g0.result.fitness);
    names.forEach((_, k) => {
      const mine = g0.result.fitness.filter((_, slot) => g0.result.labels[slot] === k);
      ratios[k].push(mean(mine) / overall);
      shares[k].push(g0.next[k] / 24);
    });
  }
  names.forEach((name, k) => {
    const se = (xs) => sd(xs) / Math.sqrt(xs.length);
    assert.ok(Math.abs(mean(ratios[k]) - 1) < 4 * se(ratios[k]), `${name}'s fitness is ${mean(ratios[k]).toFixed(3)} of the average (se ${se(ratios[k]).toFixed(3)})`);
    assert.ok(Math.abs(mean(shares[k]) - 0.25) < 4 * se(shares[k]), `${name}'s share after selection is ${mean(shares[k]).toFixed(3)} (se ${se(shares[k]).toFixed(3)})`);
  });
});

test("renaming the strategies changes nothing when they do the same: labels are not part of the game", () => {
  const same = (list) => Object.fromEntries(list.map((n) => [n, POLICIES.TFT]));
  const a = small({}, { strategies: names });
  const b = small({}, { strategies: ["w", "x", "y", "z"] });
  const ra = runGeneration({ config: a, seed: 6, generation: 0, counts: [4, 4, 4, 4], policies: same(names) });
  const rb = runGeneration({ config: b, seed: 6, generation: 0, counts: [4, 4, 4, 4], policies: same(["w", "x", "y", "z"]) });
  assert.deepEqual(ra.fitness, rb.fitness);
  assert.deepEqual(ra.deaths, rb.deaths);
});

test("the streams of a generation are distinct from each other and from the next generation's", () => {
  const seen = new Set();
  for (let g = 0; g < 50; g++) for (const v of Object.values(generationSeeds(9, g))) seen.add(v);
  assert.equal(seen.size, 150);
  assert.notDeepEqual(generationSeeds(1, 0), generationSeeds(2, 0));
});

test("a run with a single strategy, or a policy missing, fails clearly rather than playing on", () => {
  const config = small({}, { generationSeconds: 5 });
  assert.throws(() => runGeneration({ config, seed: 1, generation: 0, counts: [4, 4, 4, 4], policies: { ALLC: POLICIES.ALLC } }), /no policy for the strategy ALLD/);
  const one = { ...config, lab: { ...config.lab, strategies: ["TFT"] } };
  const records = evolve({ config: one, seed: 1, generations: 2 });
  assert.deepEqual(records[1].counts, [16], "a lone strategy cannot mutate into another");
});
