// The charts of a cell, as scenes (see svg.js): the share of each strategy over the generations, how partnerships ended,
// how long they lasted against how long they were set to, and where the players' mass came from. Like the heatmap they
// show numbers and say what they are; they draw no conclusion.

import { intervalClause, intervalKinds, lengthRows } from "./model.js";
import { ENDING_COLORS, INCOME_COLORS, THEME, strategyColor, textOn } from "./palette.js";
import { formatPercent, formatSeconds, formatValue, niceCeil, niceTicks, scaleLinear, wholeTicks, wrapText } from "./scale.js";
import { circle, line, path, polyline, rect, text } from "./svg.js";

const GRID = THEME.border;
const AXIS = THEME.borderStrong;
const REFERENCE = "#9aa5b8";

export const REASON_LABELS = {
  separation: "Separated by the control",
  betrayal: "One ate the other (betrayal)",
  killed: "Eaten by a third party",
  inactivity: "Went quiet: no exchange for the timeout",
  generation_end: "Still going when the generation ended (cut off)",
};

/** Move label positions apart so that no two are closer than `gap`, keeping their order and staying between lo and hi. */
export function spreadLabels(ys, gap, lo, hi) {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a] - ys[b] || a - b);
  const out = ys.slice();
  let prev = -Infinity;
  for (const i of order) {
    out[i] = Math.max(ys[i], prev + gap, lo);
    prev = out[i];
  }
  let next = Infinity;
  for (const i of [...order].reverse()) {
    out[i] = Math.min(out[i], next - gap, hi);
    next = out[i];
  }
  return out;
}

// ---- lines over the generations ---------------------------------------------------------------------------

/** Runs of consecutive points that have a value, for drawing a band that is not drawn across a gap. */
function runs(points, ok) {
  const out = [];
  let run = [];
  for (const p of points) {
    if (ok(p)) run.push(p);
    else if (run.length) {
      out.push(run);
      run = [];
    }
  }
  if (run.length) out.push(run);
  return out;
}

/**
 * Lines against the generation. Each series is { name, color, mean: [{ x, y, lo, hi }], seeds: [{ seed, values }] }: the thick
 * line is the mean, the band its interval, the faint lines single seeds (values[i] is the value at generation i, or null).
 * `baseline` ({ value, label }) is a dashed reference line; `tail` ({ from, label }) shades the generations the headline number comes from.
 */
