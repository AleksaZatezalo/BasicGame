// The few statistics the experiment reports: means, and intervals over SEEDS: a bootstrap, or, with too few seeds to
// resample, the range of the seeds. A seed is the unit of replication: generations within a run are not independent, so
// they are never resampled.
//
// Every bootstrap takes the generator it should use. rngFor(key) makes one from a name, so the interval
// reported for a cell is a function of the data in that cell alone: the same data always gives the same interval.

import { mulberry32, hash32 } from "@arena/engine";

export const mean = (xs) => {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
};

/** A deterministic generator for a named thing (FNV-1a of the name, mixed). */
export function rngFor(key) {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return mulberry32(hash32(h >>> 0, 0x5eed));
}

/** The q-quantile of an ascending array, by linear interpolation between order statistics. */
export function quantile(sorted, q) {
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * q;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below);
}

// How lo and hi were made. A bootstrap needs enough seeds to resample: below `minSeeds` they are the smallest and the largest
// of the seeds themselves, and say so ("range"), so that nothing reports a 95% interval that it did not compute.
export const INTERVAL_KINDS = Object.freeze({ bootstrap: "bootstrap", range: "range" });

function checkMinSeeds(minSeeds) {
  if (!Number.isInteger(minSeeds) || minSeeds < 1) throw new RangeError(`minSeeds must be a whole number of at least 1, not ${minSeeds}`);
}

const smallest = (xs) => xs.reduce((a, b) => (b < a ? b : a));
const largest = (xs) => xs.reduce((a, b) => (b > a ? b : a));

/**
 * The mean of `values` with an interval over them: a percentile bootstrap (resample the values with replacement `resamples`
 * times and take the middle `confidence` of the resampled means) when there are at least `minSeeds` values, and otherwise their
 * range, the smallest and the largest. With one value the interval is that value (there is no spread).
 * Returns { mean, lo, hi, n, kind }, with kind "bootstrap" or "range"; null with no values.
 */
export function bootstrapMean(values, { resamples, confidence, rng, minSeeds }) {
  checkMinSeeds(minSeeds);
  const n = values.length;
  if (n === 0) return null;
  const m = mean(values);
  if (n < minSeeds || n === 1) return { mean: m, lo: smallest(values), hi: largest(values), n, kind: INTERVAL_KINDS.range };
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rng() * n)];
    means[r] = s / n;
  }
  means.sort();
  const tail = (1 - confidence) / 2;
  return { mean: m, lo: quantile(means, tail), hi: quantile(means, 1 - tail), n, kind: INTERVAL_KINDS.bootstrap };
}

/**
 * The same for any statistic of a set of items (say, a ratio pooled over seeds): statistic(items) returns a number
 * or null, and the bootstrap interval comes from the resamples where it is a number. With fewer than `minSeeds` items the
 * interval is the range of the statistic over the items taken one at a time (an item where it is not a number is left out).
 * Returns { value, lo, hi, n, kind }; null with no items.
 */
export function bootstrapStatistic(items, statistic, { resamples, confidence, rng, minSeeds }) {
  checkMinSeeds(minSeeds);
  const n = items.length;
  if (n === 0) return null;
  const value = statistic(items);
  const finite = (x) => x !== null && Number.isFinite(x);
  if (n < minSeeds || n === 1) {
    const each = n === 1 ? [value] : items.map((item) => statistic([item]));
    const seen = each.filter(finite);
    return { value, lo: seen.length ? smallest(seen) : null, hi: seen.length ? largest(seen) : null, n, kind: INTERVAL_KINDS.range };
  }
  if (value === null) return { value, lo: null, hi: null, n, kind: INTERVAL_KINDS.bootstrap };
  const stats = [];
  const sample = new Array(n);
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < n; i++) sample[i] = items[Math.floor(rng() * n)];
    const s = statistic(sample);
    if (s !== null && Number.isFinite(s)) stats.push(s);
  }
  if (stats.length === 0) return { value, lo: null, hi: null, n, kind: INTERVAL_KINDS.bootstrap };
  stats.sort((a, b) => a - b);
  const tail = (1 - confidence) / 2;
  return { value, lo: quantile(stats, tail), hi: quantile(stats, 1 - tail), n, kind: INTERVAL_KINDS.bootstrap };
}
