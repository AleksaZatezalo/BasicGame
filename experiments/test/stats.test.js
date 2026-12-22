import test from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "@arena/engine";
import { EXPERIMENT } from "@arena/shared";
import { bootstrapMean, bootstrapStatistic, mean, quantile, rngFor } from "../src/stats.js";
import { addSums, continuationFrom, estimateContinuation, margin, sumRows, threshold } from "../src/theory.js";

const options = (key, over = {}) => ({ resamples: 1000, confidence: 0.95, minSeeds: EXPERIMENT.stats.minBootstrapSeeds, rng: rngFor(key), ...over });
// A generator that must not be asked for anything: a range is the values themselves, and nothing is resampled.
const unused = () => assert.fail("a range does not resample");

// A normal variate (Box-Muller) from a plain generator.
const normal = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

test("quantiles interpolate between order statistics", () => {
  const xs = [1, 2, 3, 4, 5];
  assert.equal(quantile(xs, 0), 1);
  assert.equal(quantile(xs, 1), 5);
  assert.equal(quantile(xs, 0.5), 3);
  assert.equal(quantile(xs, 0.25), 2);
  assert.equal(quantile([10, 20], 0.5), 15);
  assert.equal(quantile([], 0.5), null);
});

test("a stream named by a key is the same every time, and another key has another stream", () => {
  assert.equal(rngFor("cell 0.25 x 30")(), rngFor("cell 0.25 x 30")());
  assert.notEqual(rngFor("cell 0.25 x 30")(), rngFor("cell 0.25 x 60")());
  const a = rngFor("k");
  const draws = Array.from({ length: 2000 }, () => a());
  assert.ok(draws.every((d) => d >= 0 && d < 1));
  assert.ok(Math.abs(mean(draws) - 0.5) < 0.03);
});

test("the bootstrap of a mean is the mean with an interval around it, the same one every time", () => {
  const values = [0.1, 0.4, 0.2, 0.35, 0.5, 0.05, 0.3, 0.25];
  const a = bootstrapMean(values, options("x"));
  const b = bootstrapMean(values, options("x"));
  assert.deepEqual(a, b);
  assert.equal(a.n, 8);
  assert.equal(a.kind, "bootstrap");
  assert.ok(Math.abs(a.mean - mean(values)) < 1e-12);
  assert.ok(a.lo < a.mean && a.mean < a.hi);
  assert.ok(a.lo >= Math.min(...values) && a.hi <= Math.max(...values));
});

test("the bootstrap handles no values, one value, and values that do not vary", () => {
  assert.equal(bootstrapMean([], options("x")), null);
  assert.deepEqual(bootstrapMean([0.3], options("x")), { mean: 0.3, lo: 0.3, hi: 0.3, n: 1, kind: "range" });
  const same = bootstrapMean([0.25, 0.25, 0.25], options("x"));
  assert.deepEqual(same, { mean: 0.25, lo: 0.25, hi: 0.25, n: 3, kind: "range" });
  const six = bootstrapMean([0.25, 0.25, 0.25, 0.25, 0.25, 0.25], options("x"));
  assert.deepEqual(six, { mean: 0.25, lo: 0.25, hi: 0.25, n: 6, kind: "bootstrap" });
});

test("the least number of seeds for a bootstrap is a setting, 5 in the experiment", () => {
  assert.equal(EXPERIMENT.stats.minBootstrapSeeds, 5);
});

test("with fewer seeds than that the interval is the range of the seeds, the smallest and the largest, and says so", () => {
  for (const values of [[0.2, 0.5], [0.2, 0.5, 0.35], [0.5, 0.2, 0.35, 0.3]]) {
    const r = bootstrapMean(values, options("x", { rng: unused }));
    assert.deepEqual(r, { mean: mean(values), lo: 0.2, hi: 0.5, n: values.length, kind: "range" }, `${values.length} values`);
  }
  // and not an interval that merely looks like one: a bootstrap of the same four values is narrower than their range
  const four = [0.1, 0.3, 0.5, 0.9];
  const boot = bootstrapMean(four, options("x", { minSeeds: 2 }));
  assert.equal(boot.kind, "bootstrap");
  assert.ok(boot.lo > 0.1 && boot.hi < 0.9, `${boot.lo} to ${boot.hi}`);
  assert.deepEqual(bootstrapMean(four, options("x", { rng: unused })), { mean: 0.45, lo: 0.1, hi: 0.9, n: 4, kind: "range" });
});

