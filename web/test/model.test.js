import test from 'node:test';
import assert from 'node:assert/strict';
import { barRows, boundarySummary, colorDomain, defaultMetric, grid, layout, mapRows, metricTitle, orderMetrics, position, seriesRows, stateOf, toCsv } from '../src/lab/model.js';

const STRATEGIES = ['ALLC', 'ALLD', 'TFT', 'BETRAYER'];
const sweep = { name: 'smoke', killGains: [1, 0], meanPartnerships: [240, 15, null], strategies: STRATEGIES, roles: { reciprocator: 2, betrayer: 3 } };

const metrics = [
  { id: 'share:ALLC', label: 'ALLC share', unit: 'share of the population', scale: [0, 1], baseline: 0.25 },
  { id: 'share:ALLD', label: 'ALLD share', unit: 'share of the population', scale: [0, 1], baseline: 0.25 },
  { id: 'share:TFT', label: 'TFT share', unit: 'share of the population', scale: [0, 1], baseline: 0.25 },
  { id: 'share:BETRAYER', label: 'BETRAYER share', unit: 'share of the population', scale: [0, 1], baseline: 0.25 },
  { id: 'gift_rate', label: 'Gift rate', unit: 'gifts given per player-minute', scale: null },
  { id: 'betrayal_rate', label: 'Betrayal rate', unit: 'partners eaten per player-minute', scale: null },
  { id: 'mean_fitness', label: 'Mean fitness', unit: 'mass, averaged over a generation', scale: null },
  { id: 'gift_income_share', label: 'Gift income share', unit: 'share of all mass gained', scale: [0, 1] },
];

const cell = (n, killerGain, meanPartnership, over = {}) => ({
  cell: n,
  killerGain,
  meanPartnership,
  progress: { runs: 3, complete: 3, generations: 12, planned: 12 },
  complete: true,
  seeds: 3,
  metrics: { 'share:TFT': { value: 0.1 * (n + 1), lo: 0.05 * (n + 1), hi: 0.2 * (n + 1), n: 3 }, gift_rate: { value: 2 * n + 1, lo: null, hi: null, n: 3 } },
  w: { value: 0.5, lo: 0.4, hi: 0.6, continuations: 10, terminations: 10, censored: 2 },
  meanMass: 300,
  threshold: 0.4,
  margin: n % 2 === 0 ? 0.1 : -0.1,
  ...over,
});
// the plan's order: gains 1 then 0 (as given), each with partnerships 240, 15, never
const cells = [cell(0, 1, 240), cell(1, 1, 15), cell(2, 1, null), cell(3, 0, 240), cell(4, 0, 15), cell(5, 0, null)];

test('the axes run upward whatever order the plan gave them, with "never" the longest', () => {
  const { columns, rows, at } = layout(sweep, cells);
  assert.deepEqual(columns, [0, 1]);
  assert.deepEqual(rows, [15, 240, null]);
  assert.equal(at[1][0].cell, 1, 'gain 1, 15 s');
  assert.equal(at[0][1].cell, 3, 'gain 0, 240 s');
  assert.equal(at[0][2].cell, 5, 'gain 0, never');
  assert.equal(at.flat().filter(Boolean).length, 6);
});

test('a position of the plan that has no cell yet is empty', () => {
  const { at } = layout(sweep, cells.slice(0, 3));
  assert.equal(at[0][0], null);
  assert.equal(at[1][0].cell, 1);
});

test('the map: values at each position, and a fixed 0-1 scale for a share', () => {
  const g = grid(sweep, cells, metrics[2]);
  assert.deepEqual(g.domain, [0, 1]);
  assert.equal(g.fixed, true);
  assert.deepEqual(g.values[0], [0.5, 0.2], 'row for 15 s: gain 0 (cell 4), gain 1 (cell 1)');
  assert.deepEqual(g.margins[0], [0.1, -0.1]);
  const shares = grid(sweep, cells.slice(0, 2), metrics[2]);
  assert.deepEqual(shares.domain, [0, 1], 'the scale does not follow the data');
});

test('the map of a measure that has no fixed scale follows its numbers, rounded outwards', () => {
  const g = grid(sweep, cells, metrics[4]);
  assert.equal(g.fixed, false);
  assert.deepEqual(g.domain, [0, 12]);
  assert.deepEqual(colorDomain(metrics[4], []), { domain: [0, 1], fixed: false });
  assert.deepEqual(colorDomain(metrics[4], [null, NaN]), { domain: [0, 1], fixed: false });
  assert.deepEqual(colorDomain(metrics[2], [0.4]).domain, [0, 1]);
});

test('a cell with nothing measured has no value, and says it is empty; one that is not finished says it is incomplete', () => {
  const none = cell(9, 0, 15, { progress: { runs: 3, complete: 0, generations: 0, planned: 12 }, complete: false, seeds: 0, metrics: {} });
  const partial = cell(9, 0, 15, { progress: { runs: 3, complete: 1, generations: 6, planned: 12 }, complete: false, seeds: 1 });
  assert.equal(stateOf(none), 'empty');
  assert.equal(stateOf(partial), 'incomplete');
  assert.equal(stateOf(cell(1, 1, 15)), 'complete');
  assert.equal(stateOf(null), 'empty');
  const g = grid(sweep, [none], metrics[2]);
  assert.equal(g.values.flat().filter((v) => v !== null).length, 0);
});

