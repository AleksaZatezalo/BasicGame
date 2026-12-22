import test from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "@arena/engine";
import { CONFIG } from "@arena/shared";
import { bootstrap, bootstrapContinuation, bootstrapMean, bootstrapSeries, continuation, margin, mean, neutralShare, quantile, resampleIndices, threshold, windowStart } from "../src/stats.js";

const options = { resamples: 2000, confidence: 0.95, seed: 1 };
const near = (a, b, tolerance = 1e-9, message = "") => assert.ok(Math.abs(a - b) <= tolerance, `${message} ${a} is not within ${tolerance} of ${b}`);

test("mean and quantile", () => {
  assert.equal(mean([1, 2, 3, 4]), 2.5);
  assert.equal(mean([]), null);
  assert.equal(quantile([1, 2, 3, 4, 5], 0), 1);
  assert.equal(quantile([1, 2, 3, 4, 5], 1), 5);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([0, 10], 0.25), 2.5, "between the two nearest");
  assert.equal(quantile([7], 0.3), 7);
  assert.equal(quantile([], 0.5), null);
});

test("resampling draws indices in range, and the same ones for the same seed", () => {
  const a = resampleIndices(7, 50, 3);
  assert.equal(a.length, 350);
  assert.ok(a.every((i) => i >= 0 && i < 7));
  assert.deepEqual(a, resampleIndices(7, 50, 3));
  assert.notDeepEqual(a, resampleIndices(7, 50, 4));
  assert.ok(new Set(a).size === 7, "all of them turn up");
});

test("the bootstrap is a function of the numbers and the seed", () => {
  const values = [0.31, 0.22, 0.4, 0.18, 0.27, 0.35, 0.3];
  const a = bootstrapMean(values, options);
  assert.deepEqual(a, bootstrapMean(values, options));
  assert.notDeepEqual(a, bootstrapMean(values, { ...options, seed: 2 }));
  near(a.value, mean(values));
  assert.equal(a.n, 7);
  assert.ok(a.lo < a.value && a.value < a.hi);
  assert.ok(a.lo >= Math.min(...values) && a.hi <= Math.max(...values), "the mean of resampled values cannot leave their range");
});

test("the interval of two values is what it must be: the mean of a resample of two is one of three numbers", () => {
  const r = bootstrapMean([0, 1], { resamples: 5000, confidence: 0.95, seed: 9 });
  assert.equal(r.value, 0.5);
  assert.equal(r.lo, 0, "a quarter of the resamples are two zeros");
  assert.equal(r.hi, 1);
});

test("identical values have no spread, one value has no interval, nothing has no value", () => {
  const same = bootstrapMean([0.25, 0.25, 0.25], options);
  assert.deepEqual([same.value, same.lo, same.hi], [0.25, 0.25, 0.25]);
  assert.deepEqual(bootstrapMean([0.4], options), { value: 0.4, lo: null, hi: null, n: 1 });
  assert.deepEqual(bootstrapMean([], options), { value: null, lo: null, hi: null, n: 0 });
});

test("more confidence is a wider interval, and more seeds a narrower one", () => {
  const rand = mulberry32(5);
  const sample = (n) => Array.from({ length: n }, () => rand());
  const some = sample(10);
  const many = sample(200);
  const width = (v, confidence) => {
    const r = bootstrapMean(v, { ...options, confidence });
    return r.hi - r.lo;
  };
  assert.ok(width(some, 0.99) > width(some, 0.95) && width(some, 0.95) > width(some, 0.5));
  assert.ok(width(many, 0.95) < width(some, 0.95) / 2);
});

test("a 95% interval covers the true mean about 95% of the time", () => {
  const rand = mulberry32(11);
  let covered = 0;
  const trials = 400;
  for (let t = 0; t < trials; t++) {
    const sample = Array.from({ length: 30 }, () => rand()); // uniform on 0..1, mean 0.5
    const r = bootstrapMean(sample, { resamples: 500, confidence: 0.95, seed: t });
    if (r.lo <= 0.5 && 0.5 <= r.hi) covered++;
  }
  const rate = covered / trials;
  assert.ok(rate > 0.9 && rate < 0.99, `covered ${(rate * 100).toFixed(1)}% of the time`);
});

