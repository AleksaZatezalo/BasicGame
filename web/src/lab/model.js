import { niceDomain } from './scales.js';

// What the map shows, worked out from what the server sent. No drawing here.

const same = (a, b) => (a === null || a === undefined ? b === null || b === undefined : a === b);
const upward = (xs) => [...xs].sort((a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b)); // "never" (null) is the longest

/** The two axes of a sweep and a cell for each position on them. */
export function layout(sweep, cells) {
  const columns = upward(sweep.killGains); // how much a killer gains: left to right
  const rows = upward(sweep.meanPartnerships); // how long partnerships last: bottom to top
  const at = columns.map(() => rows.map(() => null));
  for (const cell of cells) {
    const i = columns.findIndex((g) => g === cell.killerGain);
    const j = rows.findIndex((m) => same(m, cell.meanPartnership));
    if (i >= 0 && j >= 0) at[i][j] = cell;
  }
  return { columns, rows, at };
}

export const metricOf = (cell, id) => cell?.metrics?.[id] ?? null;

/** Is there anything of this cell yet, is all of it there, or only some. */
export function stateOf(cell) {
  if (!cell || cell.progress.generations === 0) return 'empty';
  return cell.complete ? 'complete' : 'incomplete';
}

/**
 * The colours of the map need a range. A measure that is a share has a fixed one (0 to 1) wherever the data lies;
 * the others take the range of what there is, rounded outwards.
 */
export function colorDomain(metric, values) {
  if (metric.scale) return { domain: metric.scale, fixed: true };
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (lo > hi) return { domain: [0, 1], fixed: false };
  return { domain: niceDomain(lo, hi), fixed: false };
}

/** The map as numbers: `values[j][i]` is the measure at killer gain i and partnership length j (null if unknown). */
export function grid(sweep, cells, metric) {
  const { columns, rows, at } = layout(sweep, cells);
  const values = rows.map((_, j) => columns.map((__, i) => metricOf(at[i][j], metric.id)?.value ?? null));
  const margins = rows.map((_, j) => columns.map((__, i) => at[i][j]?.margin ?? null));
  const { domain, fixed } = colorDomain(metric, values.flat());
  return { columns, rows, at, values, margins, domain, fixed };
}

/** A position along the colour scale, 0 to 1. */
export const position = ([a, b], v) => (b === a ? 0.5 : Math.min(1, Math.max(0, (v - a) / (b - a))));

/** What the line of "w minus the threshold is zero" can say about this map. */
export function boundarySummary(margins) {
  const known = margins.flat().filter((m) => m !== null && Number.isFinite(m));
  if (known.length === 0) return 'none';
  if (known.every((m) => m > 0)) return 'above';
  if (known.every((m) => m < 0)) return 'below';
  return 'crosses';
}

// ---- the measures, in the order and with the names the page gives them ---------------------------------------

/**
 * The page offers the two roles' shares first (the reciprocator's is what the map is about), then the rates and the
 * fitness, then whatever else the server sent.
 */
export function orderMetrics(metrics, sweep) {
  const name = (role) => sweep.strategies[sweep.roles[role]];
  const first = [`share:${name('reciprocator')}`, `share:${name('betrayer')}`, 'gift_rate', 'betrayal_rate', 'mean_fitness'];
  const head = first.map((id) => metrics.find((m) => m.id === id)).filter(Boolean);
  return [...head, ...metrics.filter((m) => !head.includes(m))];
}

/** The name the page gives a measure: the reciprocator's share is the survival of reciprocity. */
export function metricTitle(metric, sweep) {
  const reciprocator = sweep.strategies[sweep.roles.reciprocator];
  return metric.id === `share:${reciprocator}` ? `Reciprocity survival (${metric.label})` : metric.label;
}

/** The measure to show when none is asked for: the reciprocator's share. */
export function defaultMetric(metrics, sweep) {
  return orderMetrics(metrics, sweep)[0] ?? null;
}

// ---- tables to download ------------------------------------------------------------------------------

const quote = (v) => {
  if (v === null || v === undefined) return '';
  const text = String(v);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** Rows of values as CSV text. The first row is the header. */
export const toCsv = (rows) => rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n';

/**
 * The map's numbers, a row for each cell: every measure with its interval (the unit in the heading), then what the
 * prediction is made of. A missing number is an empty field.
 */
export function mapRows(sweep, cells, metrics) {
  const header = [
    'sweep', 'cell', 'killer_gain', 'mean_partnership_seconds', 'seeds_complete', 'seeds_planned', 'cell_complete', 'generations_stored', 'generations_planned',
    ...metrics.flatMap((m) => [`${m.id} [${m.unit}]`, `${m.id} ci_low`, `${m.id} ci_high`]),
    'w', 'w_ci_low', 'w_ci_high', 'w_continuations', 'w_terminations', 'w_censored', 'mean_partner_mass', 'threshold', 'w_minus_threshold',
  ];
  const rows = cells.map((c) => [
    sweep.name, c.cell, c.killerGain, c.meanPartnership === null ? 'never' : c.meanPartnership, c.seeds, c.progress.runs, c.complete, c.progress.generations, c.progress.planned,
    ...metrics.flatMap((m) => {
      const v = metricOf(c, m.id);
      return [v?.value, v?.lo, v?.hi];
    }),
    c.w.value, c.w.lo, c.w.hi, c.w.continuations, c.w.terminations, c.w.censored, c.meanMass, c.threshold, c.margin,
  ]);
  return [header, ...rows];
}

/** A chart's series as a table: a row per generation, and for each series its mean, its interval and how many runs it is made from. */
export function seriesRows(xLabel, series) {
  const length = series.reduce((m, s) => Math.max(m, s.mean.length), 0);
  const header = [xLabel, ...series.flatMap((s) => [`${s.label} mean`, `${s.label} ci_low`, `${s.label} ci_high`, `${s.label} runs`])];
  const rows = Array.from({ length }, (_, g) => [g, ...series.flatMap((s) => [s.mean[g], s.lo[g], s.hi[g], s.n?.[g]])]);
  return [header, ...rows];
}

/** A set of bars as a table: a row for each bar, a column for each part of it. */
export function barRows(bars) {
  const keys = bars.length > 0 ? bars[0].segments.map((s) => s.label) : [];
  return [['', ...keys], ...bars.map((b) => [b.label, ...b.segments.map((s) => s.value)])];
}
