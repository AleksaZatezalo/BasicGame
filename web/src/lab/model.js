// What the lab page does with the API's answers, apart from drawing them: which cell is which, what is in the address,
// the numbers a cell has, the text that describes it, and the rows that are exported. No DOM and no React, so tests can run it.
//
// The API sends a partnership length that never ends as the word "never" (JSON has no Infinity); everything here keeps it so.

import { formatDuration, formatMetric, formatPercent, formatSeconds, formatSigned, formatValue } from "./scale.js";
import { toCsv } from "./csv.js";

export const NEVER = "never";
export const MAX_OPEN = 2; // cells that can be shown side by side

// ---- cells and the address ----------------------------------------------------------------------------

export const cellKey = (killerGain, meanPartnership) => `${killerGain}:${meanPartnership}`;
export const keyOf = (cell) => cellKey(cell.killerGain, cell.meanPartnership);

/** A cell's two values from its key, or null if the key is not a gain of 0 or more and a length above 0 (or "never"). */
export function parseCellKey(key) {
  const [g, l, ...extra] = String(key).split(":");
  if (extra.length || g === undefined || l === undefined || g === "" || l === "") return null;
  const killerGain = Number(g);
  const meanPartnership = l === NEVER ? NEVER : Number(l);
  if (!Number.isFinite(killerGain) || killerGain < 0) return null;
  if (meanPartnership !== NEVER && !(Number.isFinite(meanPartnership) && meanPartnership > 0)) return null;
  return { killerGain, meanPartnership };
}

/** The open cells from the address: valid keys, each once, and no more than fit side by side (the latest ones). */
export function decodeOpen(text) {
  const keys = [];
  for (const part of String(text ?? "").split(",")) {
    const cell = parseCellKey(part);
    if (cell && !keys.includes(cellKey(cell.killerGain, cell.meanPartnership))) keys.push(cellKey(cell.killerGain, cell.meanPartnership));
  }
  return keys.slice(-MAX_OPEN);
}

export const encodeOpen = (keys) => keys.join(",");

/** Opening a cell puts it beside the ones already open; when there is no room the one open longest is closed. */
export function openCell(open, key, max = MAX_OPEN) {
  return open.includes(key) ? open : [...open, key].slice(-max);
}

export const closeCell = (open, key) => open.filter((k) => k !== key);

/** Keep only the open cells that exist in this sweep. */
export const existingCells = (summary, open) => open.filter((key) => summary.cells.some((c) => keyOf(c) === key));

export const findCell = (summary, key) => summary.cells.find((c) => keyOf(c) === key) ?? null;

// ---- the address --------------------------------------------------------------------------------------
// What is on the page lives in the address, so a view can be shared and the back button leaves the page:
//   ?sweep=<name or number>&metric=<id>&view=shares&cells=<gain>:<length>,<gain>:<length>&boundary=1
// The page opens on the TFT share (no metric in the address), as one metric in colour. `view=shares` is the other view: every strategy's share.

export const DEFAULT_METRIC = "tftShare";
export const METRIC_VIEW = "metric";
export const SHARES_VIEW = "shares";

/** The page's state from the address's query (anything that can `get` a parameter). Nothing is checked against a sweep yet. */
export function readLabState(params) {
  return {
    sweep: params.get("sweep") || null,
    metric: params.get("metric") || null,
    view: params.get("view") === SHARES_VIEW ? SHARES_VIEW : METRIC_VIEW,
    cells: decodeOpen(params.get("cells")),
    boundary: params.get("boundary") === "1",
  };
}

/** The query for a state, as text: with the colons and commas of the cells left as they are, since they read better and are allowed. */
export function labSearch({ sweep, metric, view = METRIC_VIEW, cells = [], boundary = false }) {
  const parts = [];
  if (sweep !== null && sweep !== undefined && sweep !== "") parts.push(`sweep=${encodeURIComponent(sweep)}`);
  if (metric && metric !== DEFAULT_METRIC) parts.push(`metric=${encodeURIComponent(metric)}`);
  if (view === SHARES_VIEW) parts.push(`view=${SHARES_VIEW}`);
  if (cells.length) parts.push(`cells=${encodeOpen(cells)}`);
  if (boundary) parts.push("boundary=1");
  return parts.length ? `?${parts.join("&")}` : "";
}

