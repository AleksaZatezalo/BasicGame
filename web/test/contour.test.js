import test from "node:test";
import assert from "node:assert/strict";
import { contour, joinSegments, marchingSquares } from "../src/lab/contour.js";

const close = (a, b) => Math.abs(a - b) < 1e-9;

test("where a field that rises across the grid crosses zero is a straight line, at the right place", () => {
  // value = x - 1.5: zero at x = 1.5 for every row
  const grid = [0, 1, 2].map(() => [-1.5, -0.5, 0.5, 1.5]);
  const lines = contour(grid, 0);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].every(([x]) => close(x, 1.5)), JSON.stringify(lines));
  assert.deepEqual(lines[0].map(([, y]) => y).sort((a, b) => a - b), [0, 1, 2]);
});

test("the crossing is placed by interpolation between the grid points", () => {
  const across = marchingSquares([[-1, 3], [-1, 3]], 0);
  assert.equal(across.length, 1);
  assert.ok(across[0].every(([x]) => close(x, 0.25)), "a quarter of the way from -1 to 3");
  // only the bottom left corner is below: the line runs from the left edge, a quarter down, to the bottom edge, three quarters along
  const [[x1, y1], [x2, y2]] = marchingSquares([[1, 1], [-3, 1]], 0)[0];
  assert.ok(close(x1, 0) && close(y1, 0.25) && close(x2, 0.75) && close(y2, 1), JSON.stringify([[x1, y1], [x2, y2]]));
});

test("the level can be anything, and a field entirely on one side has no line", () => {
  assert.equal(marchingSquares([[1, 2], [3, 4]], 0).length, 0);
  assert.equal(marchingSquares([[1, 2], [3, 4]], 10).length, 0);
  assert.equal(marchingSquares([[1, 2], [3, 4]], 2.5).length, 1);
  assert.equal(marchingSquares([[0, 0], [0, 0]], 0).length, 0, "all equal to the level counts as one side");
});

test("a square with a missing corner has no line, though its neighbours do", () => {
  const hole = [
    [-1, 1, 1],
    [-1, null, 1],
    [-1, 1, 1],
  ];
  assert.deepEqual(marchingSquares(hole, 0), [], "every square of this grid has the missing point as a corner");
  const edge = [
    [-1, 1, 1, 1],
    [-1, 1, 1, null],
    [-1, 1, 1, 1],
  ];
  assert.equal(marchingSquares(edge, 0).length, 2, "the two squares on the left have lines; the two on the right have a corner missing");
  const joined = contour(edge, 0);
  assert.equal(joined.length, 1, "and the lines meet");
  assert.equal(joined[0].length, 3);
  assert.deepEqual(contour([[NaN, 1], [1, 1]], 0), []);
  assert.deepEqual(contour([], 0), []);
  assert.deepEqual(contour([[1, 2, 3]], 0), [], "one row has no squares");
});

test("a corner of the grid cut off gives one short line, and a ring around a peak closes on itself", () => {
  const corner = contour([[1, -1], [-1, -1]], 0);
  assert.equal(corner.length, 1);
  assert.equal(corner[0].length, 2);
  const peak = [
    [-1, -1, -1],
    [-1, 1, -1],
    [-1, -1, -1],
  ];
  const ring = contour(peak, 0);
  assert.equal(ring.length, 1, "four segments make one line");
  assert.equal(ring[0].length, 5, "which comes back to where it started");
  assert.deepEqual(ring[0][0], ring[0][4]);
});

test("where corners alternate, the middle decides how the lines go", () => {
  const shape = (grid, level = 0) => marchingSquares(grid, level).map((s) => s.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).sort().join(" ")).sort();
  // top right and bottom left above. The middle (the average) is above too: they are joined, and the lines cut off the low corners.
  assert.deepEqual(shape([[-1, 3], [3, -1]]), ["0.00,0.25 0.25,0.00", "0.75,1.00 1.00,0.75"]);
  // The middle is below: the high corners are cut off from each other instead.
  assert.deepEqual(shape([[-3, 1], [1, -3]]), ["0.00,0.75 0.25,1.00", "0.75,0.00 1.00,0.25"]);
  // top left and bottom right above, middle above: the low corners (top right, bottom left) are cut off
  assert.deepEqual(shape([[3, -1], [-1, 3]]), ["0.00,0.75 0.25,1.00", "0.75,0.00 1.00,0.25"]);
  // and with the middle below, the high ones (top left, bottom right)
  assert.deepEqual(shape([[1, -3], [-3, 1]]), ["0.00,0.25 0.25,0.00", "0.75,1.00 1.00,0.75"]);
});

test("segments that meet are chained, in whichever order they come", () => {
  const a = [[0, 0], [1, 0]];
  const b = [[1, 0], [1, 1]];
  const c = [[1, 1], [2, 1]];
  for (const order of [[a, b, c], [c, a, b], [b, c, a], [a, c, b]]) {
    const lines = joinSegments(order);
    assert.equal(lines.length, 1);
    const ends = [lines[0][0], lines[0].at(-1)].map((p) => p.join(",")).sort();
    assert.deepEqual(ends, ["0,0", "2,1"]);
    assert.equal(lines[0].length, 4);
  }
  assert.equal(joinSegments([a, c]).length, 2, "apart, they are two lines");
  assert.deepEqual(joinSegments([]), []);
});

test("a bend of the boundary across several squares is one line through them", () => {
  // a 3 x 4 field whose zero line steps across the grid
  const field = [
    [-1, -1, 1, 1],
    [-1, 1, 1, 1],
    [1, 1, 1, 1],
  ];
  const lines = contour(field, 0);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length >= 4);
  for (const [x, y] of lines[0]) assert.ok(x >= 0 && x <= 3 && y >= 0 && y <= 2);
});

test("two lines that pass close to each other are two lines, not one", () => {
  // the level is crossed at 0.6 and at 1.4 along the row: different points, though both are nearest to the middle column
  const lines = contour([[-0.6, 0.4, -0.6], [-0.6, 0.4, -0.6]]);
  assert.equal(lines.length, 2);
  const xs = lines.map((l) => l.map(([x]) => Math.round(x * 100) / 100)).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(xs, [[0.6, 0.6], [1.4, 1.4]]);
});
