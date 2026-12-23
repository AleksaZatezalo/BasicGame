// The heatmap as a scene: one cell for each pair of values of the sweep's two controls, coloured by a metric, with the
// predicted boundary over it when asked. Nothing here decides what the numbers mean; it shows them, and says how many
// seeds each is from.
//
// It is drawn in layers: the cells' colours, then the boundary, then each cell's text (with an outline when the boundary is
// on, so that a line passing behind it does not make it hard to read) and the click target.
//
// The axes are drawn to scale (see grid.js): where the values of a control are evenly spaced the cells are of one size, and
// where they are not, a cell is as wide as the stretch of the axis nearest to its value, so a position on the axis, such as
// the boundary's, means the same wherever it is.

import { boundaryOf } from "./boundary.js";
import { alongCentres, assignLanes, axisLayout } from "./grid.js";
import { RANGE_NAME, SHARES_VIEW, cellMargin, cellShares, cellStatus, cellValue, describeCell, describeShares, intervalClause, intervalKinds, keyOf, seedsText } from "./model.js";
import { THEME, strategyColor, textOn, viridis } from "./palette.js";
import { clamp, formatMetric, formatSeconds, formatSigned, formatValue, niceCeil, niceTicks, textWidth, wrapText } from "./scale.js";
import { circle, group, hatch, line, path, polyline, rect, text } from "./svg.js";

// The metric the experiment is about has a name of its own
const TITLES = { tftShare: "Reciprocity survival" };
const COLOUR_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const BAR_SLICES = 64;
const BASELINE = "#ffffff";

// the room round the grid for its axes and its key
const MARGIN = { left: 104, top: 16, right: 214, bottom: 100 };
const Y_TITLE = { text: "How long partnerships last", size: 13, weight: 600 }; // the vertical axis's title, centred on the grid, which is never shorter than it
const Y_TITLE_ROOM = 12; // and the title keeps this far from each end of the grid
const LANE = 15; // how far below the first row of labels under the grid a second one is
const PAD = 6; // the room a cell keeps between its text and its edge
const TURNED_MIN = 8; // the least size of text turned on its side, which is what a cell too narrow for its value has
const BADGE = 9; // the radius of the letter that marks a cell that is open
const BASELINE_CLEAR = 16; // a tick of the colour bar keeps this far from the baseline's mark, whose label would otherwise be on top of its own
const BAND_LABEL = 10.5; // the size of the text in a band of a cell of the strategy view
const BAND_MIN = 12; // a band has to be this tall (so that its text is) to be named
const FRAME = 3; // the bands of a cell keep this far from its edge, so that cells are told apart

/** The range the colours cover: a share has a fixed range, 0 to 1; any other metric runs from 0 to a round number above its largest mean. */
export function colorDomain(info, cells, metric) {
  if (info?.scale) return { lo: info.scale[0], hi: info.scale[1], fixed: true };
  const means = cells.map((c) => cellValue(c, metric)?.mean).filter((v) => Number.isFinite(v));
  return { lo: 0, hi: niceCeil(means.length ? Math.max(...means) : 0, COLOUR_STEPS), fixed: false };
}

const tick = (info, t) => (info?.scale ? String(Number(t.toFixed(3))) : formatValue(t));

/**
 * Where everything of a sweep's grid goes. `across` and `up` are the axes' layouts (grid.js), in pixels from the grid's left edge
 * and its bottom edge. `rectAt(c, r)` is the cell of column c and row r (rows count up from the shortest length), and `point`
 * puts a position among the values, such as the boundary's, on the page: 1.25 columns is a quarter of the way from the second
 * gain to the third, at the same fraction of the way between their places.
 */