test('a position on the colour scale', () => {
  assert.equal(position([0, 1], 0.25), 0.25);
  assert.equal(position([0, 1], 4), 1);
  assert.equal(position([0, 1], -4), 0);
  assert.equal(position([5, 5], 5), 0.5);
});

test('what the boundary line can say about the map', () => {
  assert.equal(boundarySummary([[null, null]]), 'none');
  assert.equal(boundarySummary([[0.1, 0.2], [null, 0.3]]), 'above');
  assert.equal(boundarySummary([[-0.1, -0.2]]), 'below');
  assert.equal(boundarySummary([[0.1, -0.2]]), 'crosses');
  assert.equal(boundarySummary([]), 'none');
});

test('the measures are offered with the roles first: the reciprocator’s share, the betrayer’s, the rates, the fitness, then the rest', () => {
  const shuffled = [...metrics].reverse();
  const ordered = orderMetrics(shuffled, sweep).map((m) => m.id);
  assert.deepEqual(ordered.slice(0, 5), ['share:TFT', 'share:BETRAYER', 'gift_rate', 'betrayal_rate', 'mean_fitness']);
  assert.deepEqual(new Set(ordered), new Set(metrics.map((m) => m.id)));
  assert.equal(ordered.length, metrics.length);
  assert.equal(defaultMetric(shuffled, sweep).id, 'share:TFT');
  assert.equal(defaultMetric([], sweep), null);
});

test('a measure the server did not send is not offered', () => {
  const some = metrics.filter((m) => m.id !== 'betrayal_rate');
  assert.deepEqual(orderMetrics(some, sweep).slice(0, 4).map((m) => m.id), ['share:TFT', 'share:BETRAYER', 'gift_rate', 'mean_fitness']);
});

test('the reciprocator’s share is called what it measures', () => {
  assert.equal(metricTitle(metrics[2], sweep), 'Reciprocity survival (TFT share)');
  assert.equal(metricTitle(metrics[3], sweep), 'BETRAYER share');
  assert.equal(metricTitle(metrics[4], sweep), 'Gift rate');
});

test('csv: fields with commas, quotes or line breaks are quoted, and the lines end the way spreadsheets expect', () => {
  assert.equal(toCsv([['a', 'b,c', 'd"e', 'f\ng'], [1, null, undefined, 0.5]]), 'a,"b,c","d""e","f\ng"\r\n1,,,0.5\r\n');
  assert.equal(toCsv([]), '\r\n');
});

test('the map as a table: a row for every cell, every measure with its unit and interval, and the prediction', () => {
  const rows = mapRows({ name: 'smoke' }, cells.slice(0, 2), metrics);
  const [header, first, second] = rows;
  assert.equal(rows.length, 3);
  assert.equal(header.length, 9 + 3 * metrics.length + 9);
  assert.ok(header.includes('share:TFT [share of the population]'));
  assert.ok(header.includes('gift_rate [gifts given per player-minute]'));
  assert.deepEqual(header.slice(0, 9), ['sweep', 'cell', 'killer_gain', 'mean_partnership_seconds', 'seeds_complete', 'seeds_planned', 'cell_complete', 'generations_stored', 'generations_planned']);
  for (const row of [first, second]) assert.equal(row.length, header.length);
  const at = (row, name) => row[header.indexOf(name)];
  assert.equal(at(first, 'share:TFT [share of the population]'), 0.1);
  assert.equal(at(first, 'share:TFT ci_low'), 0.05);
  assert.equal(at(first, 'share:ALLC ci_high'), undefined, 'a measure that was not sent is a blank');
  assert.equal(at(first, 'w_minus_threshold'), 0.1);
  assert.equal(at(second, 'w_minus_threshold'), -0.1);
  assert.equal(at(first, 'mean_partnership_seconds'), 240);
  const never = mapRows({ name: 'smoke' }, [cells[2]], metrics)[1];
  assert.equal(never[3], 'never');
});

test('a chart’s series as a table: mean, interval and runs for each, a row per generation', () => {
  const series = [
    { label: 'TFT', mean: [0.1, 0.2], lo: [0.05, null], hi: [0.15, null], n: [3, 1] },
    { label: 'ALLC', mean: [0.5], lo: [null], hi: [null], n: [3] },
  ];
  assert.deepEqual(seriesRows('generation', series), [
    ['generation', 'TFT mean', 'TFT ci_low', 'TFT ci_high', 'TFT runs', 'ALLC mean', 'ALLC ci_low', 'ALLC ci_high', 'ALLC runs'],
    [0, 0.1, 0.05, 0.15, 3, 0.5, null, null, 3],
    [1, 0.2, null, null, 1, undefined, undefined, undefined, undefined],
  ]);
  assert.deepEqual(seriesRows('generation', []), [['generation']]);
});

test('bars as a table', () => {
  const bars = [
    { label: 'ALLC', segments: [{ label: 'Foraging', value: 10 }, { label: 'Gifts', value: 4 }] },
    { label: 'TFT', segments: [{ label: 'Foraging', value: 8 }, { label: 'Gifts', value: null }] },
  ];
  assert.deepEqual(barRows(bars), [['', 'Foraging', 'Gifts'], ['ALLC', 10, 4], ['TFT', 8, null]]);
  assert.deepEqual(barRows([]), [['']]);
});