test("any statistic of the items can be bootstrapped, and one that cannot be computed on a resample is left out", () => {
  const items = [{ a: 3, b: 1 }, { a: 1, b: 1 }, { a: 4, b: 2 }, { a: 0, b: 0 }];
  const ratio = (list) => {
    const b = list.reduce((s, x) => s + x.b, 0);
    return b > 0 ? list.reduce((s, x) => s + x.a, 0) / b : null;
  };
  const r = bootstrap(items, ratio, options);
  near(r.value, 8 / 4);
  assert.ok(Number.isFinite(r.lo) && Number.isFinite(r.hi));
  const never = bootstrap([{ a: 1, b: 0 }, { a: 2, b: 0 }], ratio, options);
  assert.deepEqual([never.value, never.lo, never.hi], [null, null, null], "a ratio that is undefined everywhere has no interval");
});

test("a band: the mean of each generation, and an interval from the same draws of seeds for all of them", () => {
  const series = [[0.25, 0.3, 0.1], [0.25, 0.4, 0.1], [0.25, 0.2, 0.3], [0.25, 0.5, 0.2]];
  const band = bootstrapSeries(series, options);
  assert.deepEqual(band.mean, [0.25, 0.35, 0.175]);
  assert.deepEqual([band.lo[0], band.hi[0]], [0.25, 0.25], "no spread among the seeds: none in the band");
  band.mean.forEach((m, g) => assert.ok(band.lo[g] <= m && m <= band.hi[g]));
  assert.ok(band.hi[1] - band.lo[1] > 0);
  assert.deepEqual(band.n, [4, 4, 4]);
  // at a point, the band is the bootstrap of that column
  const column = bootstrapMean([0.3, 0.4, 0.2, 0.5], options);
  assert.deepEqual([band.lo[1], band.hi[1]], [column.lo, column.hi]);
  assert.deepEqual(bootstrapSeries([[1, 2]], options), { mean: [1, 2], lo: [null, null], hi: [null, null], n: [1, 1] });
  assert.deepEqual(bootstrapSeries([], options), { mean: [], lo: [], hi: [], n: [] });
});

test("a band of runs that are not all the same length, or that have nothing to say at some point, uses the runs that do", () => {
  const series = [[0.1, 0.2, 0.3, 0.4], [0.3, 0.2], [0.2, null, 0.5, undefined], [0.4, 0.2]];
  const band = bootstrapSeries(series, options);
  assert.deepEqual(band.n, [4, 3, 2, 1]);
  near(band.mean[0], 0.25);
  near(band.mean[1], 0.2);
  near(band.mean[2], 0.4);
  assert.equal(band.mean[3], 0.4);
  assert.deepEqual([band.lo[3], band.hi[3]], [null, null], "one run is not an interval");
  near(band.lo[1], 0.2);
  near(band.hi[1], 0.2);
  const alone = bootstrapMean([0.3, 0.5], options);
  assert.deepEqual([band.lo[2], band.hi[2]], [alone.lo, alone.hi], "and the same draws as a bootstrap of those two");
  assert.deepEqual(bootstrapSeries([[null, null], [null]], options), { mean: [null, null], lo: [null, null], hi: [null, null], n: [0, 0] });
});

// ---- reciprocity survival ----------------------------------------------------------------------------

test("the window is the last quarter of the generations, and at least one", () => {
  const size = (g, f = 0.25) => g - windowStart(g, f);
  assert.equal(size(200), 50);
  assert.equal(windowStart(200, 0.25), 150);
  assert.equal(size(50), 13, "12.5 rounds up");
  assert.equal(size(5), 2);
  assert.equal(size(4), 1);
  assert.equal(size(1), 1);
  assert.equal(size(3), 1);
  assert.equal(size(30, 0.1), 3, "0.1 of 30 is 3 and not a rounding error above it");
  assert.equal(size(10, 1), 10);
  assert.equal(size(10, 0), 1);
  assert.equal(windowStart(CONFIG.lab.presets.full.generations, CONFIG.lab.stats.survivalWindow), 150);
});

test("the neutral baseline is every strategy at the same share", () => {
  assert.equal(neutralShare(CONFIG.lab.strategies.length), 0.25);
  assert.equal(neutralShare(2), 0.5);
});

// ---- the prediction ----------------------------------------------------------------------------------

test("w counts the exchanges whose outcome is known: followed by another, or the end of the partnership", () => {
  assert.equal(continuation({ continuations: 3, terminations: 1 }), 0.75);
  assert.equal(continuation({ continuations: 0, terminations: 4 }), 0);
  assert.equal(continuation({ continuations: 5, terminations: 0 }), 1);
  assert.equal(continuation({ continuations: 0, terminations: 0 }), null);
});