test("the bootstrap starts at exactly minSeeds seeds, whatever that is", () => {
  const at = (n, minSeeds) => bootstrapMean(Array.from({ length: n }, (_, i) => i / 10), options(`at${n}`, { minSeeds, resamples: 200 })).kind;
  assert.deepEqual([3, 4, 5, 6].map((n) => at(n, 5)), ["range", "range", "bootstrap", "bootstrap"]);
  assert.deepEqual([1, 2, 3, 4].map((n) => at(n, 3)), ["range", "range", "bootstrap", "bootstrap"]);
  assert.deepEqual([1, 2, 3].map((n) => at(n, 1)), ["range", "bootstrap", "bootstrap"], "one value has no spread to resample, however little is asked for");
});

test("minSeeds has to be given, and be a whole number of at least one: it is never assumed", () => {
  for (const bad of [undefined, 0, -1, 2.5, "5", null, NaN]) {
    assert.throws(() => bootstrapMean([0.1, 0.2], { resamples: 10, confidence: 0.95, rng: rngFor("x"), minSeeds: bad }), RangeError, `bootstrapMean, minSeeds ${bad}`);
    assert.throws(() => bootstrapStatistic([{}], () => 1, { resamples: 10, confidence: 0.95, rng: rngFor("x"), minSeeds: bad }), RangeError, `bootstrapStatistic, minSeeds ${bad}`);
  }
  assert.throws(() => bootstrapMean([0.1], { resamples: 10, confidence: 0.95, rng: rngFor("x") }), /minSeeds/);
});

test("the interval narrows like one over the square root of the number of seeds", () => {
  const rng = mulberry32(5);
  const sample = (n) => Array.from({ length: n }, () => normal(rng));
  const width = (n) => {
    const widths = [];
    for (let rep = 0; rep < 40; rep++) {
      const r = bootstrapMean(sample(n), options(`w${n}-${rep}`, { resamples: 400 }));
      widths.push(r.hi - r.lo);
    }
    return mean(widths);
  };
  const ratio = width(10) / width(40);
  assert.ok(ratio > 1.6 && ratio < 2.5, `the interval for 10 seeds is ${ratio.toFixed(2)} times as wide as for 40 (about 2 expected)`);
});

test("a 95% interval from 30 seeds covers the true mean about 95% of the time", () => {
  const rng = mulberry32(17);
  let covered = 0;
  const trials = 400;
  for (let t = 0; t < trials; t++) {
    const values = Array.from({ length: 30 }, () => 0.4 + 0.2 * normal(rng));
    const r = bootstrapMean(values, options(`cover${t}`, { resamples: 400 }));
    if (r.lo <= 0.4 && 0.4 <= r.hi) covered++;
  }
  const rate = covered / trials;
  assert.ok(rate > 0.91 && rate < 0.99, `covered ${(rate * 100).toFixed(1)}%`);
});

test("the bootstrap of a statistic resamples whole items and ignores resamples where it is undefined", () => {
  const items = [
    { num: 3, den: 4 },
    { num: 1, den: 4 },
    { num: 0, den: 0 },
    { num: 2, den: 3 },
    { num: 5, den: 5 },
  ];
  const ratio = (xs) => {
    const den = xs.reduce((s, x) => s + x.den, 0);
    return den > 0 ? xs.reduce((s, x) => s + x.num, 0) / den : null;
  };
  const r = bootstrapStatistic(items, ratio, options("ratio"));
  assert.ok(Math.abs(r.value - 11 / 16) < 1e-12, "the value is the statistic of all the items, pooled");
  assert.ok(r.lo <= r.value && r.value <= r.hi);
  assert.equal(r.n, 5);
  assert.equal(r.kind, "bootstrap");
  assert.deepEqual(bootstrapStatistic(items, ratio, options("ratio")), r);
  assert.equal(bootstrapStatistic([], ratio, options("ratio")), null);
  assert.deepEqual(bootstrapStatistic([{ num: 1, den: 2 }], ratio, options("ratio")), { value: 0.5, lo: 0.5, hi: 0.5, n: 1, kind: "range" });
  assert.deepEqual(bootstrapStatistic([{ num: 0, den: 0 }], ratio, options("ratio")), { value: null, lo: null, hi: null, n: 1, kind: "range" }, "undefined stays undefined");
});