export function gridLayout(summary) {
  const { killerGain: gains, meanPartnershipSeconds: lengths } = summary.sweep.axes;
  const cols = gains.length;
  const rows = lengths.length;
  const cellW = clamp(Math.floor(620 / cols), 98, 168);
  // a grid of one row, or of two narrow ones, would be shorter than the title of its vertical axis is long, which would run off the figure
  const titleRoom = Math.ceil(textWidth(Y_TITLE.text, Y_TITLE.size, Y_TITLE.weight) + 2 * Y_TITLE_ROOM);
  const cellH = Math.max(clamp(Math.round(cellW * 0.68), 78, 112), Math.ceil(titleRoom / rows));
  const { left, top } = MARGIN;
  const gridW = cols * cellW;
  const gridH = rows * cellH;
  const across = axisLayout(gains, "linear", gridW);
  const up = axisLayout(lengths, "log", gridH);
  const rectAt = (c, r) => ({ x: left + across.edges[c], y: top + gridH - up.edges[r + 1], w: across.edges[c + 1] - across.edges[c], h: up.edges[r + 1] - up.edges[r] });
  const point = ([column, row]) => [left + alongCentres(across.centres, column), top + gridH - alongCentres(up.centres, row)];
  return { gains, lengths, cols, rows, left, top, gridW, gridH, across, up, rectAt, point };
}

/**
 * What a cell says in the room it has. `lines` are in the order of how much they matter, the first being the cell's value, each
 * { text, size, weight, italic, dy } with dy the line's baseline below the cell's top. As many as fit are shown; if only the value
 * does it is centred; if it does not fit across it is turned on its side (when `turnable`); and if it still does not, nothing is
 * shown, and the cell's label, which is also its tooltip, says it all.
 */
export function cellText(lines, { x, y, w, h }, style, { turnable = true } = {}) {
  const [head] = lines;
  const cx = x + w / 2;
  const across = (l, size = l.size) => textWidth(l.text, size, l.weight) + 2 * PAD <= w;
  const n = lines.findIndex((l) => !(across(l) && l.dy + 4 <= h));
  const shown = n === -1 ? lines.length : n;
  const set = (l, at, o = {}) => text(at[0], at[1], l.text, { size: l.size, weight: l.weight, italic: l.italic, anchor: "middle", ...style, ...o });
  if (shown >= 2) return lines.slice(0, shown).map((l) => set(l, [cx, y + l.dy]));
  if (across(head) && head.size + 2 * PAD <= h) return [set(head, [cx, y + h / 2 + head.size * 0.35])];
  const size = Math.min(14, w - 5);
  if (turnable && size >= TURNED_MIN && textWidth(head.text, size, head.weight) + 2 * PAD <= h) return [set({ ...head, size }, [cx + size * 0.35, y + h / 2], { rotate: -90 })];
  return [];
}

/** The letter that marks a cell as open: in a circle if the cell is wide enough, otherwise just the letter. */
function badge(letter, { x, y, w }) {
  const wide = w >= 2 * BADGE + 10;
  if (wide) return [circle(x + 15, y + 15, BADGE, { fill: "#ffffff" }), text(x + 15, y + 19, letter, { size: 12, weight: 700, anchor: "middle", fill: THEME.bg })];
  const size = Math.min(12, w - 6);
  return size >= TURNED_MIN ? [text(x + w / 2, y + 12 + size / 3, letter, { size, weight: 700, anchor: "middle", fill: "#ffffff", halo: THEME.bg })] : [];
}

/**
 * The labels of the axes, and their titles. A label is at its value's place; where two would touch the second goes a lane
 * lower on the killerGain axis (a short line leads to it), and on the length axis it is left out (the cell's label has it).
 * Returns { items, lanes, ticks }: the drawing, how many lanes under the grid there are, and where each value is.
 */
