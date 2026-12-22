// The predicted boundary: where w meets its threshold, with what was measured (w and M) interpolated between the cells and the
// threshold worked out from it, and not the margin joined by straight lines.
import test from "node:test";
import assert from "node:assert/strict";
import { threshold as serverThreshold } from "@arena/experiments/theory";
import { boundaryOf, crossingsAlongRow, gainAt, measured, predictedBoundary, threshold } from "../src/lab/boundary.js";
import { makeSummary } from "./fixture.js";

// The real smoke sweep (npm run lab -- sweep --preset smoke, at commit ce73226, config ebfe457b7efe4763): two seeds, five
// generations, the corners of the grid. What each cell measured, pooled over its seeds, and the gifts' rules.
const RULES = { benefit: 24, cost: 12 };
const SMOKE = {
  15: [
    { w: 0.3779527559055118, mass: 349.1839751961672 }, // killerGain 0
    { w: 0.3952254641909814, mass: 362.50295931271006 }, // killerGain 1
  ],
  240: [
    { w: 0.8187951807228916, mass: 371.5168624034034 },
    { w: 0.8142493638676844, mass: 351.50273403495515 },
  ],
};
const GAINS = [0, 1];
const STEP = 0.005;

test("the threshold is the server's: 1 - (b - c) / (b + g M)", () => {
  for (const [benefit, cost, killerGain, partnerMass] of [[24, 12, 0, 300], [24, 12, 1, 351.5], [24, 12, 0.12, 365], [10, 2, 0.5, 40], [24, 12, 0.05, 1e4]]) {
    const args = { benefit, cost, killerGain, partnerMass };
    assert.equal(threshold(args), serverThreshold(args), JSON.stringify(args));
  }
  assert.equal(threshold({ ...RULES, killerGain: 0, partnerMass: 300 }), 0.5, "with nothing to gain by eating, half of what a gift is worth");
});

test("with the smoke data at 240 s the boundary crosses near killerGain 0.12, not 0.68", () => {
  const [at] = crossingsAlongRow({ gains: GAINS, cells: SMOKE[240], ...RULES, gainStep: STEP });
  assert.equal(crossingsAlongRow({ gains: GAINS, cells: SMOKE[240], ...RULES, gainStep: STEP }).length, 1);
  assert.ok(Math.abs(at - 0.12) < 0.02, `crosses at ${at}`);

  // what was done before: the margin at each cell, and a straight line between them
  const margin = (cell, g) => cell.w - threshold({ ...RULES, killerGain: g, partnerMass: cell.mass });
  const [m0, m1] = [margin(SMOKE[240][0], 0), margin(SMOKE[240][1], 1)];
  const straight = m0 / (m0 - m1);
  assert.ok(Math.abs(straight - 0.67) < 0.02, `a straight line through the margins crosses at ${straight}`);
  assert.ok(at < straight - 0.5, "which is far from it");

  // and the crossing is a solution of the equation it is meant to solve: w and M at that g, between the two cells, make w the threshold
  const t = at;
  const w = SMOKE[240][0].w + (SMOKE[240][1].w - SMOKE[240][0].w) * t;
  const mass = SMOKE[240][0].mass + (SMOKE[240][1].mass - SMOKE[240][0].mass) * t;
  assert.ok(Math.abs(w - threshold({ ...RULES, killerGain: t, partnerMass: mass })) < 1e-4, "w equals the threshold there");
});

test("at 15 s the smoke data never reaches its threshold, so there is no crossing", () => {
  assert.deepEqual(crossingsAlongRow({ gains: GAINS, cells: SMOKE[15], ...RULES, gainStep: STEP }), []);
});

test("the crossing does not depend on how fine the grid is, beyond the grid's own step", () => {
  const at = (gainStep) => crossingsAlongRow({ gains: GAINS, cells: SMOKE[240], ...RULES, gainStep })[0];
  for (const step of [0.05, 0.01, 0.002, 0.0005]) assert.ok(Math.abs(at(step) - at(0.0001)) < step * 0.1 + 1e-6, `step ${step}: ${at(step)} against ${at(0.0001)}`);
});

test("with more cells along a row, a stretch needs both its cells, and each stretch has its own crossing", () => {
  // g = 0, 0.05, 1: a row that is above its threshold at 0 and 0.05 and below it at 1, so one crossing, after 0.05
  const row = [{ w: 0.82, mass: 370 }, { w: 0.82, mass: 369 }, { w: 0.81, mass: 351 }];
  const found = crossingsAlongRow({ gains: [0, 0.05, 1], cells: row, ...RULES, gainStep: STEP });
  assert.equal(found.length, 1);
  assert.ok(found[0] > 0.05 && found[0] < 0.2, `${found[0]}`);
  assert.deepEqual(crossingsAlongRow({ gains: [0, 0.05, 1], cells: [row[0], null, row[2]], ...RULES, gainStep: STEP }), [], "no cell in the middle, no stretch");
  assert.deepEqual(crossingsAlongRow({ gains: [0], cells: [row[0]], ...RULES, gainStep: STEP }), [], "one cell has no stretch");
  // below the threshold at 0, above it at 1 (w grows with g here): the crossing is found in that direction too
  const up = crossingsAlongRow({ gains: GAINS, cells: [{ w: 0.3, mass: 300 }, { w: 0.99, mass: 300 }], ...RULES, gainStep: STEP });
  assert.equal(up.length, 1);
  assert.ok(up[0] > 0 && up[0] < 1);
});