/** How a sweep is named in the address: by name, unless that is all digits, which the server would take for a number. */
export const sweepRef = (sweep) => (/^\d+$/.test(sweep.name) ? sweep.id : sweep.name);

/** The sweep an address asks for: by name or by number; the newest when it asks for none; null when there is no such sweep. */
export function pickSweep(sweeps, wanted) {
  if (wanted === null || wanted === undefined || wanted === "") return sweeps[0] ?? null;
  return sweeps.find((s) => s.name === wanted) ?? sweeps.find((s) => String(s.id) === String(wanted)) ?? null;
}

/** The metric asked for if the sweep has it, else the default one, else the first it has. */
export function chooseMetric(summary, wanted) {
  const ids = Object.keys(summary?.metrics ?? {});
  return ids.includes(wanted) ? wanted : ids.includes(DEFAULT_METRIC) ? DEFAULT_METRIC : (ids[0] ?? DEFAULT_METRIC);
}

// ---- following a sweep that is running ----------------------------------------------------------------

const FALLBACK_POLL_MS = 30_000; // before the server has said how often to ask

/** How long to wait before asking again: the poll interval while any sweep is running, and longer while none is. `running` says one is, whatever the list shows. */
export function pollDelayMs(list, running = false) {
  const live = list?.live;
  if (!live) return FALLBACK_POLL_MS;
  running = running || (list.sweeps ?? []).some((s) => s.progress?.active);
  return live.pollSeconds * 1000 * (running ? 1 : live.idlePollFactor);
}

/**
 * Whether the cells on show are to be fetched again. `seen` is what the progress was when they last were ({ runsDone,
 * generationsDone, at }), `progress` is the sweep's progress now. A finished run changes what a cell's headline number is
 * from, so that is at once; generations arriving change only its charts, so they wait for `detailRefreshSeconds` while the
 * sweep runs, and happen once it stops.
 */
export function refreshDue(seen, progress, now, live) {
  if (!progress) return false;
  if (!seen) return false;
  if (progress.runsDone !== seen.runsDone) return true;
  if (progress.generationsDone === seen.generationsDone) return false;
  return !progress.active || now - seen.at >= live.detailRefreshSeconds * 1000;
}

// ---- what a cell has ----------------------------------------------------------------------------------

/** The cell's headline number for a metric ({ mean, lo, hi, n }), or null while no seed of it has finished. */
export const cellValue = (cell, metric) => cell.metrics?.[metric] ?? null;

/** complete: every planned seed has finished. partial: some have, some have not. none: not one has finished. */
export function cellStatus(cell) {
  if (cell.seedsPlanned > 0 && cell.seedsDone >= cell.seedsPlanned) return "complete";
  return cell.seedsDone > 0 ? "partial" : "none";
}

/** The seeds line of a cell: how many are in the number it shows. */
export function seedsText(cell) {
  const status = cellStatus(cell);
  if (status === "complete") return `${cell.seedsDone} seeds`;
  if (status === "partial") return `${cell.seedsDone} of ${cell.seedsPlanned} seeds`;
  return cell.seedsStarted > 0 ? `none finished, ${cell.seedsStarted} started` : "not started";
}

/** The cell's w minus its threshold, or null if the theory has nothing for it. */
export const cellMargin = (cell) => cell.theory?.margin?.value ?? null;

// ---- what an interval is -----------------------------------------------------------------------------------
// A number that comes from several seeds has { lo, hi, n, kind }. Its kind says how lo and hi were made. "bootstrap" is a
// bootstrap interval, which needs enough seeds to resample. "range" is the smallest and the largest of the seeds themselves,
// which is all that fewer can give, and it is called min-max wherever it is shown. One seed has no interval.

export const RANGE_NAME = "min-max";

const percent = (stats) => Math.round((stats?.confidence ?? 0.95) * 100);

/** What to call an interval in a label. A kind that the data does not say is not given a name that claims more than that. */
export function intervalName(kind, stats) {
  if (kind === "range") return RANGE_NAME;
  if (kind === "bootstrap") return `${percent(stats)}% bootstrap interval`;
  return "interval";
}

