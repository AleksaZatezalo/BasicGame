import test from 'node:test';
import assert from 'node:assert/strict';
import { fixed, gainLabel, mass, measure, partnershipLabel, seconds, signed, withInterval } from '../src/lab/format.js';
import { fileName } from '../src/lab/download.js';

test('a number that is missing is an en dash, whatever kind of missing', () => {
  for (const f of [fixed, signed, seconds, mass, gainLabel, measure]) {
    for (const missing of [null, undefined, NaN, Infinity]) assert.equal(f(missing), '–', `${f.name}(${missing})`);
  }
  assert.equal(withInterval(null, 0, 1), '–');
});

test('a signed number says its sign, and none when it rounds to nothing', () => {
  assert.equal(signed(0.123), '+0.12');
  assert.equal(signed(-0.456), '−0.46');
  assert.equal(signed(-0.004), '0.00');
  assert.equal(signed(0), '0.00');
  assert.equal(signed(2.5, 1), '+2.5');
});

test('a value with its interval, or alone when there is no interval', () => {
  assert.equal(withInterval(0.5, 0.4, 0.6), '0.500 [0.400, 0.600]');
  assert.equal(withInterval(0.5, null, null), '0.500');
  assert.equal(withInterval(0.5, 0.4, null), '0.500');
  assert.equal(withInterval(12.3456, 11, 13, 1), '12.3 [11.0, 13.0]');
});

test('time is written the way it is read', () => {
  assert.equal(seconds(0), '0 s');
  assert.equal(seconds(4), '4 s');
  assert.equal(seconds(15), '15 s');
  assert.equal(seconds(90), '90 s');
  assert.equal(seconds(240), '4 min');
  assert.equal(seconds(150), '2.5 min');
  assert.equal(seconds(3900), '1 h 05 min');
});

test('how long partnerships last: a number of seconds, or never', () => {
  assert.equal(partnershipLabel(60), '60 s');
  assert.equal(partnershipLabel(null), 'never ends');
  assert.equal(partnershipLabel(Infinity), 'never ends');
});

test('masses are whole numbers, gains as they are, and a measure has as few digits as read well', () => {
  assert.equal(mass(341.6), '342');
  assert.equal(gainLabel(0.25), '0.25');
  assert.equal(gainLabel(0), '0');
  assert.equal(measure(0.12345, [0, 1]), '0.123');
  assert.equal(measure(1234.6, null), '1235');
  assert.equal(measure(12.34, null), '12.3');
  assert.equal(measure(1.234, null), '1.23');
});

test('a file name is safe whatever the parts are', () => {
  assert.equal(fileName('Smoke test', 'share:TFT', 'map'), 'smoke-test-share-tft-map');
  assert.equal(fileName('a/b\\c', '  ', 'x?'), 'a-b-c-x');
  assert.equal(fileName('gain-0.25'), 'gain-0.25');
});
