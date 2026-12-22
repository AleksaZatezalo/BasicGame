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

// The same few sizes come up over and over (a cell has this many seeds, a column of a chart this many runs), and the
// draws for a size never change: they are kept, as many as fit in a budget of indices (32 MB), the longest unused first.
const DRAW_BUDGET = 2 ** 23;
const draws = new Map();
let kept = 0;
function indicesFor(n, resamples, seed) {
  const key = `${n}:${resamples}:${seed}`;
  let out = draws.get(key);
  if (out) {
    draws.delete(key); // so that the Map's order is the order of use
    draws.set(key, out);
    return out;
  }
  out = resampleIndices(n, resamples, seed);
  draws.set(key, out);
  kept += out.length;
  for (const [oldest, indices] of draws) {
    if (kept <= DRAW_BUDGET || draws.size === 1) break;
    draws.delete(oldest);
    kept -= indices.length;
  }
  return out;
}

/**
 * Put the k-th smallest (from 0) of `a[lo..hi]` at index k, with nothing larger before it and nothing smaller after
 * it (quickselect: the rest of the range is only partly in order). `k` must be inside the range.
 */
function select(a, lo, hi, k) {
  while (lo < hi) {
    // the median of three as the pivot
    const mid = (lo + hi) >> 1;
    let t;
    if (a[mid] < a[lo]) (t = a[mid]), (a[mid] = a[lo]), (a[lo] = t);
    if (a[hi] < a[lo]) (t = a[hi]), (a[hi] = a[lo]), (a[lo] = t);
    if (a[hi] < a[mid]) (t = a[hi]), (a[hi] = a[mid]), (a[mid] = t);
    const pivot = a[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return;
  }
}

/**
 * The quantiles `qs` (ascending) of the first `n` entries of `a`, as `quantile` takes them from a sorted array, without
 * sorting all of it: only the (at most two for each) values that a quantile interpolates between are picked out.
 */
function quantilesOf(a, n, qs) {
  const wanted = [];
  for (const q of qs) {
    const at = q * (n - 1);
    wanted.push({ at, lo: Math.floor(at), hi: Math.ceil(at) });
  }
  let from = 0; // everything before this index is smaller than what is still to find
  for (const w of wanted) {
    for (const k of w.lo === w.hi ? [w.lo] : [w.lo, w.hi]) {
      if (k >= from) {
        select(a, from, n - 1, k);
        from = k;
      }
    }
  }
  return wanted.map((w) => a[w.lo] + (a[w.hi] - a[w.lo]) * (w.at - w.lo));
}

/** [lo, hi] holding `confidence` of the finite statistics (percentiles); [null, null] if there are none. */
function interval(statistics, confidence) {
  const finite = new Float64Array(statistics.length);
  let n = 0;
  for (let i = 0; i < statistics.length; i++) if (Number.isFinite(statistics[i])) finite[n++] = statistics[i];
  if (n === 0) return [null, null];
  const alpha = (1 - confidence) / 2;
  return quantilesOf(finite, n, [alpha, 1 - alpha]);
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
  const idx = indicesFor(n, resamples, seed);
  const picked = new Array(n);
  const statistics = new Array(resamples);
  for (let r = 0; r < resamples; r++) {
    for (let j = 0; j < n; j++) picked[j] = items[idx[r * n + j]];
    statistics[r] = statistic(picked);
  }
  const [lo, hi] = interval(statistics, confidence);
  return { value, lo, hi, n };
}

/** `bootstrap` of the mean of numbers: the same numbers, a good deal faster. */
export function bootstrapMean(values, { resamples, confidence, seed }) {
  const n = values.length;
  if (n === 0) return { value: null, lo: null, hi: null, n };
  const value = mean(values);
  if (n < 2) return { value, lo: null, hi: null, n };
  const idx = indicesFor(n, resamples, seed);
  const x = Float64Array.from(values);
  const statistics = new Float64Array(resamples);
  for (let r = 0, k = 0; r < resamples; r++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += x[idx[k++]];
    statistics[r] = sum / n;
  }
  const [lo, hi] = interval(statistics, confidence);
  return { value, lo, hi, n };
}

/**
 * `bootstrap` of w over runs that each hold `continuations` and `terminations`: the statistic is the continuation
 * probability of the pooled counts, as `continuation` makes it. A resample with no exchange at all has none, and is left out.
 */
export function bootstrapContinuation(runs, { resamples, confidence, seed }) {
  const n = runs.length;
  const total = (list) => continuation({ continuations: list.reduce((a, r) => a + r.continuations, 0), terminations: list.reduce((a, r) => a + r.terminations, 0) });
  if (n === 0) return { value: null, lo: null, hi: null, n };
  const value = total(runs);
  if (n < 2) return { value, lo: null, hi: null, n };
  const idx = indicesFor(n, resamples, seed);
  const kept = Float64Array.from(runs, (r) => r.continuations);
  const ended = Float64Array.from(runs, (r) => r.terminations);
  const statistics = new Float64Array(resamples);
  for (let r = 0, k = 0; r < resamples; r++) {
    let c = 0;
    let t = 0;
    for (let j = 0; j < n; j++, k++) {
      c += kept[idx[k]];
      t += ended[idx[k]];
    }
    statistics[r] = c + t > 0 ? c / (c + t) : NaN;
  }
  const [lo, hi] = interval(statistics, confidence);
  return { value, lo, hi, n };
}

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
  const statistics = new Float64Array(resamples);
  const column = new Float64Array(series.length);
  for (let g = 0; g < length; g++) {
    let n = 0;
    for (const s of series) if (Number.isFinite(s[g])) column[n++] = s[g];
    out.n[g] = n;
    if (n === 0) continue;
    out.mean[g] = mean(column.subarray(0, n));
    if (n < 2) continue;
    const idx = indicesFor(n, resamples, seed);
    for (let r = 0, k = 0; r < resamples; r++) {
      let sum = 0;
      for (let j = 0; j < n; j++) sum += column[idx[k++]];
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
