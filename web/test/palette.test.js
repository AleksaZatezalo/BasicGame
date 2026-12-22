import test from 'node:test';
import assert from 'node:assert/strict';
import { CAUSE_STYLE, INCOME_STYLE, STRATEGY_STYLE, contrast, luminance, scaleColor, scaleStops, strategyStyle, textOn } from '../src/lab/palette.js';

test('the map scale runs from dark to light, so that it reads in greyscale and for the common kinds of colour blindness', () => {
  assert.equal(scaleColor(0), '#440154');
  assert.equal(scaleColor(1), '#fde725');
  let before = -1;
  for (let i = 0; i <= 100; i++) {
    const l = luminance(scaleColor(i / 100));
    assert.ok(l > before, `lightness rises at ${i}%`);
    before = l;
  }
});

test('a position off the scale, or not a number, is the nearest end', () => {
  assert.equal(scaleColor(-3), scaleColor(0));
  assert.equal(scaleColor(7), scaleColor(1));
  assert.equal(scaleColor(NaN), scaleColor(0));
  assert.equal(scaleStops(5).length, 5);
  assert.equal(scaleStops(5)[0], scaleColor(0));
});

test('the numbers written on the map can be read on every colour of it', () => {
  for (let i = 0; i <= 200; i++) {
    const fill = scaleColor(i / 200);
    assert.ok(contrast(fill, textOn(fill)) >= 4.5, `${fill}: ${contrast(fill, textOn(fill)).toFixed(2)}`);
  }
});

test('contrast is a ratio from 1 to 21, the same either way round', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21);
  assert.equal(contrast('#777777', '#777777'), 1);
  assert.equal(contrast('#123456', '#fedcba'), contrast('#fedcba', '#123456'));
});

test('each strategy has its own colour and its own dash pattern, and the colours are the Okabe-Ito ones', () => {
  const okabeIto = new Set(['#000000', '#e69f00', '#56b4e9', '#009e73', '#f0e442', '#0072b2', '#d55e00', '#cc79a7']);
  const entries = Object.values(STRATEGY_STYLE);
  assert.equal(new Set(entries.map((s) => s.color)).size, entries.length);
  assert.equal(new Set(entries.map((s) => s.dash)).size, entries.length, 'colour is never the only difference');
  for (const s of entries) assert.ok(okabeIto.has(s.color), s.color);
  for (const s of [...Object.values(CAUSE_STYLE), ...Object.values(INCOME_STYLE)]) assert.ok(okabeIto.has(s.color) || s.color === '#9aa4b5', s.color);
});

test('a strategy that has no style of its own gets one that is not another strategy’s', () => {
  const style = strategyStyle('SOMETHING_NEW', 1);
  assert.ok(style.color && typeof style.dash === 'string');
  assert.ok(!Object.values(STRATEGY_STYLE).some((s) => s.color === style.color));
  assert.equal(strategyStyle('TFT').color, STRATEGY_STYLE.TFT.color);
});