/** Which kinds of interval these numbers ({ lo, hi, n, kind }, or nothing) have, as a Set. A number from one seed, or with no ends, has none. */
export function intervalKinds(values) {
  const kinds = new Set();
  for (const v of values) if (v && v.n > 1 && Number.isFinite(v.lo) && Number.isFinite(v.hi)) kinds.add(v.kind ?? null);
  return kinds;
}

/** The one kind that all of these have: "range", "bootstrap", null if they have no interval, and "mixed" if they differ (which the numbers of one cell do not). */
export function sharedKind(values) {
  const kinds = intervalKinds(values);
  return kinds.size === 0 ? null : kinds.size === 1 ? [...kinds][0] : "mixed";
}

/**
 * The words that say what the intervals on show are, from the kinds among them, or null if there are none. `reached` finishes
 * "where 5 or more have ...", and without `article` the phrase starts a label ("Band: ...") and not a sentence.
 */
export function intervalClause(kinds, stats, { reached = "finished", article = true } = {}) {
  const least = stats?.minBootstrapSeeds;
  const bootstrap = `${article ? "a " : ""}${percent(stats)}% bootstrap interval over seeds`;
  const range = `${article ? "the " : ""}range of the seeds (${RANGE_NAME})`;
  const hasBootstrap = kinds.has("bootstrap");
  const hasRange = kinds.has("range");
  if (hasBootstrap && hasRange) return `${bootstrap} where ${least} or more have ${reached}, and the range of the seeds (${RANGE_NAME}) where fewer have`;
  if (hasBootstrap) return bootstrap;
  if (hasRange) return `${range}, as fewer than ${least} have ${reached}`;
  return null;
}

/** A sentence for a cell that says everything its colour and its text say, for anyone who cannot see them. */
export function describeCell(summary, cell, metric) {
  const info = summary.metrics[metric];
  const where = `Killer gain ${cell.killerGain}, partnerships last ${formatSeconds(cell.meanPartnership)}`;
  const value = cellValue(cell, metric);
  const seeds = seedsText(cell);
  if (!value) return `${where}: no seed has finished (${seeds}).`;
  const interval = value.n > 1 ? `, ${intervalName(value.kind, summary.stats)} ${formatMetric(info, value.lo)} to ${formatMetric(info, value.hi)}` : "";
  const status = cellStatus(cell) === "complete" ? "" : ", not complete";
  const margin = cellMargin(cell);
  return `${where}: ${info.label} ${formatMetric(info, value.mean)}${interval}, from ${seeds}${status}${margin === null ? "" : `. w minus its threshold ${formatSigned(margin)}`}.`;
}

/** The cell's share of each strategy ({ mean, lo, hi, n, kind } or null), in the order of the sweep's strategies. */
export const cellShares = (summary, cell) => summary.sweep.strategies.map((name) => ({ name, share: cell.tailShares?.[name] ?? null }));

/** A sentence for a cell in the view of every strategy's share: each share, and what its bands cannot say, for anyone who cannot see them. */
export function describeShares(summary, cell) {
  const where = `Killer gain ${cell.killerGain}, partnerships last ${formatSeconds(cell.meanPartnership)}`;
  const seeds = seedsText(cell);
  const shares = cellShares(summary, cell);
  if (shares.every((s) => s.share === null)) return `${where}: no seed has finished (${seeds}).`;
  const list = shares.map(({ name, share }) => `${name} ${share === null ? "\u2013" : formatValue(share.mean, 3)}`).join(", ");
  const status = cellStatus(cell) === "complete" ? "" : ", not complete";
  const margin = cellMargin(cell);
  return `${where}: share of the population, ${list}, from ${seeds}${status}${margin === null ? "" : `. w minus its threshold ${formatSigned(margin)}`}.`;
}

/** What a cell's charts are made from: how many of its seeds have finished, are still running, and have not started. */
export function describeSeeds(detail) {
  const seeds = detail.seeds ?? [];
  const done = seeds.filter((s) => s.done).length;
  const running = seeds.filter((s) => !s.done && s.completed > 0).length;
  const waiting = seeds.length - done - running;
  return [`${done} of ${seeds.length} seeds finished`, running ? `${running} still running` : null, waiting ? `${waiting} not started` : null].filter(Boolean).join(", ");
}

