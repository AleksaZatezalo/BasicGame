// Where the cells go along an axis: to scale where the values are uneven, in cells of one size where they are even.
import test from "node:test";
import assert from "node:assert/strict";
import { alongCentres, axisLayout, axisPositions, cellEdges } from "../src/lab/grid.js";

const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-9, `${message ?? ""} ${a} against ${b}`);
const widths = (edges) => edges.slice(1).map((e, i) => e - edges[i]);

test("values that are evenly spaced give cells of one size, exactly, as they always did", () => {
  for (const [values, scale] of [[[0, 0.25, 0.5, 0.75, 1], "linear"], [[15, 30, 60, 120, 240], "log"], [[0, 1], "linear"], [[15, 240], "log"], [[0, 0.5, 1], "linear"], [[15, 60, 240], "log"]]) {
    const size = values.length * 124;
    const { centres, edges, toScale } = axisLayout(values, scale, size);
    assert.equal(toScale, false, `${values}`);
    assert.deepEqual(edges, values.map((_, i) => i * 124).concat(size), `${values}: exactly the cells of one size, with no rounding left over`);
    assert.deepEqual(centres, values.map((_, i) => i * 124 + 62));
  }
  assert.deepEqual(axisLayout([0.5], "linear", 168), { centres: [84], edges: [0, 168], toScale: false }, "one value has the whole axis");
});

test("killerGain is laid out as it is: cells nearer each other where the values are", () => {
  const { centres, edges, toScale } = axisLayout([0, 0.05, 1], "linear", 504);
  assert.equal(toScale, true);
  const k = 504 / 1.5; // from 0.025 before the first to 0.475 beyond the last... in units of the axis, 1.5 across
  const [w0, w1, w2] = widths(edges);
  close(w0, 0.05 * k, "the first cell reaches as far beyond 0 as the second is from it");
  close(w1, 0.5 * k, "the middle one is halfway to each neighbour");
  close(w2, 0.95 * k, "the last reaches as far beyond 1 as 0.05 is from 1");
  close(edges.at(-1), 504);
  close(centres[1] - centres[0], 0.05 * k, "0.05 is a twentieth of the way from 0 to 1");
  close(centres[2] - centres[1], 0.95 * k);
  assert.ok(centres.every((c, i) => c > edges[i] && c < edges[i + 1]), "each value is inside its cell");
  // a gain of 0.12 is where it is on the axis: 0.07 beyond 0.05
  close(alongCentres(centres, 1 + (0.12 - 0.05) / (1 - 0.05)), centres[0] + 0.12 * k);
});

test("a length is laid out by its logarithm, so that ratios are what is spaced", () => {
  const { centres, edges, toScale } = axisLayout([15, 60, 240, 480], "log", 400);
  assert.equal(toScale, true);
  close(centres[1] - centres[0], centres[2] - centres[1], "15 to 60 and 60 to 240 are both a factor of four");
  close((centres[3] - centres[2]) * 2, centres[1] - centres[0], "240 to 480 is a factor of two: half as far");
  assert.ok(widths(edges).every((w) => w > 0));
  close(edges.at(-1), 400);
});

test("a length that never ends is a place one step after the last, as far on as the last two are apart", () => {
  assert.deepEqual(axisPositions([15, 240, "never"], "log").map((p) => Math.round(p * 1e9) / 1e9), [Math.log(15), Math.log(240), Math.log(240) + Math.log(16)].map((p) => Math.round(p * 1e9) / 1e9));
  assert.equal(axisLayout([15, 240, "never"], "log", 372).toScale, false, "and then they are even");
  const { centres, toScale } = axisLayout([15, 30, 480, "never"], "log", 400);
  assert.equal(toScale, true);
  assert.ok(centres[3] > centres[2], "after the last length");
  close(centres[3] - centres[2], centres[2] - centres[1], "by as much as the last two lengths are apart");
  assert.deepEqual(axisPositions(["never"], "log"), [1], "alone it is a place like any other");
  assert.equal(axisLayout(["never"], "log", 100).edges.length, 2);
});

test("values that are not on the scale, or do not increase, are laid out evenly in the order given", () => {
  for (const [values, scale] of [[[1, 0, 0.5], "linear"], [[0, 0, 1], "linear"], [[0, null, 1], "linear"], [[60, 15, 240], "log"], [[15, 15, 60], "log"], [[15, 0, 60], "log"], [[15, -1, 60], "log"], [["a", "b", "c"], "log"]]) {
    const { edges, toScale } = axisLayout(values, scale, 300);
    assert.equal(toScale, false, JSON.stringify(values));
    assert.deepEqual(edges, [0, 100, 200, 300], JSON.stringify(values));
  }
  assert.equal(axisPositions([15, "soon"], "log"), null);
  assert.equal(axisPositions([0, "1"], "linear"), null);
});

test("the edges are halfway between neighbours, and the ends reach as far as their neighbour does", () => {
  assert.deepEqual(cellEdges([0, 1, 3]), [-0.5, 0.5, 2, 4]);
  assert.deepEqual(cellEdges([5]), [4.5, 5.5]);
  assert.deepEqual(cellEdges([2, 4]), [1, 3, 5]);
});

test("a place between two values is reached from one centre to the next in proportion, and the ends are the ends", () => {
  const centres = [10, 20, 60];
  assert.equal(alongCentres(centres, 0), 10);
  assert.equal(alongCentres(centres, 0.5), 15);
  assert.equal(alongCentres(centres, 1), 20);
  assert.equal(alongCentres(centres, 1.25), 30);
  assert.equal(alongCentres(centres, 2), 60);
  assert.equal(alongCentres([7], 0), 7, "one value");
  assert.equal(alongCentres(centres, 5), 60 + 40 * 3, "(and beyond the last it goes on in the same proportion, which a boundary never asks for)");
});