export function lineChartScene({ idPrefix = "line", heading, desc, series, xMax, xLabel, yLabel, yDomain = [0, 1], yTicks = null, formatY = (v) => formatValue(v, 2), baseline = null, tail = null, seedLines = true, bands = true, width = 700, height = 330 }) {
  const m = { left: 62, right: 118, top: 30, bottom: 54 };
  const pw = width - m.left - m.right;
  const ph = height - m.top - m.bottom;
  const X = scaleLinear(0, Math.max(xMax, 1), m.left, m.left + pw);
  const Y = scaleLinear(yDomain[0], yDomain[1], m.top + ph, m.top);
  const items = [];

  if (tail && xMax > 0) {
    const x0 = X(Math.max(0, tail.from - 0.5));
    items.push(rect(x0, m.top, m.left + pw - x0, ph, { fill: "#ffffff", opacity: 0.06 }));
    items.push(text(m.left + pw, m.top - 9, tail.label, { size: 10.5, anchor: "end", fill: THEME.dim }));
  }

  for (const t of yTicks ?? niceTicks(yDomain[0], yDomain[1], 5)) {
    items.push(line(m.left, Y(t), m.left + pw, Y(t), { stroke: GRID }));
    items.push(text(m.left - 8, Y(t) + 4, formatY(t), { size: 10.5, anchor: "end", fill: THEME.dim }));
  }
  items.push(line(m.left, m.top + ph, m.left + pw, m.top + ph, { stroke: AXIS }));
  items.push(line(m.left, m.top, m.left, m.top + ph, { stroke: AXIS }));
  for (const t of wholeTicks(0, Math.max(xMax, 1), 6)) {
    items.push(line(X(t), m.top + ph, X(t), m.top + ph + 4, { stroke: AXIS }));
    items.push(text(X(t), m.top + ph + 18, String(t), { size: 10.5, anchor: "middle", fill: THEME.dim }));
  }
  items.push(text(m.left + pw / 2, height - 10, xLabel, { size: 12, weight: 600, anchor: "middle" }));
  items.push(text(16, m.top + ph / 2, yLabel, { size: 12, weight: 600, anchor: "middle", rotate: -90 }));

  const showBaseline = baseline && baseline.value >= yDomain[0] && baseline.value <= yDomain[1];
  if (showBaseline) items.push(line(m.left, Y(baseline.value), m.left + pw, Y(baseline.value), { stroke: REFERENCE, sw: 1.4, dash: "6 4" }));

  if (seedLines) {
    for (const s of series) {
      for (const seed of s.seeds ?? []) {
        const d = polyline(seed.values.map((v, i) => [X(i), v === null || v === undefined ? null : Y(v)]));
        if (d) items.push(path(d, { stroke: s.color, sw: 0.9, opacity: 0.22, join: "round" }));
      }
    }
  }
  if (bands) {
    for (const s of series) {
      for (const run of runs(s.mean, (p) => Number.isFinite(p.lo) && Number.isFinite(p.hi))) {
        if (run.length < 2) continue;
        const up = run.map((p) => `${run.indexOf(p) === 0 ? "M" : "L"}${X(p.x).toFixed(1)} ${Y(p.hi).toFixed(1)}`).join("");
        const down = [...run].reverse().map((p) => `L${X(p.x).toFixed(1)} ${Y(p.lo).toFixed(1)}`).join("");
        items.push(path(`${up}${down}Z`, { fill: s.color, opacity: 0.22 }));
      }
    }
  }
  for (const s of series) {
    const d = polyline(s.mean.map((p) => [X(p.x), Number.isFinite(p.y) ? Y(p.y) : null]));
    if (d) items.push(path(d, { stroke: s.color, sw: 2.4, join: "round", title: s.name }));
    const last = [...s.mean].reverse().find((p) => Number.isFinite(p.y));
    if (last) items.push(circle(X(last.x), Y(last.y), 3, { fill: s.color }));
  }

  // the baseline's name is at the right, where the lines have spread out, over the lines and on a backing of the chart's colour
  if (showBaseline) {
    const w = baseline.label.length * 5.9 + 8;
    items.push(rect(m.left + pw - 4 - w, Y(baseline.value) - 17, w, 14, { fill: THEME.panel, opacity: 0.85 }));
    items.push(text(m.left + pw - 8, Y(baseline.value) - 6, baseline.label, { size: 10.5, anchor: "end", fill: "#c3ccdc" }));
  }

  // names at the right-hand end of the lines, moved apart where the lines end close together
  const ends = series.map((s) => [...s.mean].reverse().find((p) => Number.isFinite(p.y))).map((p, i) => ({ s: series[i], p })).filter((e) => e.p);
  const ys = spreadLabels(ends.map((e) => Y(e.p.y) + 4), 13, m.top + 8, m.top + ph);
  ends.forEach((e, i) => items.push(text(m.left + pw + 10, ys[i], `${e.s.name} ${formatY(e.p.y)}`, { size: 11, weight: 600, fill: e.s.color })));

  return { width, height, title: heading.title, desc, heading, items };
}

/** The shares chart's series from a cell's detail. */
export function shareSeries(detail) {
  return detail.shares.map((s, i) => ({
    name: s.name,
    color: strategyColor(s.name, i),
    mean: s.series.map((p) => ({ x: p.generation, y: p.mean, lo: p.lo, hi: p.hi })),
    seeds: s.perSeed,
  }));
}

/** What the band of a chart of seeds is, for its subtitle: from the kinds of interval among the points drawn, or null where no point has one. */
const bandWords = (detail, points) => intervalClause(intervalKinds(points), detail.stats, { reached: "reached the generation", article: false });

export function sharesScene({ detail, idPrefix = "shares" }) {
  const generations = detail.sweep.generations;
  const names = detail.sweep.strategies.join(", ");
  const band = bandWords(detail, detail.shares.flatMap((s) => s.series));
  return lineChartScene({
    idPrefix,
    series: shareSeries(detail),
    xMax: generations - 1,
    xLabel: "generation (0 is the starting population)",
    yLabel: "share of the population",
    yTicks: [0, 0.25, 0.5, 0.75, 1],
    baseline: { value: detail.baseline, label: `neutral baseline ${formatValue(detail.baseline, 2)}` },
    tail: { from: generations - detail.tailGenerations, label: `last ${detail.tailGenerations} generations: the headline number is their mean` },
    heading: {
      title: "Strategy shares over the generations",
      subtitle: `Thick line: mean over seeds. ${band ? `Band: ${band}. ` : ""}Faint lines: single seeds. Seeds that have not reached a generation are not in it.`,
    },
    desc: `Lines for ${names}: the share of the population each has in every generation, from 0 to 1, with the mean over seeds, ${band ? `a band (${band}), ` : ""}and each seed on its own.`,
  });
}

