import { mulberry32 } from "@arena/engine";

// The statistics of the experiment, as plain functions of numbers. Nothing here reads the database or the config:
// the caller passes in what it needs (resamples, confidence, seed come from config.lab.stats).

export function mean(values) {
  let sum = 0;
  for (const v of values) sum += v;
  return values.length > 0 ? sum / values.length : null;
}

/** The q-th quantile (0..1) of a sorted array, interpolating between the two nearest values. */
export function quantile(sorted, q) {
  if (sorted.length === 0) return null;
  const at = q * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** `resamples` rows of `n` indices drawn with replacement, flattened. The same seed always draws the same ones. */
export function resampleIndices(n, resamples, seed) {
  const rng = mulberry32(seed);
  const out = new Uint32Array(n * resamples);
  for (let i = 0; i < out.length; i++) out[i] = Math.floor(rng() * n);
  return out;
}

function interval(statistics, confidence) {
  const finite = Float64Array.from(statistics.filter(Number.isFinite)).sort();
  const alpha = (1 - confidence) / 2;
  return finite.length > 0 ? [quantile(finite, alpha), quantile(finite, 1 - alpha)] : [null, null];
}

/**
 * A percentile bootstrap of any statistic of a list of items (the seeds of a cell, say): `value` is the statistic of
 * the items themselves, and [lo, hi] holds `confidence` of the statistics of `resamples` lists drawn from the items
 * with replacement. With fewer than two items there is nothing to resample, and no interval.
 */
export function bootstrap(items, statistic, { resamples, confidence, seed }) {
  const n = items.length;
  if (n === 0) return { value: null, lo: null, hi: null, n };
  const value = statistic(items);
  if (n < 2) return { value, lo: null, hi: null, n };
  const idx = resampleIndices(n, resamples, seed);
  const picked = new Array(n);
  const statistics = new Array(resamples);
  for (let r = 0; r < resamples; r++) {
    for (let j = 0; j < n; j++) picked[j] = items[idx[r * n + j]];
    statistics[r] = statistic(picked);
  }
  const [lo, hi] = interval(statistics, confidence);
  return { value, lo, hi, n };
}

export const bootstrapMean = (values, options) => bootstrap(values, mean, options);

/**
 * The mean over the runs of each generation, with a bootstrap interval around it. `series` holds one array per run;
 * a run may be shorter than the others (it is still being played) and an entry may be null (nothing to measure that
 * generation), and those runs are left out of that generation. Every generation with the same number of runs is
 * resampled with the same draws, so the band is one statement about the runs and not a different sample at each
 * point. `n` says how many runs each generation's mean is made from.
 */
export function bootstrapSeries(series, { resamples, confidence, seed }) {
  const length = series.reduce((m, s) => Math.max(m, s.length), 0);
  const out = { mean: new Array(length).fill(null), lo: new Array(length).fill(null), hi: new Array(length).fill(null), n: new Array(length).fill(0) };
  const draws = new Map(); // how many runs -> the indices to resample them with
  const statistics = new Float64Array(resamples);
  for (let g = 0; g < length; g++) {
    const column = [];
    for (const s of series) if (Number.isFinite(s[g])) column.push(s[g]);
    const n = column.length;
    out.n[g] = n;
    if (n === 0) continue;
    out.mean[g] = mean(column);
    if (n < 2) continue;
    let idx = draws.get(n);
    if (!idx) draws.set(n, (idx = resampleIndices(n, resamples, seed)));
    for (let r = 0; r < resamples; r++) {
      let sum = 0;
      for (let j = 0; j < n; j++) sum += column[idx[r * n + j]];
      statistics[r] = sum / n;
    }
    [out.lo[g], out.hi[g]] = interval(statistics, confidence);
  }
  return out;
}

// ---- reciprocity survival ----------------------------------------------------------------------------

/** The first generation of the window: the last `fraction` of `generations` (at least one generation) counts. */
export function windowStart(generations, fraction) {
  return generations - Math.max(1, Math.min(generations, Math.ceil(fraction * generations - 1e-9)));
}

/** What a neutral population would have: every strategy at the same share. */
export const neutralShare = (strategies) => 1 / strategies;

// ---- the prediction ----------------------------------------------------------------------------------

/**
 * The continuation probability w from partnerships: of the exchanges whose outcome is known, the fraction that were
 * followed by another with the same partner. An exchange is followed by another in a partnership that has one more,
 * and not followed in a partnership that ended before the generation did; a partnership that was still going at the
 * generation's end says nothing about its last exchange (it is censored), so that one is left out. This is the
 * maximum-likelihood estimate of a geometric distribution that is cut off at random.
 */
export function continuation({ continuations, terminations }) {
  const trials = continuations + terminations;
  return trials > 0 ? continuations / trials : null;
}

/** The value of w above which cooperating pays more than betraying: w >= 1 - (b - c) / (b + g M). */
export function threshold({ benefit, cost, killerGain, meanMass }) {
  return 1 - (benefit - cost) / (benefit + killerGain * meanMass);
}

/** w minus the threshold: where it is zero is the predicted boundary, and where it is positive cooperation is predicted. */
export const margin = (w, limit) => (w === null || limit === null || !Number.isFinite(limit) ? null : w - limit);
