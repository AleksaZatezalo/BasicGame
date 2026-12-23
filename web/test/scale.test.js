import test from "node:test";
import assert from "node:assert/strict";
import { clamp, formatDuration, formatMetric, formatPercent, formatSeconds, formatSigned, formatValue, niceCeil, niceStep, niceTicks, scaleLinear, textWidth, wholeTicks, wrapText, wrapToWidth } from "../src/lab/scale.js";

test("a linear scale maps the domain onto the range, either way up", () => {
  const f = scaleLinear(0, 1, 100, 300);
  assert.deepEqual([f(0), f(0.5), f(1), f(2)], [100, 200, 300, 500]);
  const flip = scaleLinear(0, 10, 50, 0);
  assert.deepEqual([flip(0), flip(10), flip(2.5)], [50, 0, 37.5]);
  assert.equal(scaleLinear(3, 3, 0, 10)(3), 5, "a domain with no width is the middle of the range");
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp(-5, 0, 1), 0);
});

test("steps are 1, 2 or 5 times a power of ten", () => {
  assert.equal(niceStep(1, 4), 0.2, "a quarter rounds to the nearer of 1, 2 and 5 times a power of ten");
  assert.equal(niceStep(100, 5), 20);
  assert.equal(niceStep(0.3, 3), 0.1);
  assert.equal(niceStep(7, 5), 1);
  assert.equal(niceStep(0, 5), 1);
  // each of the three places where the step changes, just under it and just over it
  assert.deepEqual([7.4, 7.6, 17, 18, 37, 38].map((span) => niceStep(span, 5)), [1, 2, 2, 5, 5, 10]);
  for (const span of [0.07, 0.3, 1, 3, 17, 240, 5000]) {
    const step = niceStep(span, 5);
    const mantissa = step / 10 ** Math.floor(Math.log10(step));
    assert.ok([1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-9), `${span}: step ${step}`);
  }
});