test("a statistic of fewer seeds than minSeeds has the range of the statistic taken seed by seed, and the pooled value", () => {
  const ratio = (xs) => {
    const den = xs.reduce((s, x) => s + x.den, 0);
    return den > 0 ? xs.reduce((s, x) => s + x.num, 0) / den : null;
  };
  const items = [{ num: 3, den: 4 }, { num: 1, den: 4 }, { num: 0, den: 0 }, { num: 2, den: 3 }];
  const r = bootstrapStatistic(items, ratio, options("ratio", { rng: unused }));
  assert.equal(r.kind, "range");
  assert.equal(r.n, 4);
  assert.ok(Math.abs(r.value - 6 / 11) < 1e-12, "the value is still the pooled one");
  assert.deepEqual([r.lo, r.hi], [0.25, 0.75], "the smallest and the largest of 3/4, 1/4 and 2/3, the seed with nothing in it left out");
  assert.ok(r.lo <= r.value && r.value <= r.hi, "and a pooled ratio is a weighted mean of the seeds' ratios, so it is between them");
  const none = bootstrapStatistic([{ num: 0, den: 0 }, { num: 0, den: 0 }], ratio, options("ratio", { rng: unused }));
  assert.deepEqual(none, { value: null, lo: null, hi: null, n: 2, kind: "range" });
  // the same items from the bootstrap's side of the line
  const boot = bootstrapStatistic(items, ratio, options("ratio", { minSeeds: 4, resamples: 200 }));
  assert.equal(boot.kind, "bootstrap");
});

// ---- theory --------------------------------------------------------------------------------------

test("the threshold is the continuation probability at which trading beats eating", () => {
  const rules = { benefit: 24, cost: 12 };
  assert.equal(threshold({ ...rules, killerGain: 0, partnerMass: 300 }), 0.5, "with nothing to gain by eating it is the plain c / b");
  assert.equal(threshold({ ...rules, killerGain: 0, partnerMass: null }), 0.5, "and needs no mass");
  assert.ok(Math.abs(threshold({ ...rules, killerGain: 1, partnerMass: 100 }) - (1 - 12 / 124)) < 1e-12);
  assert.equal(threshold({ ...rules, killerGain: 0.5, partnerMass: null }), null);
  let last = 0.5;
  for (const g of [0.25, 0.5, 0.75, 1]) {
    const t = threshold({ ...rules, killerGain: g, partnerMass: 200 });
    assert.ok(t > last, "the more a killer gains, the longer partnerships must last");
    last = t;
  }
  assert.ok(threshold({ ...rules, killerGain: 1, partnerMass: 400 }) > threshold({ ...rules, killerGain: 1, partnerMass: 100 }), "and the heavier the partner");
  // At the threshold the two courses are worth the same.
  const g = 0.75;
  const M = 250;
  const w = threshold({ ...rules, killerGain: g, partnerMass: M });
  assert.ok(Math.abs((24 - 12) / (1 - w) - (24 + g * M)) < 1e-9);
});

test("the continuation probability is recovered from partnerships that are cut off at the end of the generation", () => {
  const w0 = 0.8;
  const rng = mulberry32(3);
  const exponential = (mean) => -mean * Math.log(1 - rng());
  const rows = { generation_end: { n: 0, exchSum: 0 }, inactivity: { n: 0, exchSum: 0 } };
  let naiveContinuations = 0;
  let naiveEndings = 0;
  for (let i = 0; i < 20000; i++) {
    // The first exchange is at time 0. After each one, the partnership goes on or ends, after a wait; the generation
    // ends at a time that has nothing to do with how it goes.
    const cutoff = rng() * 120;
    let t = 0;
    let n = 1;
    let censored = false;
    for (;;) {
      const continues = rng() < w0;
      t += exponential(10);
      if (t > cutoff) {
        censored = true;
        break;
      }
      if (!continues) break;
      n++;
    }
    const row = censored ? rows.generation_end : rows.inactivity;
    row.n++;
    row.exchSum += n;
    naiveContinuations += n - 1;
    naiveEndings++;
  }
  const estimate = estimateContinuation([
    { reason: "generation_end", betrayer: 0, n: rows.generation_end.n, exchSum: rows.generation_end.exchSum, massSum: 0, massN: 0 },
    { reason: "inactivity", betrayer: 0, n: rows.inactivity.n, exchSum: rows.inactivity.exchSum, massSum: 0, massN: 0 },
  ]);
  assert.ok(rows.generation_end.n > 3000 && rows.inactivity.n > 3000, "both kinds of partnership are common");
  assert.ok(Math.abs(estimate.w - w0) < 0.015, `estimated ${estimate.w.toFixed(3)} for ${w0}`);
  const naive = naiveContinuations / (naiveContinuations + naiveEndings);
  assert.ok(naive < w0 - 0.05, `counting a cut-off partnership as an ending would give ${naive.toFixed(3)}: censoring matters`);
});