/** Gift income as a share of everything the players took in, generation by generation. */
export function giftShareScene({ detail, idPrefix = "gifts" }) {
  const generations = detail.sweep.generations;
  const band = bandWords(detail, detail.giftShare);
  return lineChartScene({
    idPrefix,
    series: [{ name: "gifts", color: INCOME_COLORS.gift, mean: detail.giftShare.map((p) => ({ x: p.generation, y: p.mean, lo: p.lo, hi: p.hi })), seeds: [] }],
    xMax: generations - 1,
    xLabel: "generation",
    yLabel: "gift income / all income",
    yTicks: [0, 0.25, 0.5, 0.75, 1],
    tail: { from: generations - detail.tailGenerations, label: `last ${detail.tailGenerations} generations` },
    seedLines: false,
    height: 260,
    heading: {
      title: "Gift income as a share of all income",
      subtitle: `Mass received as gifts over all mass taken in (foraging, gifts, kills), for the whole population. Line: mean over seeds.${band ? ` Band: ${band}.` : ""}`,
    },
    desc: `A line of the share of all income that came from gifts, for each generation, from 0 to 1${band ? `, with a band (${band})` : ""}.`,
  });
}

// ---- how partnerships ended -------------------------------------------------------------------------------

const ENDING_ROWS = [
  { id: "all", label: "All partnerships", count: (e) => e.n },
  { id: "without", label: "No BETRAYER in the pair", count: (e) => e.withoutBetrayer },
  { id: "with", label: "A BETRAYER in the pair", count: (e) => e.withBetrayer },
];

/** Each row is 100%: how a group of partnerships ended, split among the ways a partnership can end. */
export function endingsScene({ detail, width = 700 }) {
  const left = 196;
  const right = 20;
  const barW = width - left - right;
  const barH = 28;
  const pitch = 44;
  const top = 8;
  const X = scaleLinear(0, 1, left, left + barW);
  const items = [];

  ENDING_ROWS.forEach((row, r) => {
    const y = top + r * pitch;
    const total = detail.endings.reduce((s, e) => s + row.count(e), 0);
    for (const [i, l] of wrapText(`${row.label} (${total.toLocaleString("en-US")})`, 30).entries()) items.push(text(left - 10, y + barH / 2 + 4 + (i - (wrapText(`${row.label} (${total.toLocaleString("en-US")})`, 30).length - 1) / 2) * 13, l, { size: 11.5, anchor: "end" }));
    if (total === 0) {
      items.push(rect(left, y, barW, barH, { stroke: AXIS, sw: 1, dash: "4 3" }));
      items.push(text(left + 10, y + barH / 2 + 4, "none", { size: 11, fill: THEME.dim, italic: true }));
      return;
    }
    let at = 0;
    for (const e of detail.endings) {
      const n = row.count(e);
      if (n === 0) continue;
      const share = n / total;
      const x = X(at);
      const w = X(at + share) - x;
      const fill = ENDING_COLORS[e.reason] ?? THEME.muted;
      items.push(rect(x, y, w, barH, { fill, stroke: THEME.panel, sw: 1, title: `${REASON_LABELS[e.reason] ?? e.reason}: ${n.toLocaleString("en-US")} (${formatPercent(share, 1)})` }));
      if (w >= 38) items.push(text(x + w / 2, y + barH / 2 + 4, formatPercent(share), { size: 11, weight: 700, anchor: "middle", fill: textOn(fill) }));
      at += share;
    }
  });

  const axisY = top + ENDING_ROWS.length * pitch - 8;
  items.push(line(left, axisY, left + barW, axisY, { stroke: AXIS }));
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    items.push(line(X(t), axisY, X(t), axisY + 4, { stroke: AXIS }));
    items.push(text(X(t), axisY + 17, formatPercent(t), { size: 10.5, anchor: "middle", fill: THEME.dim }));
  }
  items.push(text(left + barW / 2, axisY + 36, "share of the partnerships in the group", { size: 11, anchor: "middle", fill: THEME.dim }));

  // a key, in two columns
  let ky = axisY + 62;
  detail.endings.forEach((e, i) => {
    const kx = 16 + (i % 2) * (width / 2);
    if (i % 2 === 0 && i > 0) ky += 20;
    items.push(rect(kx, ky - 11, 14, 14, { fill: ENDING_COLORS[e.reason] ?? THEME.muted }));
    items.push(text(kx + 22, ky, `${REASON_LABELS[e.reason] ?? e.reason}`, { size: 11, fill: THEME.dim }));
  });
  const height = ky + 18;

  return {
    width,
    height,
    title: "How partnerships ended",
    desc: "Horizontal bars, each adding to 100 percent, for all partnerships, those with no BETRAYER in the pair, and those with one. The ways a partnership ends: separation by the control, betrayal, a kill by a third party, inactivity, or the generation ending.",
    heading: { title: "How partnerships ended", subtitle: "Every partnership of the seeds that have finished, split by how it came to an end." },
    items,
  };
}

