import test from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "@arena/engine";
import { composition, initialLabels, nextGeneration } from "../src/population.js";

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ${expected} ± ${tolerance}, got ${actual}`);

const options = (over = {}) => ({ mutationRate: 0, strategyCount: 4, ...over });

test("a population starts with equal shares of each strategy", () => {
  assert.deepEqual(composition(initialLabels(100, 4), 4), [25, 25, 25, 25]);
  assert.deepEqual(composition(initialLabels(10, 4), 4), [3, 3, 2, 2], "the remainder goes to the first strategies");
  assert.equal(initialLabels(100, 4).length, 100);
});

test("the next generation always has the population's size and only real strategies", () => {
  const rng = mulberry32(5);
  let labels = initialLabels(100, 4);
  for (let g = 0; g < 50; g++) {
    const fitness = labels.map(() => rng() * 300);
    labels = nextGeneration(labels, fitness, rng, options({ mutationRate: 0.05 }));
    assert.equal(labels.length, 100);
    assert.ok(labels.every((l) => Number.isInteger(l) && l >= 0 && l < 4));
  }
  const dead = nextGeneration(initialLabels(100, 4), new Float64Array(100), rng, options());
  assert.equal(dead.length, 100, "even when no one earned anything");
});

test("parents are drawn in proportion to fitness", () => {
  const labels = initialLabels(100, 4);
  const fitness = labels.map((l) => l + 1); // 1, 2, 3, 4: shares 0.1, 0.2, 0.3, 0.4 of the total
  const rng = mulberry32(11);
  const draws = 2000;
  const shares = [[], [], [], []];
  for (let i = 0; i < draws; i++) {
    const counts = composition(nextGeneration(labels, fitness, rng, options()), 4);
    counts.forEach((c, k) => shares[k].push(c / 100));
  }
  [0.1, 0.2, 0.3, 0.4].forEach((p, k) => {
    const se = Math.sqrt((p * (1 - p)) / 100 / draws);
    near(mean(shares[k]), p, 5 * se, `share of strategy ${k}`);
  });
});

test("an individual with no fitness is never a parent while anyone else has some", () => {
  const labels = initialLabels(100, 4);
  const fitness = labels.map((l) => (l === 3 ? 0 : 50 + l));
  const rng = mulberry32(2);
  for (let i = 0; i < 200; i++) {
    assert.equal(composition(nextGeneration(labels, fitness, rng, options()), 4)[3], 0);
  }
});

test("when nobody earned anything the next generation is sampled uniformly", () => {
  const labels = [...new Array(70).fill(0), ...new Array(10).fill(1), ...new Array(10).fill(2), ...new Array(10).fill(3)];
  const rng = mulberry32(8);
  const draws = 2000;
  const first = [];
  for (let i = 0; i < draws; i++) first.push(composition(nextGeneration(labels, new Float64Array(100), rng, options()), 4)[0] / 100);
  near(mean(first), 0.7, 5 * Math.sqrt((0.7 * 0.3) / 100 / draws), "uniform sampling keeps the composition in expectation");
  const negative = nextGeneration(labels, labels.map(() => -3), rng, options());
  assert.equal(negative.length, 100, "negative or non-finite fitness counts as nothing");
  assert.equal(nextGeneration(labels, labels.map(() => Number.NaN), rng, options()).length, 100);
});

test("a mutant is a different strategy, chosen uniformly, at the mutation rate", () => {
  const labels = new Array(100).fill(2);
  const rng = mulberry32(3);
  const rate = 0.2;
  const draws = 600;
  let mutants = 0;
  const became = [0, 0, 0, 0];
  for (let i = 0; i < draws; i++) {
    for (const child of nextGeneration(labels, new Float64Array(100).fill(1), rng, options({ mutationRate: rate }))) {
      if (child !== 2) {
        mutants++;
        became[child]++;
      }
    }
  }
  const n = 100 * draws;
  near(mutants / n, rate, 5 * Math.sqrt((rate * (1 - rate)) / n), "mutation rate");
  for (const k of [0, 1, 3]) near(became[k] / mutants, 1 / 3, 5 * Math.sqrt((1 / 3) * (2 / 3) / mutants), `mutants that became ${k}`);

  const always = nextGeneration(labels, new Float64Array(100).fill(1), rng, options({ mutationRate: 1 }));
  assert.ok(always.every((l) => l !== 2), "mutating always changes the strategy");
  const never = nextGeneration(labels, new Float64Array(100).fill(1), rng, options({ mutationRate: 0 }));
  assert.ok(never.every((l) => l === 2));
});

test("with equal fitness no strategy gains or loses in expectation", () => {
  const rng = mulberry32(21);
  const labels = initialLabels(100, 4);
  const draws = 3000;
  const shares = [[], [], [], []];
  for (let i = 0; i < draws; i++) {
    composition(nextGeneration(labels, labels.map(() => 123), rng, options()), 4).forEach((c, k) => shares[k].push(c / 100));
  }
  for (let k = 0; k < 4; k++) {
    near(mean(shares[k]), 0.25, 5 * (sd(shares[k]) / Math.sqrt(draws)), `strategy ${k}`);
  }
});

test("the same generator gives the same children, and another one does not", () => {
  const labels = initialLabels(100, 4);
  const fitness = labels.map((l, i) => 10 + ((i * 37) % 91));
  const run = (seed) => nextGeneration(labels, fitness, mulberry32(seed), options({ mutationRate: 0.05 }));
  assert.deepEqual(run(4), run(4));
  assert.notDeepEqual(run(4), run(5));
});