/** True once any generation of the cell has been stored, and so there is something to draw. */
export const hasHistory = (detail) => (detail.seeds ?? []).some((s) => s.completed > 0);

/**
 * What the prediction uses for a cell, one row for each quantity, with what each is: the continuation probability w, the
 * partners' mass M, the threshold w is compared with, and w minus it. These say what the numbers are, not what they show.
 */
export function theoryRows(detail) {
  const t = detail.theory;
  if (!t) return [];
  const { benefit, cost } = detail.sweep.rules;
  const g = detail.cell.killerGain;
  const interval = (v) => ({ value: v?.value ?? null, lo: v?.lo ?? null, hi: v?.hi ?? null, n: v?.n ?? null, kind: v?.kind ?? null });
  return [
    { id: "w", symbol: "w", name: "Continuation probability", meaning: "the chance that another exchange of gifts follows an exchange, estimated from the partnerships that no BETRAYER was in, those cut off by the end of a generation allowed for", digits: 3, ...interval(t.w) },
    { id: "M", symbol: "M", name: "Partner mass", meaning: "the mean mass of the two partners at an exchange", digits: 0, value: t.partnerMass ?? null, lo: null, hi: null, n: null, kind: null },
    { id: "threshold", symbol: "1 \u2212 (b \u2212 c) / (b + g\u00b7M)", name: "Threshold", meaning: `with the gift's benefit b = ${benefit} and cost c = ${cost}, and the killer gain g = ${g}`, digits: 3, value: t.threshold ?? null, lo: null, hi: null, n: null, kind: null },
    { id: "margin", symbol: "w \u2212 threshold", name: "Margin", meaning: "zero on the predicted boundary", digits: 3, ...interval(t.margin) },
  ];
}

// ---- progress -----------------------------------------------------------------------------------------

/** One line about a sweep's progress. */
export function progressText(p) {
  if (!p || p.runs === 0) return "No runs yet.";
  const parts = [
    `${p.runsDone} of ${p.runs} runs finished`,
    `${p.generationsDone.toLocaleString("en-US")} of ${p.generationsTotal.toLocaleString("en-US")} generations (${formatPercent(p.generationsTotal ? p.generationsDone / p.generationsTotal : 0)})`,
  ];
  if (p.complete) parts.push("complete");
  else if (p.active) {
    if (p.generationsPerMinute) parts.push(`${p.generationsPerMinute.toFixed(1)} generations per minute`);
    if (p.secondsRemaining) parts.push(`about ${formatDuration(p.secondsRemaining)} to go`);
  } else parts.push("not running");
  return parts.join(" · ");
}

export const progressState = (p) => (!p || p.runs === 0 ? "empty" : p.complete ? "complete" : p.active ? "running" : "stopped");

// ---- tables and exports -------------------------------------------------------------------------------
// Each chart has a table of the numbers it is drawn from: shown under it as text, and downloaded as CSV. A table is
// { columns: [{ key, label, digits }], rows }; `digits` is for showing it ("raw" is the value as it is), a CSV has every digit.

const tableCsv = ({ columns, rows }) => toCsv(columns, rows);

/** A value as it is shown in a table: a missing one as a dash, a length that never ends as the word. */
export function formatCell(value, column = {}) {
  if (value === null || value === undefined || Number.isNaN(value)) return "\u2013";
  if (value === Infinity || value === NEVER) return NEVER;
  if (typeof value !== "number") return String(value);
  return column.digits === "raw" ? String(value) : formatValue(value, column.digits ?? null);
}

/** What a table says the lo and hi beside some numbers are: their kind's name, "mixed" if they differ, nothing if there is no interval. */
function intervalCell(values, stats) {
  const kind = sharedKind(values);
  return kind === null ? null : kind === "mixed" ? "mixed" : intervalName(kind, stats);
}

const part = (name, v) => ({ [name]: v?.mean ?? v?.value ?? null, [`${name}Lo`]: v?.lo ?? null, [`${name}Hi`]: v?.hi ?? null });
const withInterval = (key, label = key, digits) => [{ key, label, digits }, { key: `${key}Lo`, label: `${label}Lo`, digits }, { key: `${key}Hi`, label: `${label}Hi`, digits }];

