// Cells of several sweeps side by side, seed by seed: what `lab compare` writes. Pure, apart from reading the results file.
//
// Every sweep's seeds are 1 to N and a seed fixes the food, the placement and the reproduction streams, so the same seed in two cells
// is a matched pair, and the difference between the cells is taken within each seed before it is averaged.

import { EXPERIMENT } from "@arena/shared";
import { seedOutcomes } from "./aggregate.js";
import { bootstrapMean, rngFor } from "./stats.js";

// What is measured in every cell. With killing off BETRAYER behaves exactly as TFT does, so the two together are shown beside TFT alone.
export const OUTCOMES = {
  tft: { label: "TFT share", names: ["TFT"] },
  reciprocators: { label: "TFT + BETRAYER share", names: ["TFT", "BETRAYER"] },
};

const sharesText = (shares) => shares.map((s) => `${s.name}=${Number((100 * s.share).toFixed(1))}`).join(" ");
const lengthText = (seconds) => (seconds === Infinity ? "never" : `${seconds}`);
const interval = (values, key, stats) => bootstrapMean(values, { resamples: stats.bootstrapResamples, confidence: stats.confidence, minSeeds: stats.minBootstrapSeeds, rng: rngFor(key) });

/**
 * The mean share over the tail of a group of `members` strategies out of `strategies`, that starts at `start`, if every player were
 * equally fit: selection then changes nothing on average, and mutation pulls the share towards members / strategies.
 */
export function driftShare({ start, members, strategies, mutationRate, generations, tail }) {
  if (strategies === 1) return start;
  const even = members / strategies;
  const keep = 1 - (mutationRate * strategies) / (strategies - 1);
  let sum = 0;
  for (let g = generations - tail; g < generations; g++) sum += even + (start - even) * keep ** g;
  return sum / tail;
}

/** Every cell of the named sweeps, in order: its settings, its finished seeds, and for each outcome the values, their mean and two references. */
export function compareCells(store, names, { stats = EXPERIMENT.stats } = {}) {
  return names.flatMap((name) => {
    const found = seedOutcomes(store, name, { tailFraction: stats.tailFraction });
    if (!found) throw new Error(`no sweep called ${name}`);
    const { sweep, tail, runs } = found;
    const { killing, startingShares, giftBenefit } = sweep.settings;
    return sweep.axes.meanPartnershipSeconds.flatMap((meanPartnership) =>
      sweep.axes.killerGain.map((killerGain) => {
        const mine = runs.filter((r) => r.killerGain === killerGain && r.meanPartnership === meanPartnership);
        const outcomes = {};
        for (const [key, { names: group }] of Object.entries(OUTCOMES)) {
          const ks = group.map((n) => sweep.strategies.indexOf(n)).filter((k) => k >= 0);
          const values = mine.map((r) => ks.reduce((sum, k) => sum + r.shares[k], 0));
          const start = startingShares.filter((s) => group.includes(s.name)).reduce((sum, s) => sum + s.share, 0);
          outcomes[key] = {
            values,
            summary: interval(values, `${sweep.configHash}|${killerGain}|${meanPartnership}|compare|${key}`, stats),
            baseline: ks.length / sweep.strategies.length,
            drift: driftShare({ start, members: ks.length, strategies: sweep.strategies.length, mutationRate: sweep.mutationRate, generations: sweep.generations, tail }),
          };
        }
        return {
          sweep: name,
          seedsPlanned: sweep.seeds,
          generations: sweep.generations,
          tail,
          strategies: sweep.strategies,
          // With killing off a killer's gain does nothing, so it is not part of what the cell is.
          factors: { killing: killing ? `on, g=${killerGain}` : "off", giftBenefit, starting: sharesText(startingShares), meanPartnership },
          seeds: mine.map((r) => r.seed),
          outcomes,
        };
      }),
    );
  });
}

/** For every two cells that differ in exactly one factor: the difference (first less second) within each seed that both have finished. */
export function pairedDifferences(cells, { stats = EXPERIMENT.stats } = {}) {
  const pairs = [];
  cells.forEach((a, i) => {
    for (const b of cells.slice(i + 1)) {
      const differing = Object.keys(a.factors).filter((f) => a.factors[f] !== b.factors[f]);
      if (differing.length !== 1 || a.generations !== b.generations) continue;
      const seeds = a.seeds.filter((s) => b.seeds.includes(s));
      if (seeds.length === 0) continue;
      const outcomes = {};
      for (const key of Object.keys(OUTCOMES)) {
        const values = seeds.map((s) => a.outcomes[key].values[a.seeds.indexOf(s)] - b.outcomes[key].values[b.seeds.indexOf(s)]);
        outcomes[key] = { values, summary: interval(values, `${cellName(a)}|${cellName(b)}|${key}`, stats) };
      }
      pairs.push({ a, b, factor: differing[0], seeds, outcomes });
    }
  });
  return pairs;
}

export const cellName = ({ factors: f }) => `killing ${f.killing}; b=${f.giftBenefit}; ${f.starting}; L=${lengthText(f.meanPartnership)}`;

const field = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = (rows) => `${rows.map((r) => r.map(field).join(",")).join("\n")}\n`;