function axes({ gains, lengths, left, top, gridW, gridH, across, up }) {
  const items = [];
  const bottom = top + gridH;
  const gainTexts = gains.map(String);
  const lane = assignLanes(across.centres, gainTexts.map((t) => textWidth(t, 12)), 5, 2);
  gains.forEach((g, c) => {
    if (lane[c] === null) return;
    const x = left + across.centres[c];
    const y = bottom + 18 + lane[c] * LANE;
    if (across.toScale || lane[c] > 0) items.push(line(x, bottom, x, lane[c] > 0 ? y - 12 : bottom + 4, { stroke: THEME.muted }));
    items.push(text(x, y, gainTexts[c], { size: 12, anchor: "middle", fill: THEME.dim }));
  });
  const lanes = Math.max(1, ...lane.map((l) => (l === null ? 1 : l + 1)));

  const lengthTexts = lengths.map((l) => (l === "never" ? "never" : String(l)));
  const downward = lengths.map((_, r) => r).reverse(); // the top of the grid first
  const at = (r) => top + gridH - up.centres[r];
  const kept = assignLanes(downward.map(at), downward.map(() => 12), 2, 1);
  downward.forEach((r, i) => {
    if (kept[i] === null) return;
    if (up.toScale) items.push(line(left - 4, at(r), left, at(r), { stroke: THEME.muted }));
    items.push(text(left - 10, at(r) + 4, lengthTexts[r], { size: 12, anchor: "end", fill: THEME.dim }));
  });

  const shift = (lanes - 1) * LANE;
  items.push(text(left + gridW / 2, bottom + 44 + shift, "How much a killer gains", { size: 13, weight: 600, anchor: "middle" }));
  items.push(text(left + gridW / 2, bottom + 61 + shift, "killerGain: the share of a victim\u2019s mass that its killer receives", { size: 10.5, anchor: "middle", fill: THEME.dim }));
  items.push(text(20, top + gridH / 2, Y_TITLE.text, { size: Y_TITLE.size, weight: Y_TITLE.weight, anchor: "middle", rotate: -90 }));
  items.push(text(36, top + gridH / 2, "configured mean, in seconds", { size: 10.5, anchor: "middle", rotate: -90, fill: THEME.dim }));
  const ticks = { x: gains.map((value, c) => ({ value, at: left + across.centres[c] })), y: lengths.map((value, r) => ({ value, at: at(r) })) };
  return { items, lanes, ticks };
}

/**
 * One cell of the view of every strategy's share: cut across into a band for each strategy, in the order of the sweep's strategies
 * from the top, as tall as the strategy's mean share of the population. The bands that are tall enough say their share, with their
 * strategy's name if every one of them has the room for it (so that a cell never has both forms), and the cell's label says all of
 * them. Returns { under, over }: the bands, and the text to go over the boundary.
 */
export function sharesCell(summary, cell, box, { outline = false } = {}) {
  const x = box.x + FRAME;
  const w = box.w - 2 * FRAME;
  const h = box.h - 2 * FRAME;
  const bands = [];
  let at = box.y + FRAME;
  summary.sweep.strategies.forEach((name, k) => {
    const share = cell.tailShares?.[name]?.mean ?? 0;
    const height = share * h;
    if (!(height > 0)) return;
    bands.push({ name, y: at, height, fill: strategyColor(name, k), value: formatValue(share, 3) });
    at += height;
  });
  const under = bands.map((b) => rect(x, b.y, w, b.height, { fill: b.fill, stroke: THEME.bg, sw: 0.8 }));
  const named = bands.filter((b) => b.height >= BAND_MIN);
  const fits = (texts) => texts.every((t) => textWidth(t, BAND_LABEL, 600) + 2 * PAD <= w);
  const long = (b) => `${b.name} ${b.value}`;
  const form = fits(named.map(long)) ? long : fits(named.map((b) => b.value)) ? (b) => b.value : null;
  const over = form
    ? named.map((b) => {
        const ink = textOn(b.fill);
        return text(x + w / 2, b.y + b.height / 2 + BAND_LABEL * 0.35, form(b), { size: BAND_LABEL, weight: 600, anchor: "middle", fill: ink, ...(outline ? { halo: ink === "#ffffff" ? THEME.bg : "#ffffff" } : {}) });
      })
    : [];
  return { under, over };
}

/** The key of the view of every strategy's share: each strategy's colour, in the order of the bands, and how to read them. Returns where it ends. */
function legend(items, summary, bx, top) {
  const names = summary.sweep.strategies;
  items.push(text(bx, top + 10, "Bands, from the top", { size: 11, weight: 700 }));
  let y = top + 22;
  names.forEach((name, k) => {
    items.push(rect(bx, y, 16, 16, { fill: strategyColor(name, k), stroke: THEME.borderStrong, sw: 1 }));
    items.push(text(bx + 24, y + 12, name, { size: 12 }));
    y += 22;
  });
  y += 6;
  const note = `Each band is as tall as that strategy's mean share of the population. If every strategy had the neutral baseline, ${formatValue(summary.baseline, 2)}, the bands would be equal.`;
  for (const l of wrapText(note, 26)) {
    items.push(text(bx, y, l, { size: 10.5, fill: THEME.dim }));
    y += 13;
  }
  return y + 8;
}

