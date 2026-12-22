// The heatmap as a scene: one cell for each pair of values of the sweep's two controls, coloured by a metric, with the
// predicted boundary over it when asked. Nothing here decides what the numbers mean; it shows them, and says how many
// seeds each is from.
//
// It is drawn in layers: the cells' colours, then the boundary, then each cell's text (with an outline when the boundary is
// on, so that a line passing behind it does not make it hard to read) and the click target.

import { contour } from "./contour.js";
import { cellMargin, cellStatus, cellValue, describeCell, keyOf, marginGrid, seedsText } from "./model.js";
import { THEME, textOn, viridis } from "./palette.js";
import { clamp, formatMetric, formatSeconds, formatSigned, formatValue, niceCeil, niceTicks, wrapText } from "./scale.js";
import { circle, group, hatch, line, path, polyline, rect, text } from "./svg.js";

// The metric the experiment is about has a name of its own
const TITLES = { tftShare: "Reciprocity survival" };
const COLOUR_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const BAR_SLICES = 64;
const BASELINE = "#ffffff";

/** The range the colours cover: a share has a fixed range, 0 to 1; any other metric runs from 0 to a round number above its largest mean. */
export function colorDomain(info, cells, metric) {
  if (info?.scale) return { lo: info.scale[0], hi: info.scale[1], fixed: true };
  const means = cells.map((c) => cellValue(c, metric)?.mean).filter((v) => Number.isFinite(v));
  return { lo: 0, hi: niceCeil(means.length ? Math.max(...means) : 0, COLOUR_STEPS), fixed: false };
}

const tick = (info, t) => (info?.scale ? String(Number(t.toFixed(3))) : formatValue(t));

/**
 * `summary` is the API's sweep summary. Returns { scene, domain, cells, boundary }: the scene to draw, the range of the colours,
 * where each cell is (for tests and for the page), and the boundary's polylines in pixels.
 */