/** One row for each finished seed of each cell. */
export const seedsCsv = (cells) =>
  csv([
    ["sweep", "killing", "giftBenefit", "startingShares", "meanPartnership", "seed", ...Object.keys(OUTCOMES)],
    ...cells.flatMap((c) =>
      c.seeds.map((seed, i) => [c.sweep, c.factors.killing, c.factors.giftBenefit, c.factors.starting, lengthText(c.factors.meanPartnership), seed, ...Object.keys(OUTCOMES).map((k) => c.outcomes[k].values[i])]),
    ),
  ]);

/** One row for each seed of each pair of cells. */
export const pairsCsv = (pairs) =>
  csv([
    ["first", "second", "differIn", "seed", ...Object.keys(OUTCOMES).map((k) => `${k}FirstLessSecond`)],
    ...pairs.flatMap((p) => p.seeds.map((seed, i) => [cellName(p.a), cellName(p.b), p.factor, seed, ...Object.keys(OUTCOMES).map((k) => p.outcomes[k].values[i])])),
  ]);

const escape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A figure with a panel for each outcome and a column for each cell: every seed a point, the mean a bar with its value, and the references. */
export function compareSvg(cells) {
  // the second panel only says something new when some cell has a BETRAYER
  const keys = Object.keys(OUTCOMES).filter((k) => OUTCOMES[k].names.length === 1 || cells.some((c) => OUTCOMES[k].names.every((n) => c.strategies.includes(n))));
  const ink = "#1f2328";
  const soft = "#59636e";
  const left = 64;
  const column = 150;
  const plot = 240;
  const panel = plot + 60;
  const top = 74;
  const width = Math.max(720, left + column * cells.length + 24);
  const height = top + panel * keys.length + 84;
  const out = [];
  const text = (x, y, s, { size = 12, fill = ink, anchor = "start", weight = 400 } = {}) => out.push(`<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${escape(s)}</text>`);
  const line = (x1, y1, x2, y2, stroke, w = 1, dash = "") => out.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${w}"${dash && ` stroke-dasharray="${dash}"`}/>`);

  const tails = [...new Set(cells.map((c) => `last ${c.tail} of ${c.generations} generations`))].join("; ");
  text(left, 26, `Mean share of the population over the ${tails}`, { size: 16, weight: 600 });
  text(left, 46, "Point: one seed. Solid bar: mean of the seeds.", { fill: soft });
  text(left, 62, "Dashed: neutral baseline (1 / strategies, for each strategy counted). Dotted: expected with no selection, from the starting shares.", { size: 11, fill: soft });
  keys.forEach((key, p) => {
    const y0 = top + p * panel + 34;
    const y = (v) => y0 + plot * (1 - v);
    text(left, y0 - 12, OUTCOMES[key].label, { size: 13, weight: 600 });
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      line(left, y(v), left + column * cells.length, y(v), v === 0 ? "#8c959f" : "#e4e8ec");
      text(left - 8, y(v) + 4, v.toFixed(2), { size: 11, fill: soft, anchor: "end" });
    }
    cells.forEach((c, i) => {
      const { values, summary, baseline, drift } = c.outcomes[key];
      const x = left + column * (i + 0.5);
      line(x - 58, y(baseline), x + 58, y(baseline), soft, 1.5, "6 4");
      line(x - 58, y(drift), x + 58, y(drift), soft, 1.5, "1.5 3");
      values.forEach((v, k) => {
        const spread = values.length > 1 ? (k / (values.length - 1) - 0.5) * 72 : 0; // seeds from left to right, so points that share a value stay apart
        out.push(`<circle cx="${(x + spread).toFixed(1)}" cy="${y(v).toFixed(1)}" r="4" fill="#0072B2" fill-opacity="0.75" stroke="#ffffff"><title>${escape(`${cellName(c)}, seed ${c.seeds[k]}: ${v.toFixed(3)}`)}</title></circle>`);
      });
      if (summary) {
        line(x - 44, y(summary.mean), x + 44, y(summary.mean), ink, 2.5);
        text(x + 48, y(summary.mean) - 4, summary.mean.toFixed(3), { size: 11, weight: 600 });
      } else text(x, y(0.5), "no finished seeds", { size: 11, fill: soft, anchor: "middle" });
    });
  });
  const foot = top + panel * keys.length + 6;
  cells.forEach((c, i) => {
    const x = left + column * (i + 0.5);
    const start = c.factors.starting.split(" ");
    text(x, foot, `killing ${c.factors.killing}`, { size: 11, anchor: "middle", weight: 600 });
    text(x, foot + 16, `gift benefit ${c.factors.giftBenefit}`, { size: 11, anchor: "middle" });
    text(x, foot + 32, new Set(start.map((s) => s.split("=")[1])).size === 1 ? `${start.length} strategies, equal` : `TFT starts at ${start.find((s) => s.startsWith("TFT="))?.slice(4) ?? 0}%`, { size: 11, anchor: "middle" });
    text(x, foot + 48, `L ${lengthText(c.factors.meanPartnership)} s, ${c.seeds.length}/${c.seedsPlanned} seeds`, { size: 11, fill: soft, anchor: "middle" });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, sans-serif"><rect width="100%" height="100%" fill="#ffffff"/>\n${out.join("\n")}\n</svg>\n`;
}
