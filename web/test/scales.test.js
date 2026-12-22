import test from 'node:test';
import assert from 'node:assert/strict';
import { linear, niceDomain, ticks } from '../src/lab/scales.js';

const near = (a, b, message = '') => assert.ok(Math.abs(a - b) < 1e-9, `${message} ${a} is not ${b}`);

test('a linear scale maps the ends of the domain to the ends of the range, in either direction', () => {
  const up = linear([0, 10], [100, 200]);
  assert.deepEqual([up(0), up(5), up(10)], [100, 150, 200]);
  const down = linear([0, 1], [300, 20]);
  assert.deepEqual([down(0), down(1), down(0.5)], [300, 20, 160]);
  near(linear([-2, 2], [0, 1])(0), 0.5);
});

test('a flat domain goes to the middle of the range, not to NaN', () => {
  assert.equal(linear([3, 3], [0, 100])(3), 50);
  assert.equal(linear([0, 0], [10, 20])(7), 15);
});

test('ticks are round numbers inside the range', () => {
  assert.deepEqual(ticks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(ticks(0, 300, 6), [0, 50, 100, 150, 200, 250, 300]);
  assert.deepEqual(ticks(0, 4, 6), [0, 1, 2, 3, 4]);
  assert.deepEqual(ticks(3, 3), [3]);
  assert.deepEqual(ticks(NaN, 1), []);
  for (const t of ticks(0.13, 0.87, 5)) assert.ok(t >= 0.13 && t <= 0.87);
});

test('ticks are not smeared by floating point, and there is no negative zero', () => {
  for (const t of ticks(0, 1, 10)) assert.ok(String(t).length <= 4, String(t));
  for (const t of ticks(-0.5, 0.5, 10)) assert.ok(String(t).length <= 5 && !Object.is(t, -0), String(t));
  assert.ok(ticks(-1, 1, 4).every((t) => !Object.is(t, -0)));
  assert.deepEqual(ticks(-1, 1, 4), [-1, -0.5, 0, 0.5, 1]);
});

test('a nice domain has round ends and holds the numbers', () => {
  assert.deepEqual(niceDomain(0.013, 0.87), [0, 1]);
  assert.deepEqual(niceDomain(12, 340), [0, 400], 'rounded outwards, to steps of 100');
  assert.deepEqual(niceDomain(0.31, 0.74), [0.3, 0.8], 'and with no floating point error in the ends');
  const [a, b] = niceDomain(3.1, 7.9);
  assert.ok(a <= 3.1 && b >= 7.9);
  assert.deepEqual(niceDomain(0, 0), [0, 1]);
  assert.deepEqual(niceDomain(5, 5), [0, 5]);
});