/**
 * Every cell of the grid, with its seeds, its metrics and their intervals and the theory's numbers. `only` names the one metric
 * to include (the table under the heatmap shows the one on show); without it, all of them (the CSV).
 */
export function heatmapTable(summary, only = null) {
  const metrics = only ? [only] : Object.keys(summary.metrics);
  const strategies = only ? [] : summary.sweep.strategies; // the full export has every strategy's share too
  const digitsOf = (m) => (summary.metrics[m]?.scale ? 3 : null);
  const columns = [
    { key: "killerGain", label: "killerGain", digits: "raw" },
    { key: "meanPartnershipSeconds", label: "meanPartnershipSeconds", digits: "raw" },
    { key: "seedsDone", label: "seedsFinished", digits: "raw" },
    { key: "seedsPlanned", label: "seedsPlanned", digits: "raw" },
    { key: "interval", label: "interval" },
    ...metrics.flatMap((m) => withInterval(m, m, digitsOf(m))),
    ...strategies.flatMap((n) => withInterval(`share${n}`, `share${n}`, 3)),
    ...withInterval("w", "w", 3),
    { key: "threshold", label: "threshold", digits: 3 },
    ...withInterval("margin", "margin", 3),
    { key: "partnerMass", label: "partnerMass", digits: 0 },
    { key: "partnerships", label: "partnershipsWithoutBetrayer", digits: "raw" },
  ];
  const rows = summary.cells.map((c) => ({
    killerGain: c.killerGain,
    meanPartnershipSeconds: c.meanPartnership === NEVER ? Infinity : c.meanPartnership,
    seedsDone: c.seedsDone,
    seedsPlanned: c.seedsPlanned,
    interval: intervalCell([...metrics.map((m) => c.metrics[m]), ...strategies.map((n) => c.tailShares?.[n]), c.theory?.w, c.theory?.margin], summary.stats),
    ...Object.assign({}, ...metrics.map((m) => part(m, c.metrics[m]))),
    ...Object.assign({}, ...strategies.map((n) => part(`share${n}`, c.tailShares?.[n]))),
    ...part("w", c.theory?.w),
    ...part("margin", c.theory?.margin),
    partnerMass: c.theory?.partnerMass ?? null,
    threshold: c.theory?.threshold ?? null,
    partnerships: c.theory?.partnerships ?? null,
  }));
  return { columns, rows };
}
export const heatmapCsv = (summary) => tableCsv(heatmapTable(summary));

/** The grid in the view of every strategy's share: each cell with the share of each strategy and its interval. */
export function sharesGridTable(summary) {
  const strategies = summary.sweep.strategies;
  const columns = [
    { key: "killerGain", label: "killerGain", digits: "raw" },
    { key: "meanPartnershipSeconds", label: "meanPartnershipSeconds", digits: "raw" },
    { key: "seedsDone", label: "seedsFinished", digits: "raw" },
    { key: "seedsPlanned", label: "seedsPlanned", digits: "raw" },
    { key: "interval", label: "interval" },
    ...strategies.flatMap((n) => withInterval(`share${n}`, `share${n}`, 3)),
  ];
  const rows = summary.cells.map((c) => ({
    killerGain: c.killerGain,
    meanPartnershipSeconds: c.meanPartnership === NEVER ? Infinity : c.meanPartnership,
    seedsDone: c.seedsDone,
    seedsPlanned: c.seedsPlanned,
    interval: intervalCell(strategies.map((n) => c.tailShares?.[n]), summary.stats),
    ...Object.assign({}, ...strategies.map((n) => part(`share${n}`, c.tailShares?.[n]))),
  }));
  return { columns, rows };
}

/** The shares chart's data: for each generation and strategy the mean, its interval, the seeds it is from, and each seed's own value. */
export function sharesTable(detail) {
  const seeds = detail.seeds.map((s) => s.seed);
  const columns = [
    { key: "generation", label: "generation", digits: "raw" },
    { key: "strategy", label: "strategy" },
    { key: "mean", label: "mean", digits: 3 },
    { key: "lo", label: "lo", digits: 3 },
    { key: "hi", label: "hi", digits: 3 },
    { key: "interval", label: "interval" },
    { key: "seeds", label: "seeds", digits: "raw" },
    ...seeds.map((s) => ({ key: `seed${s}`, label: `seed${s}`, digits: 3 })),
  ];
  const rows = [];
  for (const strategy of detail.shares) {
    for (const p of strategy.series) {
      const row = { generation: p.generation, strategy: strategy.name, mean: p.mean, lo: p.lo, hi: p.hi, interval: intervalCell([p], detail.stats), seeds: p.n };
      for (const s of strategy.perSeed) row[`seed${s.seed}`] = s.values[p.generation] ?? null;
      rows.push(row);
    }
  }
  return { columns, rows };
}
export const sharesCsv = (detail) => tableCsv(sharesTable(detail));