test("ticks run from the first nice value at or above the start to the last at or below the end", () => {
  assert.deepEqual(niceTicks(0, 1, 4), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(niceTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(niceTicks(0, 199, 5), [0, 50, 100, 150]);
  assert.deepEqual(niceTicks(0, 240, 6), [0, 50, 100, 150, 200]);
  assert.deepEqual(niceTicks(3, 3), [3]);
  assert.deepEqual(niceTicks(-1, 1, 4), [-1, -0.5, 0, 0.5, 1]);
  const t = niceTicks(0, 0.7, 7);
  assert.ok(t.every((v) => Number.isInteger(Math.round(v * 10))), `${t}: no 0.30000000000000004`);
});

test("ticks for a count are whole numbers, however few there are to show", () => {
  assert.deepEqual(wholeTicks(0, 4), [0, 1, 2, 3, 4], "five generations are not shown at half generations");
  assert.deepEqual(wholeTicks(0, 1), [0, 1]);
  assert.deepEqual(wholeTicks(0, 199, 6), [0, 20, 40, 60, 80, 100, 120, 140, 160, 180]);
  assert.deepEqual(wholeTicks(0, 29, 6), [0, 5, 10, 15, 20, 25]);
  assert.deepEqual(wholeTicks(3, 3), [3]);
  for (const hi of [1, 2, 3, 4, 7, 10, 49, 99, 199, 1000]) assert.ok(wholeTicks(0, hi).every(Number.isInteger), `up to ${hi}`);
  for (const hi of [1, 4, 9, 49, 199]) assert.ok(wholeTicks(0, hi).length <= 11, `up to ${hi}: not crowded`);
});

test("the least nice number that is not below the value", () => {
  assert.deepEqual([0.3, 1, 1.1, 2.2, 3, 4.9, 5.1, 9.9, 10, 130, 0.012].map((x) => niceCeil(x)), [0.5, 1, 2, 2.5, 5, 5, 10, 10, 10, 200, 0.02]);
  assert.equal(niceCeil(0), 1);
  assert.equal(niceCeil(-3), 1);
  assert.equal(niceCeil(NaN), 1);
  assert.equal(niceCeil(Infinity), 1);
  assert.equal(niceCeil(254, [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]), 300, "with finer steps the value is not rounded so far up");
  assert.equal(niceCeil(300, [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]), 300, "and a value on a step stays");
});

test("numbers get the digits their size calls for, and a true minus sign", () => {
  assert.deepEqual([1234.56, 123.4, 12.34, 1.234, 0.1234, 0.01234].map((x) => formatValue(x)), ["1235", "123", "12.3", "1.23", "0.123", "0.012"]);
  assert.equal(formatValue(0.12345, 2), "0.12");
  assert.equal(formatValue(-0.5, 1), "\u22120.5");
  assert.equal(formatValue(-0.0004, 3), "0.000", "not a minus sign in front of nothing");
  assert.deepEqual([formatValue(null), formatValue(undefined), formatValue(NaN), formatValue(Infinity)], ["–", "–", "–", "never"]);
  assert.equal(formatMetric({ scale: [0, 1] }, 0.5), "0.500", "a share has three decimals, always");
  assert.equal(formatMetric({ scale: null }, 254.31), "254");
  assert.equal(formatMetric(undefined, 1.5), "1.50");
  assert.deepEqual([formatSigned(0.32), formatSigned(-0.154), formatSigned(0), formatSigned(null)], ["+0.320", "\u22120.154", "+0.000", "–"]);
  assert.deepEqual([formatPercent(0.4286), formatPercent(0.4286, 1), formatPercent(null)], ["43%", "42.9%", "–"]);
});

test("lengths of time", () => {
  assert.deepEqual([15, 240, 7.46, "never", Infinity, null].map(formatSeconds), ["15 s", "240 s", "7.5 s", "never", "never", "–"]);
  assert.deepEqual([3, 45, 89, 90, 600, 5399, 5400, 86400, 129599, 129600, 400000].map(formatDuration), ["3 s", "45 s", "89 s", "1.5 min", "10.0 min", "90.0 min", "1.5 h", "24.0 h", "36.0 h", "1.5 days", "4.6 days"]);
  assert.deepEqual([null, NaN, Infinity].map(formatDuration), ["–", "–", "–"]);
});

test("text can be wrapped to the width it takes, at spaces, with no line wider than the room unless a word is", () => {
  const sentence = "Strategy shares: mean share of each strategy over the last 2 of 8 generations";
  for (const [room, size, weight] of [[622, 15, 700], [400, 15, 700], [260, 11.5, 400], [140, 11, 400]]) {
    const lines = wrapToWidth(sentence, room, size, weight);
    assert.equal(lines.join(" "), sentence, "nothing is lost or changed");
    for (const line of lines) assert.ok(textWidth(line, size, weight) <= room || !line.includes(" "), `"${line}" is ${textWidth(line, size, weight).toFixed(0)} px in a room of ${room}`);
    for (let i = 1; i < lines.length; i++) assert.ok(textWidth(`${lines[i - 1]} ${lines[i].split(" ")[0]}`, size, weight) > room, `a word of "${lines[i]}" would have fitted on the line before`);
  }
  assert.equal(wrapToWidth(sentence, 2000, 15, 700).length, 1, "a wide room needs one line");
  assert.ok(wrapToWidth(sentence, 622, 15, 700).length > 1, "and a title of this length is too wide for a scene of 654 px, which is what this is for");
  assert.deepEqual(wrapToWidth("a verylongwordthatstaysintact here", 30, 11), ["a", "verylongwordthatstaysintact", "here"]);
  assert.deepEqual(wrapToWidth("verylongwordthatstaysintact here", 30, 11), ["verylongwordthatstaysintact", "here"], "a first word wider than the room is a line of its own, after no empty one");
  assert.deepEqual(wrapToWidth(sentence, textWidth(sentence, 15, 700), 15, 700), [sentence], "a room exactly as wide as the text is wide enough");
  assert.equal(wrapToWidth(sentence, textWidth(sentence, 15, 700) - 0.01, 15, 700).length, 2, "and one a little narrower is not");
  assert.deepEqual(wrapToWidth("", 100), []);
  assert.deepEqual(wrapToWidth("  spaced   out  ", 500), ["spaced out"]);
  assert.ok(wrapToWidth(sentence, 300, 15, 700).length >= wrapToWidth(sentence, 300, 15, 400).length, "bold takes at least as many lines as regular");
});

test("text is wrapped at spaces", () => {
  assert.deepEqual(wrapText("share of the population", 12), ["share of the", "population"]);
  assert.deepEqual(wrapText("a verylongwordthatstaysintact here", 8), ["a", "verylongwordthatstaysintact", "here"]);
  assert.deepEqual(wrapText("", 10), []);
  assert.deepEqual(wrapText("  spaced   out  ", 20), ["spaced out"]);
});