/** What follows the colour bar or the strategies' colours in the key: how an unfinished cell looks, the boundary, and the axes' scales. Returns where it ends. */
function keyNotes(items, { bx, ly, anyIncomplete, hatchId, showBoundary, squares, drawn, across, up, cols, rows }) {
  if (anyIncomplete) {
    items.push(rect(bx, ly - 10, 24, 14, { fill: THEME.panel3, stroke: "#ffffff", sw: 1.2, dash: "4 2", opacity: 0.9 }));
    items.push(rect(bx, ly - 10, 24, 14, { fill: `url(#${hatchId})` }));
    for (const [i, l] of wrapText("fewer seeds have finished than are planned", 21).entries()) items.push(text(bx + 32, ly + i * 12, l, { size: 10.5, fill: THEME.dim }));
    ly += 14 + 12 * 2;
  }
  if (showBoundary) {
    items.push(line(bx, ly - 4, bx + 24, ly - 4, { stroke: BASELINE, sw: 2.4, dash: "7 4" }));
    for (const [i, l] of wrapText("predicted boundary: w equals its threshold", 21).entries()) items.push(text(bx + 32, ly + i * 12, l, { size: 10.5, fill: THEME.dim }));
    ly += 14 + 12 * 2;
    for (const [i, l] of wrapText("margin: w minus its threshold, in each cell", 24).entries()) items.push(text(bx, ly + i * 12, l, { size: 10.5, fill: THEME.dim }));
    ly += 14 + 12;
    const note = cols < 2 || rows < 2 ? "needs two values on each axis" : squares === 0 ? "needs theory values in four neighbouring cells" : drawn.length === 0 ? "no crossing inside the grid" : "w and M are interpolated between the cells";
    const noteLines = wrapText(note, 24);
    noteLines.forEach((l, i) => items.push(text(bx, ly + i * 12, l, { size: 10, fill: THEME.muted, italic: true })));
    ly += 12 * noteLines.length;
  }
  const spaced = [across.toScale && "killerGain is to scale", up.toScale && "lengths are on a log scale"].filter(Boolean);
  if (spaced.length) {
    ly += 8;
    const noteLines = wrapText(`${spaced.join(" and ")}: a cell reaches halfway to its neighbours`, 26);
    noteLines.forEach((l, i) => items.push(text(bx, ly + i * 12, l, { size: 10, fill: THEME.muted, italic: true })));
    ly += 12 * noteLines.length;
  }
  return ly;
}

/**
 * `summary` is the API's sweep summary. Returns { scene, domain, cells, boundary, ticks }: the scene to draw, the range of the
 * colours (null in the view of every strategy's share, where the colours are the strategies'), where each cell is (for tests and
 * for the page), the boundary's polylines in pixels, and where each value of each axis is. `view` is "shares" for the view in
 * which each cell is cut into a band for every strategy, and otherwise `metric` is what the colour shows.
 */