test("partnerships a BETRAYER took part in are left out of w and M", () => {
  const rows = [
    { reason: "separation", betrayer: 0, n: 10, exchSum: 30, massSum: 3000, massN: 30 },
    { reason: "generation_end", betrayer: 0, n: 5, exchSum: 25, massSum: 2500, massN: 25 },
    { reason: "betrayal", betrayer: 1, n: 100, exchSum: 100, massSum: 99999, massN: 100 },
    { reason: "inactivity", betrayer: 1, n: 100, exchSum: 900, massSum: 99999, massN: 900 },
  ];
  const e = estimateContinuation(rows);
  assert.equal(e.partnerships, 15);
  assert.equal(e.continuations, 55 - 15);
  assert.equal(e.endings, 10, "the cut-off partnerships are not endings");
  assert.ok(Math.abs(e.w - 40 / 50) < 1e-12);
  assert.equal(e.partnerMass, 100);
});

test("w and M are undefined without partnerships, and w is 1 when none ever ended", () => {
  assert.deepEqual(estimateContinuation([]), { w: null, partnerMass: null, partnerships: 0, continuations: 0, endings: 0 });
  assert.equal(estimateContinuation([{ reason: "generation_end", betrayer: 0, n: 1, exchSum: 1, massSum: 100, massN: 1 }]).w, null, "one exchange, cut off: nothing observed");
  assert.equal(estimateContinuation([{ reason: "generation_end", betrayer: 0, n: 2, exchSum: 8, massSum: 800, massN: 8 }]).w, 1);
});

test("the margin is w less its threshold, and is undefined where either is", () => {
  const rules = { benefit: 24, cost: 12, killerGain: 1 };
  const needed = 1 - 12 / (24 + 100);
  assert.ok(Math.abs(margin({ w: 0.95, partnerMass: 100 }, rules) - (0.95 - needed)) < 1e-12);
  assert.ok(margin({ w: 0.5, partnerMass: 100 }, rules) < 0);
  assert.equal(margin({ w: null, partnerMass: 100 }, rules), null);
  assert.equal(margin({ w: 0.9, partnerMass: null }, rules), null);
  assert.ok(Math.abs(margin({ w: 0.9, partnerMass: null }, { ...rules, killerGain: 0 }) - 0.4) < 1e-12);
});

test("adding up seeds' sums gives the estimate of all their rows together, which is what lets a bootstrap resample seeds cheaply", () => {
  const seedA = [
    { reason: "separation", betrayer: 0, n: 4, durSum: 100, exchSum: 12, massSum: 2400, massN: 12 },
    { reason: "generation_end", betrayer: 0, n: 2, durSum: 90, exchSum: 9, massSum: 1800, massN: 9 },
    { reason: "betrayal", betrayer: 1, n: 3, durSum: 30, exchSum: 6, massSum: 5400, massN: 6 },
  ];
  const seedB = [
    { reason: "inactivity", betrayer: 0, n: 5, durSum: 200, exchSum: 11, massSum: 3300, massN: 11 },
    { reason: "killed", betrayer: 1, n: 1, durSum: 5, exchSum: 1, massSum: 900, massN: 1 },
  ];
  assert.deepEqual(sumRows(seedA), { partnerships: 6, exchanges: 21, endings: 4, mass: 4200, massN: 21 }, "partnerships with a BETRAYER are left out, and so are cut-off endings");
  assert.deepEqual(sumRows([]), { partnerships: 0, exchanges: 0, endings: 0, mass: 0, massN: 0 });
  assert.deepEqual(addSums([sumRows(seedA), sumRows(seedB)]), sumRows([...seedA, ...seedB]));
  assert.deepEqual(addSums([]), sumRows([]));
  assert.deepEqual(continuationFrom(addSums([sumRows(seedA), sumRows(seedB)])), estimateContinuation([...seedA, ...seedB]));
  assert.equal(estimateContinuation([...seedA, ...seedB]).w, (32 - 11) / (32 - 11 + 9));
  assert.equal(estimateContinuation(seedB).partnerMass, 300);
});