export const giftShareTable = (detail) => ({
  columns: [{ key: "generation", label: "generation", digits: "raw" }, { key: "mean", label: "giftShareOfIncome", digits: 3 }, { key: "lo", label: "lo", digits: 3 }, { key: "hi", label: "hi", digits: 3 }, { key: "interval", label: "interval" }, { key: "n", label: "seeds", digits: "raw" }],
  rows: detail.giftShare.map((p) => ({ generation: p.generation, mean: p.mean, lo: p.lo, hi: p.hi, interval: intervalCell([p], detail.stats), n: p.n })),
});
export const giftShareCsv = (detail) => tableCsv(giftShareTable(detail));

export const endingsTable = (detail) => ({
  columns: [
    { key: "reason", label: "reason" },
    { key: "n", label: "partnerships", digits: "raw" },
    { key: "share", label: "share", digits: 3 },
    { key: "withoutBetrayer", label: "withoutBetrayer", digits: "raw" },
    { key: "withBetrayer", label: "withBetrayer", digits: "raw" },
  ],
  rows: detail.endings,
});
export const endingsCsv = (detail) => tableCsv(endingsTable(detail));

/** The rows of the length comparison, which the chart and the CSV are both made from. */
export function lengthRows(detail) {
  const l = detail.length;
  const finite = (x) => typeof x === "number" && Number.isFinite(x);
  const rows = [];
  if (finite(l.configured)) {
    rows.push({ id: "configured", label: "Configured mean (the control)", value: l.configured, lo: null, hi: null, reference: true });
    rows.push({ id: "expected", label: "Expected from separations alone (half of it: either partner's separation ends a pair)", value: l.expectedFromSeparation, lo: null, hi: null, reference: true });
  }
  const measured = (id, label, v) => v && rows.push({ id, label, value: v.value, lo: v.lo, hi: v.hi, n: v.n, kind: v.kind, reference: false });
  measured("measured", "Measured, all partnerships (cut-off ones allowed for)", l.measured);
  measured("withoutBetrayer", "Measured, partnerships with no BETRAYER", l.measuredWithoutBetrayer);
  measured("separation", "Time at risk per separation", l.measuredFromSeparation);
  if (finite(l.endedMean)) rows.push({ id: "endedMean", label: "Mean of those that ended (cut-off ones left out)", value: l.endedMean, lo: null, hi: null, reference: false });
  return rows;
}

export const lengthTable = (detail) => ({
  columns: [{ key: "label", label: "measure" }, { key: "value", label: "seconds", digits: 1 }, { key: "lo", label: "lo", digits: 1 }, { key: "hi", label: "hi", digits: 1 }, { key: "interval", label: "interval" }],
  rows: lengthRows(detail).map((r) => ({ ...r, interval: intervalCell([r], detail.stats) })),
});
export const lengthCsv = (detail) => tableCsv(lengthTable(detail));

export const incomeTable = (detail) => ({
  columns: [
    { key: "name", label: "strategy" },
    { key: "foodPerMinute", label: "foragingPerPlayerMinute", digits: 1 },
    { key: "giftPerMinute", label: "giftsPerPlayerMinute", digits: 1 },
    { key: "killPerMinute", label: "killsPerPlayerMinute", digits: 1 },
    { key: "giftShare", label: "giftShareOfIncome", digits: 3 },
    { key: "playerMinutes", label: "playerMinutes", digits: 0 },
  ],
  rows: detail.income,
});
export const incomeCsv = (detail) => tableCsv(incomeTable(detail));

export { tableCsv };

/** A file name for something exported: lowercase letters, digits and hyphens. */
export const fileName = (...parts) =>
  parts
    .map((p) => String(p).toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean)
    .join("-");