test("the boundary over a grid is a line from where it leaves the first column to where it reaches the top row", () => {
  const rows = [SMOKE[15], SMOKE[240]];
  const { lines, squares } = predictedBoundary({ gains: GAINS, rows, ...RULES, gainStep: STEP, rowSteps: 20 });
  assert.equal(squares, 1);
  assert.equal(lines.length, 1);
  const line = lines[0];
  const [a, b] = [line[0], line.at(-1)].sort((p, q) => p[1] - q[1]);
  assert.ok(Math.abs(a[0]) < 1e-9, "it starts at the first column");
  assert.ok(a[1] > 0 && a[1] < 1, `on the left edge, between the rows: ${a[1]}`);
  assert.ok(Math.abs(b[1] - 1) < 1e-9, "and ends on the top row");
  assert.ok(Math.abs(gainAt(GAINS, b[0]) - crossingsAlongRow({ gains: GAINS, cells: SMOKE[240], ...RULES, gainStep: STEP })[0]) < 1e-3, "at the gain that the row's own crossing gives");
  for (const [column, row] of line) {
    assert.ok(column >= 0 && column <= 1 && row >= 0 && row <= 1, "inside the grid");
    // every point is a point where w, interpolated both ways, meets the threshold
    const g = gainAt(GAINS, column);
    const at = (key) => {
      const [bl, br, tl, tr] = [rows[0][0], rows[0][1], rows[1][0], rows[1][1]];
      return (1 - row) * ((1 - column) * bl[key] + column * br[key]) + row * ((1 - column) * tl[key] + column * tr[key]);
    };
    assert.ok(Math.abs(at("w") - threshold({ ...RULES, killerGain: g, partnerMass: at("mass") })) < 2e-3, `at [${column}, ${row}]`);
  }
});

test("a position among the gains is a gain in proportion, whatever the gains are", () => {
  assert.equal(gainAt([0, 1], 0.25), 0.25);
  assert.equal(gainAt([0, 0.05, 1], 0.5), 0.025);
  assert.ok(Math.abs(gainAt([0, 0.05, 1], 1.5) - 0.525) < 1e-12, "halfway from 0.05 to 1");
  assert.equal(gainAt([0, 0.05, 1], 2), 1);
  assert.equal(gainAt([0, 0.05, 1], 0), 0);
  // on the uneven grid the crossing of a row is in the second stretch, nearer its start, as in value and not as in count
  const row = [{ w: 0.82, mass: 370 }, { w: 0.82, mass: 369 }, { w: 0.81, mass: 351 }];
  const { lines } = predictedBoundary({ gains: [0, 0.05, 1], rows: [row, row], ...RULES, gainStep: STEP, rowSteps: 4 });
  assert.equal(lines.length, 1);
  const [column] = lines[0][0];
  assert.ok(column > 1 && column < 1.25, `${column} columns along: a tenth of the way from 0.05 to 1, not halfway`);
  assert.ok(Math.abs(gainAt([0, 0.05, 1], column) - crossingsAlongRow({ gains: [0, 0.05, 1], cells: row, ...RULES, gainStep: STEP })[0]) < 1e-9);
});

test("a square with a cell missing has no line, and is not counted", () => {
  const rows = [SMOKE[15], [SMOKE[240][0], null]];
  assert.deepEqual(predictedBoundary({ gains: GAINS, rows, ...RULES, gainStep: STEP, rowSteps: 20 }), { lines: [], squares: 0 });
  assert.deepEqual(predictedBoundary({ gains: GAINS, rows: [SMOKE[240]], ...RULES, gainStep: STEP, rowSteps: 20 }), { lines: [], squares: 0 }, "one row has no squares");
  const same = [SMOKE[240], SMOKE[240].map((c) => ({ ...c }))];
  assert.equal(predictedBoundary({ gains: GAINS, rows: same, ...RULES, gainStep: STEP, rowSteps: 20 }).lines.length, 1, "the same row twice: a line straight across, at the row's own crossing");
});

test("lines in neighbouring squares are one line", () => {
  // three columns whose rows both cross once: the crossing is in the second square, and the lines of both rows' squares meet there
  const rows = [
    [{ w: 0.9, mass: 360 }, { w: 0.9, mass: 360 }, { w: 0.3, mass: 360 }],
    [{ w: 0.9, mass: 360 }, { w: 0.9, mass: 360 }, { w: 0.3, mass: 360 }],
    [{ w: 0.9, mass: 360 }, { w: 0.5, mass: 360 }, { w: 0.3, mass: 360 }],
  ];
  const { lines, squares } = predictedBoundary({ gains: [0, 0.3, 1], rows, ...RULES, gainStep: STEP, rowSteps: 10 });
  assert.equal(squares, 4);
  assert.equal(lines.length, 1, `${lines.length} lines`);
  assert.ok(lines[0].length > 4, "made of more than a straight piece");
});

test("a summary gives its boundary from the cells' w and M, the sweep's rules and the config's fine grid", () => {
  const s = makeSummary({ gains: [0, 0.05, 1], lengths: [15, 240] });
  assert.ok(Number.isFinite(s.boundary.gainStep) && s.boundary.gainStep > 0, "the summary says how fine");
  assert.ok(Number.isInteger(s.boundary.rowSteps) && s.boundary.rowSteps >= 1);
  const { squares } = boundaryOf(s);
  assert.equal(squares, 2);
  for (const cell of s.cells) {
    const m = measured(cell);
    assert.deepEqual(m, { w: cell.theory.w.value, mass: cell.theory.partnerMass });
  }
  assert.equal(measured({ theory: { w: { value: null }, partnerMass: 3 } }), null);
  assert.equal(measured({ theory: null }), null);
  assert.equal(measured(undefined), null);
  // the fixture's cells all have a w of about 0.4 at 15 s and 0.95 at 240 s, and a threshold of 0.5 at 0 rising with the gain
  const none = makeSummary({ gains: [0, 1], lengths: [15, 240], finished: 0, partial: 0 });
  assert.equal(boundaryOf(none).squares, 0);
});