test("treating the generation's end as unknown recovers the true w, and treating it as an end does not", () => {
  // A partnership is a run of trials: after each exchange, it either goes on (with probability w) or ends. The generation
  // ends in the middle of some trial, whatever its outcome would have been, and that trial is lost.
  const w = 0.7;
  const rand = mulberry32(21);
  const geometric = (p) => {
    let k = 1;
    while (rand() < p) k++; // k - 1 successes and then a failure
    return k;
  };
  let continuations = 0;
  let terminations = 0;
  let censored = 0;
  for (let i = 0; i < 40000; i++) {
    const exchanges = geometric(w); // the partnership would have this many, the last one followed by its end
    const cut = geometric(0.6); // the trial that the generation's end falls in
    if (exchanges < cut) {
      continuations += exchanges - 1;
      terminations++;
    } else {
      continuations += cut - 1;
      censored++;
    }
  }
  assert.ok(censored > 5000, `a lot of them were cut short (${censored})`);
  near(continuation({ continuations, terminations }), w, 0.01, "censored as unknown:");
  const naive = continuation({ continuations, terminations: terminations + censored });
  assert.ok(naive < w - 0.05, `counting the cut-off ones as ended gives ${naive.toFixed(3)}`);
});

test("the threshold is the w above which cooperating pays: w >= 1 - (b - c) / (b + g M)", () => {
  const { giftBenefit: benefit, giftCost: cost } = CONFIG;
  near(threshold({ benefit, cost, killerGain: 0, meanMass: 300 }), 1 - 12 / 24, 1e-12, "no gain from killing: only the gift itself is to be had by defecting");
  near(threshold({ benefit, cost, killerGain: 1, meanMass: 300 }), 1 - 12 / 324, 1e-12);
  near(threshold({ benefit, cost, killerGain: 0.5, meanMass: 200 }), 1 - 12 / 124, 1e-12);
  // the more there is to gain, the more partnerships must last
  const t = (killerGain, meanMass) => threshold({ benefit, cost, killerGain, meanMass });
  assert.ok(t(0.25, 300) < t(0.5, 300) && t(0.5, 300) < t(1, 300));
  assert.ok(t(1, 100) < t(1, 300));
  // and the cooperation that makes nothing is never worth keeping up
  assert.equal(threshold({ benefit: 24, cost: 24, killerGain: 1, meanMass: 300 }), 1);
  // it is exactly where cooperating forever is worth what defecting once is: (b - c) / (1 - w) = b + g M
  const w = t(0.75, 250);
  near((benefit - cost) / (1 - w), benefit + 0.75 * 250, 1e-9);
});

test("the margin is w minus the threshold, and nothing when either is not known", () => {
  assert.equal(margin(0.75, 0.5), 0.25);
  assert.equal(margin(0.25, 0.5), -0.25);
  assert.equal(margin(null, 0.5), null);
  assert.equal(margin(0.5, null), null);
  assert.equal(margin(0.5, NaN), null);
});

// ---- the fast paths give the numbers that the plain definition gives --------------------------------------

// The bootstrap written out as the definition says: draw, take the statistic, sort, read the percentiles.
function reference(items, statistic, { resamples, confidence, seed }) {
  const n = items.length;
  const idx = resampleIndices(n, resamples, seed);
  const statistics = [];
  for (let r = 0; r < resamples; r++) {
    const picked = [];
    for (let j = 0; j < n; j++) picked.push(items[idx[r * n + j]]);
    const v = statistic(picked);
    if (Number.isFinite(v)) statistics.push(v);
  }
  statistics.sort((a, b) => a - b);
  const alpha = (1 - confidence) / 2;
  return statistics.length === 0 ? { lo: null, hi: null } : { lo: quantile(statistics, alpha), hi: quantile(statistics, 1 - alpha) };
}

const random = (seed) => {
  let x = seed;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32);
};

test("the bootstrap of a mean is what the definition gives, for samples of every size and for many ties", () => {
  const rand = random(7);
  for (const n of [2, 3, 5, 8, 13, 30]) {
    for (const ties of [false, true]) {
      const values = Array.from({ length: n }, () => (ties ? Math.floor(rand() * 3) / 4 : rand()));
      for (const { resamples, confidence } of [{ resamples: 1000, confidence: 0.95 }, { resamples: 101, confidence: 0.9 }, { resamples: 7, confidence: 0.5 }, { resamples: 1, confidence: 0.95 }, { resamples: 2, confidence: 0.99 }]) {
        const options = { resamples, confidence, seed: 11 };
        const fast = bootstrapMean(values, options);
        const slow = reference(values, mean, options);
        assert.equal(fast.lo, slow.lo, `n ${n} ties ${ties} resamples ${resamples}: lo`);
        assert.equal(fast.hi, slow.hi, `n ${n} ties ${ties} resamples ${resamples}: hi`);
        assert.deepEqual(fast, { ...bootstrap(values, mean, options) }, "and the general one, which it is a shortcut for");
        assert.equal(fast.value, mean(values));
      }
    }
  }
});

