// The few statistics the experiment reports: means, and bootstrap intervals over SEEDS. A seed is the unit
// of replication: generations within a run are not independent, so they are never resampled.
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

/**
 * The mean of `values` with a percentile-bootstrap interval: resample the values with replacement
 * `resamples` times and take the middle `confidence` of the resampled means.
 * Returns { mean, lo, hi, n }; null with no values. With one value the interval is that value (there is no spread to resample).
 */
export function bootstrapMean(values, { resamples, confidence, rng }) {
  const n = values.length;
  if (n === 0) return null;
  const m = mean(values);
  if (n === 1) return { mean: m, lo: m, hi: m, n };
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rng() * n)];
    means[r] = s / n;
  }
  means.sort();
  const tail = (1 - confidence) / 2;
  return { mean: m, lo: quantile(means, tail), hi: quantile(means, 1 - tail), n };
}

/**
 * The same for any statistic of a set of items (say, a ratio pooled over seeds): statistic(items) returns a number
 * or null, and the interval comes from the resamples where it is a number. Returns { value, lo, hi, n }.
 */
export function bootstrapStatistic(items, statistic, { resamples, confidence, rng }) {
  const n = items.length;
  const value = n === 0 ? null : statistic(items);
  if (value === null || n === 1) return n === 0 ? null : { value, lo: value, hi: value, n };
  const stats = [];
  const sample = new Array(n);
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < n; i++) sample[i] = items[Math.floor(rng() * n)];
    const s = statistic(sample);
    if (s !== null && Number.isFinite(s)) stats.push(s);
  }
  if (stats.length === 0) return { value, lo: null, hi: null, n };
  stats.sort((a, b) => a - b);
  const tail = (1 - confidence) / 2;
  return { value, lo: quantile(stats, tail), hi: quantile(stats, 1 - tail), n };
}
