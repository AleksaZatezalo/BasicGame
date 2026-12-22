import test from 'node:test';
import assert from 'node:assert/strict';
import { zeroContour } from '../src/lab/contour.js';

const near = (a, b, message = '') => assert.ok(Math.abs(a - b) < 1e-9, `${message} ${a} is not ${b}`);

test('a grid that does not change sign has no line', () => {
  assert.deepEqual(zeroContour([[1, 2], [3, 4]]), []);
  assert.deepEqual(zeroContour([[-1, -2], [-3, -4]]), []);
  assert.deepEqual(zeroContour([]), []);
  assert.deepEqual(zeroContour([[1]]), [], 'one cell has no square to look at');
});

test('where the sign changes between two columns, the line is straight between the cell centres', () => {
  const [line] = zeroContour([[-1, 1], [-1, 1]]);
  assert.equal(line.length, 2);
  const xs = line.map(([x]) => x);
  xs.forEach((x) => near(x, 0.5));
  assert.deepEqual(line.map(([, y]) => y).sort(), [0, 1], 'from one row to the other');
});

test('the crossing is interpolated: nearer the cell whose value is nearer zero', () => {
  const [line] = zeroContour([[-1, 3], [-1, 3]]);
  line.forEach(([x]) => near(x, 0.25));
  const [rows] = zeroContour([[-2, -2], [2, 2]]);
  rows.forEach(([, y]) => near(y, 0.5));
  const [skew] = zeroContour([[-1, -1], [9, 9]]);
  skew.forEach(([, y]) => near(y, 0.1));
});

test('a square with a cell that has no number is not looked at', () => {
  assert.deepEqual(zeroContour([[-1, 1], [-1, null]]), []);
  assert.deepEqual(zeroContour([[-1, 1], [undefined, 1]]), []);
  assert.deepEqual(zeroContour([[-1, 1], [-1, NaN]]), []);
  // the square that is complete still has its line
  const lines = zeroContour([[-1, 1, null], [-1, 1, null], [-1, 1, 1]]);
  assert.equal(lines.length, 1);
});

test('a lone cell of the other sign is ringed by a closed line', () => {
  const lines = zeroContour([[-1, -1, -1], [-1, 1, -1], [-1, -1, -1]]);
  assert.equal(lines.length, 1);
  const [ring] = lines;
  assert.deepEqual(ring[0], ring.at(-1), 'it closes');
  assert.equal(ring.length, 5, 'four sides of a diamond around the cell');
  for (const [x, y] of ring) near(Math.abs(x - 1) + Math.abs(y - 1), 0.5, 'half a cell from the centre');
});

test('lines from squares that touch are joined into one', () => {
  const lines = zeroContour([[-1, 1], [-1, 1], [-1, 1]]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, 3);
  assert.deepEqual(lines[0].map(([, y]) => y).sort((a, b) => a - b), [0, 1, 2]);
});

test('a saddle is cut by the sign of its middle', () => {
  // the corners that are negative are cut off from the rest when the middle is positive
  const positive = zeroContour([[2, -1], [-1, 2]]);
  assert.equal(positive.length, 2);
  assert.ok(positive.every((l) => l.length === 2));
  for (const [[ax, ay], [bx, by]] of positive) {
    const nearTopRight = ax > 0.5 && bx > 0.5 ? ay < 0.5 && by < 0.5 : false;
    const nearBottomLeft = ax < 0.5 && bx < 0.5 ? ay > 0.5 && by > 0.5 : false;
    assert.ok(nearTopRight || nearBottomLeft, 'each piece cuts off a negative corner');
  }
  const negative = zeroContour([[1, -2], [-2, 1]]);
  assert.equal(negative.length, 2);
  for (const [[ax, ay], [bx, by]] of negative) {
    const nearTopLeft = ax < 0.5 && bx < 0.5 ? ay < 0.5 && by < 0.5 : false;
    const nearBottomRight = ax > 0.5 && bx > 0.5 ? ay > 0.5 && by > 0.5 : false;
    assert.ok(nearTopLeft || nearBottomRight, 'each piece cuts off a positive corner');
  }
});

test('a cell that is exactly zero counts as not above zero: the line runs through it when a neighbour is above', () => {
  const [line] = zeroContour([[0, 1], [0, 1]]);
  line.forEach(([x]) => near(x, 0, 'the crossing is at the cell that is zero'));
  assert.deepEqual(zeroContour([[0, -1], [0, -1]]), [], 'zero and a negative are on the same side');
  assert.deepEqual(zeroContour([[0, 0], [0, 0]]), []);
  const [other] = zeroContour([[-1, 0], [-1, 1]]);
  other.forEach(([x, y]) => assert.ok(Number.isFinite(x) && Number.isFinite(y)));
});