export function heatmapScene({ summary, metric, view = "metric", showBoundary = false, opened = [], idPrefix = "heat" }) {
  const { sweep } = summary;
  const shared = view === SHARES_VIEW;
  const info = shared ? null : summary.metrics[metric];
  const layout = gridLayout(summary);
  const { gains, lengths, cols, rows, left, top, gridW, gridH, across, up, rectAt } = layout;
  const domain = shared ? null : colorDomain(info, summary.cells, metric);
  const norm = (v) => (domain.hi > domain.lo ? clamp((v - domain.lo) / (domain.hi - domain.lo), 0, 1) : 0);

  const hatchId = `${idPrefix}-hatch`;
  const items = [];
  const name = shared ? "Strategy shares" : (TITLES[metric] ?? info.label);
  const tail = `the last ${summary.tailGenerations} of ${sweep.generations} generations`;
  const heading = shared
    ? {
        title: `Strategy shares: mean share of each strategy over ${tail}`,
        subtitle: `share of the population. Each cell is cut into a band for each strategy, as tall as its mean share over the seeds that have finished. The intervals over seeds are in the table.`,
      }
    : {
        title:
          metric === "tftShare"
            ? `${name}: mean TFT share over ${tail}`
            : `${info.label}: mean over ${tail}`,
        subtitle: (() => {
          const intervals = intervalClause(intervalKinds(summary.cells.map((c) => cellValue(c, metric))), summary.stats);
          return `${info.unit}. Each cell is the mean over the seeds that have finished${intervals ? `, with ${intervals}` : ""}.`;
        })(),
      };

  // ---- cells
  const fills = [];
  const tops = [];
  const placed = [];
  const cellOf = (g, l) => summary.cells.find((x) => x.killerGain === g && x.meanPartnership === l);
  let anyIncomplete = false;
  // from the top row down, which is the order a keyboard takes the cells in (the shortest length is the bottom row)
  [...lengths.keys()].reverse().forEach((r) => {
    const l = lengths[r];
    gains.forEach((g, c) => {
      const cell = cellOf(g, l);
      const box = rectAt(c, r);
      const { x, y, w, h } = box;
      const key = cell ? keyOf(cell) : `${g}:${l}`;
      const value = cell ? (shared ? (cellShares(summary, cell).some((s) => s.share) ? cell.tailShares : null) : cellValue(cell, metric)) : null;
      const status = cell ? cellStatus(cell) : "none";
      const fill = value && !shared ? viridis(norm(value.mean)) : THEME.panel3;
      const ink = value && !shared ? textOn(fill) : THEME.dim;
      const under = [rect(x, y, w, h, { fill, stroke: THEME.bg, sw: 1 })];
      const bands = shared && value ? sharesCell(summary, cell, box, { outline: showBoundary }) : null;
      if (bands) under.push(...bands.under);
      if (status !== "complete") {
        anyIncomplete = true;
        under.push(rect(x, y, w, h, { fill: `url(#${hatchId})` }));
        under.push(rect(x + 1, y + 1, w - 2, h - 2, { stroke: "#ffffff", sw: 1.5, dash: "5 3", opacity: 0.85 }));
      }
      fills.push(group(under, { cell: key }));

      const outline = showBoundary ? { halo: ink === "#ffffff" ? THEME.bg : "#ffffff" } : {};
      const over = [rect(x, y, w, h, { fill: "#000000", opacity: 0 })]; // takes the clicks, and is the focus ring's box
      if (bands) {
        over.push(...bands.over);
      } else if (value) {
        const margin = cell ? cellMargin(cell) : null;
        // a range says so where there is room, and is otherwise the same two numbers in brackets, which the heading and the label explain
        const brackets = `[${formatMetric(info, value.lo)}, ${formatMetric(info, value.hi)}]`;
        const named = `${RANGE_NAME} ${brackets}`;
        const interval = value.n <= 1 ? "one seed" : value.kind === "range" && textWidth(named, 10.5) + 2 * PAD <= w ? named : brackets;
        const lines = [
          { text: formatMetric(info, value.mean), size: 17, weight: 700, dy: 26 },
          { text: interval, size: 10.5, dy: 43 },
          { text: seedsText(cell), size: 10.5, dy: 58, italic: status !== "complete" },
          ...(showBoundary && margin !== null ? [{ text: `margin ${formatSigned(margin, 2)}`, size: 10, dy: 73 }] : []),
        ];
        over.push(...cellText(lines, box, { fill: ink, ...outline }));
      } else {
        const lines = [
          { text: "\u2013", size: 17, weight: 700, dy: 28 },
          ...wrapText(cell ? seedsText(cell) : "not in this sweep", Math.floor((w - 12) / 5.6)).map((t, i) => ({ text: t, size: 10.5, italic: true, dy: 46 + i * 13 })),
        ];
        over.push(...cellText(lines, box, { fill: ink, ...outline }, { turnable: false }));
      }
      const order = opened.indexOf(key);
      if (order !== -1) {
        over.push(rect(x + 2, y + 2, w - 4, h - 4, { stroke: "#ffffff", sw: 3 }));
        over.push(...badge(String.fromCharCode(65 + order), box));
      }
      const describe = shared ? describeShares : (sum, c) => describeCell(sum, c, metric);
      const where = cell ? describe(summary, cell) : `Killer gain ${g}, partnerships last ${formatSeconds(l)}: not in this sweep.`;
      const label = order === -1 ? where : `${where} Open as ${String.fromCharCode(65 + order)}.`;
      tops.push(group(over, { hit: cell ? { id: key, label } : undefined, title: label, cell: key }));
      placed.push({ key, x, y, w, h });
    });
  });

  // ---- the predicted boundary: where w, with w and M interpolated between the cells, meets its threshold
  const { lines, squares } = showBoundary ? boundaryOf(summary) : { lines: [], squares: 0 };
  const drawn = lines.map((l) => l.map(layout.point));
  items.push(...fills);
  for (const l of drawn) {
    const d = polyline(l);
    items.push(path(d, { stroke: THEME.bg, sw: 5.5, join: "round" }));
    items.push(path(d, { stroke: BASELINE, sw: 2.4, dash: "7 4", join: "round" }));
  }
  items.push(...tops);

  // ---- axes
  const labelled = axes(layout);
  items.push(...labelled.items);

  // ---- the key: the colour bar for a metric, the colour of each strategy for the shares
  const bx = left + gridW + 34;
  let ly;
  if (shared) {
    ly = legend(items, summary, bx, top);
  } else {
    const bw = 16;
    const bh = Math.min(gridH, 240);
    const yOf = (v) => top + bh - norm(v) * bh;
    for (let i = 0; i < BAR_SLICES; i++) {
      const t = 1 - (i + 0.5) / BAR_SLICES;
      items.push(rect(bx, top + (i * bh) / BAR_SLICES, bw, bh / BAR_SLICES + 0.6, { fill: viridis(t) }));
    }
    items.push(rect(bx, top, bw, bh, { stroke: THEME.borderStrong, sw: 1 }));
    const baseline = info?.scale ? summary.baseline : null;
    const marked = baseline !== null && baseline >= domain.lo && baseline <= domain.hi;
    const ticks = domain.fixed ? [0, 0.25, 0.5, 0.75, 1].map((t) => domain.lo + t * (domain.hi - domain.lo)) : niceTicks(domain.lo, domain.hi, 4);
    for (const t of ticks) {
      if (marked && Math.abs(yOf(t) - yOf(baseline)) < BASELINE_CLEAR) continue;
      items.push(line(bx + bw, yOf(t), bx + bw + 4, yOf(t), { stroke: THEME.dim }));
      items.push(text(bx + bw + 8, yOf(t) + 4, tick(info, t), { size: 10.5, fill: THEME.dim }));
    }
    if (marked) {
      const y = yOf(baseline);
      items.push(line(bx - 5, y, bx + bw + 5, y, { stroke: BASELINE, sw: 2.2 }));
      items.push(text(bx + bw + 10, y - 1, tick(info, baseline), { size: 10.5, weight: 700 }));
      items.push(text(bx + bw + 10, y + 11, "neutral baseline", { size: 10.5 }));
    }
    ly = top + bh + 22;
    for (const l of wrapText(info.unit, 24)) {
      items.push(text(bx, ly, l, { size: 10.5, fill: THEME.dim }));
      ly += 13;
    }
    ly += 8;
  }
  ly = keyNotes(items, { bx, ly, anyIncomplete, hatchId, showBoundary, squares, drawn, across, up, cols, rows });
  const height = Math.max(top + gridH + MARGIN.bottom + (labelled.lanes - 1) * LANE, ly + 12); // a small grid still has the whole key under its colour bar

  const scene = {
    width: left + gridW + MARGIN.right,
    height,
    title: `${name}, ${sweep.name}`,
    desc: `A grid of ${cols} by ${rows} cells. Across: how much a killer gains. Up: how long partnerships last. ${
      shared
        ? `Each cell is cut into a band for each of ${sweep.strategies.join(", ")}, as tall as that strategy's share of the population.`
        : `Colour and the number in each cell: ${info.label}, ${info.unit}.`
    }`,
    defs: [hatch(hatchId, { color: "#ffffff", opacity: 0.38 })],
    heading,
    items,
  };
  return { scene, domain, cells: placed, boundary: { shown: showBoundary, lines: drawn, squares }, ticks: labelled.ticks };
}