export function heatmapScene({ summary, metric, showBoundary = false, opened = [], idPrefix = "heat" }) {
  const { sweep } = summary;
  const info = summary.metrics[metric];
  const gains = sweep.axes.killerGain;
  const lengths = sweep.axes.meanPartnershipSeconds;
  const cols = gains.length;
  const rows = lengths.length;
  const domain = colorDomain(info, summary.cells, metric);
  const norm = (v) => (domain.hi > domain.lo ? clamp((v - domain.lo) / (domain.hi - domain.lo), 0, 1) : 0);
  const confidence = Math.round((summary.stats?.confidence ?? 0.95) * 100);

  const cellW = clamp(Math.floor(620 / cols), 98, 168);
  const cellH = clamp(Math.round(cellW * 0.68), 78, 112);
  const left = 104;
  const top = 16;
  const right = 214;
  const bottom = 100;
  const gridW = cols * cellW;
  const gridH = rows * cellH;
  const width = left + gridW + right;
  const hatchId = `${idPrefix}-hatch`;
  const items = [];
  const name = TITLES[metric] ?? info.label;
  const heading = {
    title:
      metric === "tftShare"
        ? `${name}: mean TFT share over the last ${summary.tailGenerations} of ${sweep.generations} generations`
        : `${info.label}: mean over the last ${summary.tailGenerations} of ${sweep.generations} generations`,
    subtitle: `${info.unit}. Each cell is the mean over the seeds that have finished, with a ${confidence}% bootstrap interval over seeds.`,
  };

  // ---- cells
  const fills = [];
  const tops = [];
  const placed = [];
  const cellAt = (c, r) => ({ x: left + c * cellW, y: top + (rows - 1 - r) * cellH });
  const cellOf = (g, l) => summary.cells.find((x) => x.killerGain === g && x.meanPartnership === l);
  let anyIncomplete = false;
  // from the top row down, which is the order a keyboard takes the cells in (the shortest length is the bottom row)
  [...lengths.keys()].reverse().forEach((r) => {
    const l = lengths[r];
    gains.forEach((g, c) => {
      const cell = cellOf(g, l);
      const { x, y } = cellAt(c, r);
      const key = cell ? keyOf(cell) : `${g}:${l}`;
      const value = cell ? cellValue(cell, metric) : null;
      const status = cell ? cellStatus(cell) : "none";
      const fill = value ? viridis(norm(value.mean)) : THEME.panel3;
      const ink = value ? textOn(fill) : THEME.dim;
      const cx = x + cellW / 2;
      const under = [rect(x, y, cellW, cellH, { fill, stroke: THEME.bg, sw: 1 })];
      if (status !== "complete") {
        anyIncomplete = true;
        under.push(rect(x, y, cellW, cellH, { fill: `url(#${hatchId})` }));
        under.push(rect(x + 1, y + 1, cellW - 2, cellH - 2, { stroke: "#ffffff", sw: 1.5, dash: "5 3", opacity: 0.85 }));
      }
      fills.push(group(under, { cell: key }));

      const outline = showBoundary ? { halo: ink === "#ffffff" ? THEME.bg : "#ffffff" } : {};
      const over = [rect(x, y, cellW, cellH, { fill: "#000000", opacity: 0 })]; // takes the clicks, and is the focus ring's box
      if (value) {
        over.push(text(cx, y + 26, formatMetric(info, value.mean), { size: 17, weight: 700, anchor: "middle", fill: ink, ...outline }));
        over.push(text(cx, y + 43, value.n > 1 ? `[${formatMetric(info, value.lo)}, ${formatMetric(info, value.hi)}]` : "one seed", { size: 10.5, anchor: "middle", fill: ink, ...outline }));
        over.push(text(cx, y + 58, seedsText(cell), { size: 10.5, anchor: "middle", fill: ink, italic: status !== "complete", ...outline }));
        const margin = cell ? cellMargin(cell) : null;
        if (showBoundary && margin !== null) over.push(text(cx, y + 73, `margin ${formatSigned(margin, 2)}`, { size: 10, anchor: "middle", fill: ink, ...outline }));
      } else {
        over.push(text(cx, y + 28, "\u2013", { size: 17, weight: 700, anchor: "middle", fill: ink, ...outline }));
        wrapText(cell ? seedsText(cell) : "not in this sweep", Math.floor((cellW - 12) / 5.6)).forEach((t, i) => over.push(text(cx, y + 46 + i * 13, t, { size: 10.5, anchor: "middle", fill: ink, italic: true, ...outline })));
      }
      const order = opened.indexOf(key);
      if (order !== -1) {
        over.push(rect(x + 2, y + 2, cellW - 4, cellH - 4, { stroke: "#ffffff", sw: 3 }));
        over.push(circle(x + 15, y + 15, 9, { fill: "#ffffff" }));
        over.push(text(x + 15, y + 19, String.fromCharCode(65 + order), { size: 12, weight: 700, anchor: "middle", fill: THEME.bg }));
      }
      const where = cell ? describeCell(summary, cell, metric) : `Killer gain ${g}, partnerships last ${formatSeconds(l)}: not in this sweep.`;
      const label = order === -1 ? where : `${where} Open as ${String.fromCharCode(65 + order)}.`;
      tops.push(group(over, { hit: cell ? { id: key, label } : undefined, title: label, cell: key }));
      placed.push({ key, x, y, w: cellW, h: cellH });
    });
  });

  // ---- the predicted boundary: where w minus its threshold is zero, with straight lines between the centres of the cells
  const grid = marginGrid(summary);
  let squares = 0;
  for (let r = 0; r + 1 < rows; r++) for (let c = 0; c + 1 < cols; c++) if ([grid[r][c], grid[r][c + 1], grid[r + 1][c], grid[r + 1][c + 1]].every((v) => v !== null)) squares++;
  const toPixels = ([gx, gy]) => [left + (gx + 0.5) * cellW, top + (rows - 1 - gy + 0.5) * cellH];
  const lines = contour(grid, 0).map((l) => l.map(toPixels));
  items.push(...fills);
  if (showBoundary) {
    for (const l of lines) {
      const d = polyline(l);
      items.push(path(d, { stroke: THEME.bg, sw: 5.5, join: "round" }));
      items.push(path(d, { stroke: BASELINE, sw: 2.4, dash: "7 4", join: "round" }));
    }
  }
  items.push(...tops);

  // ---- axes
  gains.forEach((g, c) => items.push(text(left + (c + 0.5) * cellW, top + gridH + 18, String(g), { size: 12, anchor: "middle", fill: THEME.dim })));
  lengths.forEach((l, r) => items.push(text(left - 10, cellAt(0, r).y + cellH / 2 + 4, l === "never" ? "never" : String(l), { size: 12, anchor: "end", fill: THEME.dim })));
  items.push(text(left + gridW / 2, top + gridH + 44, "How much a killer gains", { size: 13, weight: 600, anchor: "middle" }));
  items.push(text(left + gridW / 2, top + gridH + 61, "killerGain: the share of a victim\u2019s mass that its killer receives", { size: 10.5, anchor: "middle", fill: THEME.dim }));
  items.push(text(20, top + gridH / 2, "How long partnerships last", { size: 13, weight: 600, anchor: "middle", rotate: -90 }));
  items.push(text(36, top + gridH / 2, "configured mean, in seconds", { size: 10.5, anchor: "middle", rotate: -90, fill: THEME.dim }));

  // ---- the colour bar
  const bx = left + gridW + 34;
  const bw = 16;
  const bh = Math.min(gridH, 240);
  const yOf = (v) => top + bh - norm(v) * bh;
  for (let i = 0; i < BAR_SLICES; i++) {
    const t = 1 - (i + 0.5) / BAR_SLICES;
    items.push(rect(bx, top + (i * bh) / BAR_SLICES, bw, bh / BAR_SLICES + 0.6, { fill: viridis(t) }));
  }
  items.push(rect(bx, top, bw, bh, { stroke: THEME.borderStrong, sw: 1 }));
  const baseline = info?.scale ? summary.baseline : null;
  const ticks = domain.fixed ? [0, 0.25, 0.5, 0.75, 1].map((t) => domain.lo + t * (domain.hi - domain.lo)) : niceTicks(domain.lo, domain.hi, 4);
  for (const t of ticks) {
    if (baseline !== null && Math.abs(t - baseline) < 1e-9) continue;
    items.push(line(bx + bw, yOf(t), bx + bw + 4, yOf(t), { stroke: THEME.dim }));
    items.push(text(bx + bw + 8, yOf(t) + 4, tick(info, t), { size: 10.5, fill: THEME.dim }));
  }
  if (baseline !== null && baseline >= domain.lo && baseline <= domain.hi) {
    const y = yOf(baseline);
    items.push(line(bx - 5, y, bx + bw + 5, y, { stroke: BASELINE, sw: 2.2 }));
    items.push(text(bx + bw + 10, y - 1, tick(info, baseline), { size: 10.5, weight: 700 }));
    items.push(text(bx + bw + 10, y + 11, "neutral baseline", { size: 10.5 }));
  }
  let ly = top + bh + 22;
  for (const l of wrapText(info.unit, 24)) {
    items.push(text(bx, ly, l, { size: 10.5, fill: THEME.dim }));
    ly += 13;
  }
  ly += 8;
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
    const note = squares === 0 ? "needs theory values in four neighbouring cells" : lines.length === 0 ? "no crossing inside the grid" : "straight lines between cell centres";
    const noteLines = wrapText(note, 24);
    noteLines.forEach((l, i) => items.push(text(bx, ly + i * 12, l, { size: 10, fill: THEME.muted, italic: true })));
    ly += 12 * noteLines.length;
  }
  const height = Math.max(top + gridH + bottom, ly + 12); // a small grid still has the whole key under its colour bar

  const scene = {
    width,
    height,
    title: `${name}, ${sweep.name}`,
    desc: `A grid of ${cols} by ${rows} cells. Across: how much a killer gains. Up: how long partnerships last. Colour and the number in each cell: ${info.label}, ${info.unit}.`,
    defs: [hatch(hatchId, { color: "#ffffff", opacity: 0.38 })],
    heading,
    items,
  };
  return { scene, domain, cells: placed, boundary: { shown: showBoundary, lines, squares } };
}
