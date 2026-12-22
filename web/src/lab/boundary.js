// The predicted boundary: where the theory says that a partner is better off trading than eating the other.
//
// Two partners trade gifts, each worth b to the one who gets it and costing the giver c. If another exchange follows each
// one with probability w, trading is worth (b - c) / (1 - w), and eating the other is worth b + g * M, g being what a killer
// gains (killerGain) and M the mass of the partner. Trading is the better course when
//
//     w >= 1 - (b - c) / (b + g * M)            (experiments/src/theory.js has the reasoning)
//
// The boundary is where w equals that threshold. A cell measures w and M at one value of g, and the threshold is not a
// straight line in g, so the margin (w less the threshold) at the cells cannot be joined by straight lines: where they cross
// zero depends on how the threshold bends in between. So what is interpolated, linearly, is what was measured, w and M. The
// threshold is worked out from them at every point of a fine grid of g, with its own g, and the boundary is where w meets it.
//
// Positions are in the grid's own terms: a point is [column, row], each the position among the sweep's values, 0 for the first,
// 1 for the second, 0.5 halfway between them. The page puts them on its axes by going from one cell's place to the next in that
// proportion, which is where g and the length are, however the axes are spaced: w and M are interpolated in the same proportion.

import { joinSegments, marchingSquares } from "./contour.js";

const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

/** The least continuation probability at which trading beats eating. */
export const threshold = ({ benefit, cost, killerGain, partnerMass }) => 1 - (benefit - cost) / (benefit + killerGain * partnerMass);

/** A cell as the boundary needs it: its w and M, or null if it has either missing. */
export function measured(cell) {
  const w = cell?.theory?.w?.value;
  const mass = cell?.theory?.partnerMass;
  return isNumber(w) && isNumber(mass) ? { w, mass } : null;
}

const lerp = (a, b, t) => a + (b - a) * t;

// w less the threshold at a point of a square of four cells: bl is the one at the first gain and the first row, br the next
// gain, tl the next row, tr both. u runs along the gain and t along the rows, each from 0 to 1, and g is the gain there.
function marginAt(square, g, u, t, rules) {
  const at = (key) => lerp(lerp(square.bl[key], square.br[key], u), lerp(square.tl[key], square.tr[key], u), t);
  return at("w") - threshold({ ...rules, killerGain: g, partnerMass: at("mass") });
}

const stepsAcross = (from, to, step) => Math.max(1, Math.ceil((to - from) / step - 1e-9));

/**
 * The values of g at which w meets its threshold along one row of cells, with w and M interpolated between neighbouring cells.
 * `cells` are the row's cells in the order of `gains`, each { w, mass } or null; a stretch between two cells needs both.
 * `gainStep` is the step of the fine grid. The values are in ascending order.
 */
export function crossingsAlongRow({ gains, cells, benefit, cost, gainStep }) {
  const rules = { benefit, cost };
  const found = [];
  for (let c = 0; c + 1 < gains.length; c++) {
    const [a, b] = [cells[c], cells[c + 1]];
    if (!a || !b) continue;
    const square = { bl: a, br: b, tl: a, tr: b };
    const n = stepsAcross(gains[c], gains[c + 1], gainStep);
    let before = marginAt(square, gains[c], 0, 0, rules);
    for (let i = 1; i <= n; i++) {
      const g = lerp(gains[c], gains[c + 1], i / n);
      const after = marginAt(square, g, i / n, 0, rules);
      if (before > 0 !== after > 0) found.push(lerp(lerp(gains[c], gains[c + 1], (i - 1) / n), g, before / (before - after)));
      before = after;
    }
  }
  return found;
}

/**
 * The boundary over the whole grid. `rows[r][c]` is the cell at length r and gain c as { w, mass }, or null; `gains` are the
 * columns' values of g. Inside each square of four neighbouring cells w and M are interpolated in both directions, the margin
 * is worked out on a grid `gainStep` apart along g and `rowSteps` to a row, and the line is where it is zero.
 * Returns { lines, squares }: polylines of [column, row] points, and how many squares had all four of their cells.
 */
export function predictedBoundary({ gains, rows, benefit, cost, gainStep, rowSteps }) {
  const rules = { benefit, cost };
  const segments = [];
  let squares = 0;
  for (let r = 0; r + 1 < rows.length; r++) {
    for (let c = 0; c + 1 < gains.length; c++) {
      const square = { bl: rows[r][c], br: rows[r][c + 1], tl: rows[r + 1][c], tr: rows[r + 1][c + 1] };
      if (!(square.bl && square.br && square.tl && square.tr)) continue;
      squares++;
      const [g0, g1] = [gains[c], gains[c + 1]];
      const nG = stepsAcross(g0, g1, gainStep);
      const grid = Array.from({ length: rowSteps + 1 }, (_, j) => Array.from({ length: nG + 1 }, (_, i) => marginAt(square, lerp(g0, g1, i / nG), i / nG, j / rowSteps, rules)));
      for (const [from, to] of marchingSquares(grid, 0)) {
        segments.push([from, to].map(([x, y]) => [c + x / nG, r + y / rowSteps]));
      }
    }
  }
  return { lines: joinSegments(segments), squares };
}

/** The g at a position among the gains: 1.25 is a quarter of the way from the second to the third. */
export function gainAt(gains, column) {
  const i = Math.min(Math.max(Math.floor(column), 0), gains.length - 2);
  return lerp(gains[i], gains[i + 1], column - i);
}

/** The boundary of a sweep's summary: the cells' own w and M, the sweep's rules and the fine grid from the config. */
export function boundaryOf(summary) {
  const { killerGain: gains, meanPartnershipSeconds: lengths } = summary.sweep.axes;
  const { benefit, cost } = summary.sweep.rules;
  const { gainStep, rowSteps } = summary.boundary ?? {};
  if (!(gainStep > 0) || !(rowSteps >= 1)) return { lines: [], squares: 0 }; // the summary does not say how fine, so there is nothing to find it on
  const rows = lengths.map((l) => gains.map((g) => measured(summary.cells.find((cell) => cell.killerGain === g && cell.meanPartnership === l))));
  return predictedBoundary({ gains, rows, benefit, cost, gainStep, rowSteps });
}