// ---- how long they lasted ----------------------------------------------------------------------------------

/** Measured lengths against the configured one, in seconds, each with its interval where it has one. */
export function lengthScene({ detail, width = 760 }) {
  const rows = lengthRows(detail);
  const configured = detail.length.configured;
  const left = 232;
  const right = 170;
  const barW = width - left - right;
  const barH = 18;
  const pitch = 40;
  const top = 26;
  const items = [];
  const finiteConfigured = typeof configured === "number" && Number.isFinite(configured);

  if (rows.length === 0) {
    items.push(text(16, 30, finiteConfigured ? "No partnership has ended yet, so no length has been measured." : "Partnerships here never end by separation, and none has ended another way yet.", { size: 12, fill: THEME.dim }));
    return { width, height: 56, title: "Partnership length", desc: "Nothing to compare yet.", heading: { title: "How long partnerships lasted", subtitle: "Measured lengths against the configured value." }, items };
  }

  const top5 = Math.max(...rows.flatMap((r) => [r.value, r.hi ?? 0]));
  const max = niceCeil(top5 * 1.02);
  const X = scaleLinear(0, max, left, left + barW);
  const height = top + rows.length * pitch + 50;

  for (const t of niceTicks(0, max, 6)) {
    items.push(line(X(t), top - 6, X(t), top + rows.length * pitch - 8, { stroke: GRID }));
    items.push(text(X(t), top + rows.length * pitch + 8, formatValue(t, 0), { size: 10.5, anchor: "middle", fill: THEME.dim }));
  }
  items.push(text(left + barW / 2, top + rows.length * pitch + 30, "seconds", { size: 11, anchor: "middle", fill: THEME.dim }));

  rows.forEach((r, i) => {
    const y = top + i * pitch;
    const lines = wrapText(r.label, 36);
    lines.forEach((l, k) => items.push(text(left - 10, y + barH / 2 + 4 + (k - (lines.length - 1) / 2) * 13, l, { size: 11, anchor: "end" })));
    const fill = r.reference ? REFERENCE : r.id === "endedMean" ? THEME.dim : "#56B4E9";
    items.push(rect(left, y, Math.max(1, X(r.value) - left), barH, { fill, opacity: r.reference ? 0.55 : 0.95, title: `${r.label}: ${formatValue(r.value)} s` }));
    let labelX = X(r.value) + 8;
    let label = `${formatValue(r.value)} s`;
    if (r.lo !== null && r.hi !== null && Number.isFinite(r.lo) && Number.isFinite(r.hi)) {
      const mid = y + barH / 2;
      items.push(line(X(r.lo), mid, X(r.hi), mid, { stroke: "#ffffff", sw: 1.6 }));
      items.push(line(X(r.lo), mid - 5, X(r.lo), mid + 5, { stroke: "#ffffff", sw: 1.6 }));
      items.push(line(X(r.hi), mid - 5, X(r.hi), mid + 5, { stroke: "#ffffff", sw: 1.6 }));
      labelX = Math.max(labelX, X(r.hi) + 10);
      label = `${formatValue(r.value)} s [${formatValue(r.lo)}, ${formatValue(r.hi)}]`;
    }
    items.push(text(labelX, y + barH / 2 + 4, label, { size: 11, fill: THEME.text }));
  });

  if (finiteConfigured) {
    // the two captions run away from each other, so that they do not meet when the two lines are close
    for (const [value, caption, anchor, gap] of [[configured, `configured, ${formatSeconds(configured)}`, "start", 4], [configured / 2, `half of it, ${formatSeconds(configured / 2)}`, "end", -4]]) {
      items.push(line(X(value), top - 8, X(value), top + rows.length * pitch - 8, { stroke: REFERENCE, sw: 1.4, dash: "5 4" }));
      items.push(text(X(value) + gap, top - 12, caption, { size: 10, anchor, fill: REFERENCE }));
    }
  } else {
    items.push(text(left, top - 12, "configured: never", { size: 10.5, fill: REFERENCE }));
  }

  return {
    width,
    height,
    title: "Partnership length",
    desc: "Horizontal bars in seconds: the configured mean partnership length, half of it, and the lengths measured in the seeds that have finished, with intervals.",
    heading: { title: "How long partnerships lasted", subtitle: "Measured lengths against the configured value, in seconds. Partnerships still going at the end of a generation are allowed for, not counted as ended." },
    items,
  };
}