test("the bootstrap of w over runs is what the definition gives, and leaves out a resample that has no exchange", () => {
  const rand = random(3);
  const pooled = (list) => continuation({ continuations: list.reduce((a, r) => a + r.continuations, 0), terminations: list.reduce((a, r) => a + r.terminations, 0) });
  for (const n of [2, 4, 9, 30]) {
    const runs = Array.from({ length: n }, () => ({ continuations: Math.floor(rand() * 300), terminations: Math.floor(rand() * 200), other: 5 }));
    const options = { resamples: 800, confidence: 0.95, seed: 5 };
    const fast = bootstrapContinuation(runs, options);
    const slow = reference(runs, pooled, options);
    assert.equal(fast.value, pooled(runs));
    assert.equal(fast.lo, slow.lo);
    assert.equal(fast.hi, slow.hi);
    assert.equal(fast.n, n);
  }
  // runs with nothing in them: there is no w, in any resample
  assert.deepEqual(bootstrapContinuation([{ continuations: 0, terminations: 0 }, { continuations: 0, terminations: 0 }], { resamples: 50, confidence: 0.95, seed: 1 }), { value: null, lo: null, hi: null, n: 2 });
  // one run among empty ones: some resamples miss it, and are left out
  const mixed = bootstrapContinuation([{ continuations: 3, terminations: 1 }, { continuations: 0, terminations: 0 }, { continuations: 0, terminations: 0 }], { resamples: 400, confidence: 0.95, seed: 2 });
  assert.equal(mixed.value, 0.75);
  assert.deepEqual([mixed.lo, mixed.hi], [0.75, 0.75], "every resample that has the run in it says 3/4");
  assert.deepEqual(bootstrapContinuation([], { resamples: 5, confidence: 0.95, seed: 1 }), { value: null, lo: null, hi: null, n: 0 });
  assert.deepEqual(bootstrapContinuation([{ continuations: 1, terminations: 1 }], { resamples: 5, confidence: 0.95, seed: 1 }), { value: 0.5, lo: null, hi: null, n: 1 });
});

test("the band of a series is what the definition gives at every generation", () => {
  const rand = random(19);
  const series = Array.from({ length: 12 }, (_, r) => Array.from({ length: 9 }, (__, g) => (r > 8 && g > 5 ? undefined : g === 4 && r % 3 === 0 ? null : rand())));
  const options = { resamples: 300, confidence: 0.95, seed: 4 };
  const band = bootstrapSeries(series, options);
  for (let g = 0; g < 9; g++) {
    const column = series.map((s) => s[g]).filter((v) => Number.isFinite(v));
    assert.equal(band.n[g], column.length);
    assert.equal(band.mean[g], mean(column));
    if (column.length >= 2) {
      const slow = reference(column, mean, options);
      assert.equal(band.lo[g], slow.lo, `generation ${g}: lo`);
      assert.equal(band.hi[g], slow.hi, `generation ${g}: hi`);
    } else assert.deepEqual([band.lo[g], band.hi[g]], [null, null]);
  }
});

test("the draws that are kept for a size do not change the answer, however many sizes come and go (and are let go of)", () => {
  const options = { resamples: 2000, confidence: 0.95, seed: 8 };
  const sample = (n) => Array.from({ length: n }, (_, i) => Math.sin(i * 7 + n));
  const first = new Map();
  // 99 sizes of 2,000 resamples are about 10 million indices, more than are kept
  for (let round = 0; round < 2; round++) {
    for (let n = 2; n <= 100; n++) {
      const r = bootstrapMean(sample(n), options);
      if (round === 0) first.set(n, r);
      else assert.deepEqual(r, first.get(n), `n ${n}, round ${round}`);
    }
  }
  // one size that is over what is kept on its own is worked out and used all the same
  const big = bootstrapMean(sample(2), { resamples: 4_200_000, confidence: 0.9, seed: 2 });
  assert.equal(big.n, 2);
  assert.ok(big.lo <= big.value && big.value <= big.hi);
  assert.deepEqual(bootstrapMean(sample(5), options), bootstrapMean(sample(5), options));
});