// ---- where the mass came from ------------------------------------------------------------------------------

const INCOME_PARTS = [
  { key: "foodPerMinute", name: "foraging (pellets eaten)", color: INCOME_COLORS.food },
  { key: "giftPerMinute", name: "gifts received", color: INCOME_COLORS.gift },
  { key: "killPerMinute", name: "kills (mass taken from victims)", color: INCOME_COLORS.kill },
];

/** For each strategy, the mass its players took in per minute, stacked by where it came from. */
export function incomeScene({ detail, width = 740 }) {
  const left = 116;
  const right = 150;
  const barW = width - left - right;
  const barH = 24;
  const pitch = 40;
  const top = 12;
  const rows = detail.income;
  const totals = rows.map((r) => INCOME_PARTS.reduce((s, p) => s + (r[p.key] ?? 0), 0));
  const max = niceCeil(Math.max(0, ...totals) * 1.02);
  const X = scaleLinear(0, max, left, left + barW);
  const items = [];

  for (const t of niceTicks(0, max, 6)) {
    items.push(line(X(t), top - 4, X(t), top + rows.length * pitch - 10, { stroke: GRID }));
    items.push(text(X(t), top + rows.length * pitch + 6, formatValue(t, 0), { size: 10.5, anchor: "middle", fill: THEME.dim }));
  }
  items.push(text(left + barW / 2, top + rows.length * pitch + 28, "mass per player per minute", { size: 11, anchor: "middle", fill: THEME.dim }));

  rows.forEach((r, i) => {
    const y = top + i * pitch;
    items.push(rect(16, y + barH / 2 - 6, 12, 12, { fill: strategyColor(r.name, i) }));
    items.push(text(36, y + barH / 2 + 4, r.name, { size: 12, weight: 600 }));
    if (r.playerMinutes === 0 || totals[i] === 0) {
      items.push(text(left + 8, y + barH / 2 + 4, r.playerMinutes === 0 ? "no players of this strategy" : "no income", { size: 11, italic: true, fill: THEME.dim }));
      return;
    }
    let at = 0;
    for (const part of INCOME_PARTS) {
      const v = r[part.key] ?? 0;
      if (v <= 0) continue;
      const x = X(at);
      const w = X(at + v) - x;
      items.push(rect(x, y, w, barH, { fill: part.color, stroke: THEME.panel, sw: 1, title: `${r.name}, ${part.name}: ${formatValue(v)} per player per minute` }));
      at += v;
    }
    items.push(text(X(at) + 8, y + barH / 2 - 1, `${formatValue(at)}`, { size: 11, weight: 600 }));
    items.push(text(X(at) + 8, y + barH / 2 + 11, `gifts: ${formatPercent(r.giftShare)} of it`, { size: 10.5, fill: THEME.dim }));
  });

  let ky = top + rows.length * pitch + 56;
  INCOME_PARTS.forEach((p, i) => {
    const kx = 16 + i * (width / 3);
    items.push(rect(kx, ky - 11, 14, 14, { fill: p.color }));
    items.push(text(kx + 22, ky, p.name, { size: 11, fill: THEME.dim }));
  });
  const height = ky + 18;

  return {
    width,
    height,
    title: "Gift income against foraging income",
    desc: "Horizontal stacked bars, one for each strategy: the mass its players took in per minute from foraging, from gifts and from kills.",
    heading: { title: "Gift income against foraging income", subtitle: "Mass taken in per player per minute, over every generation of the seeds that have finished." },
    items,
  };
}

