import test from "node:test";
import assert from "node:assert/strict";
import { csvField, toCsv } from "../src/lab/csv.js";

test("a field is quoted when it has to be, and a quote in it is doubled", () => {
  assert.equal(csvField("plain"), "plain");
  assert.equal(csvField("a,b"), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField("two\nlines"), '"two\nlines"');
  assert.equal(csvField("cr\rhere"), '"cr\rhere"');
  assert.equal(csvField(0.1 + 0.2), "0.30000000000000004", "numbers keep every digit");
  assert.equal(csvField(0), "0");
  assert.equal(csvField(false), "false");
});

test("nothing is empty, and a partnership that never ends is the word", () => {
  assert.deepEqual([null, undefined, NaN].map(csvField), ["", "", ""]);
  assert.equal(csvField(Infinity), "never");
});

test("a table has its column names first, then a line for each row, with a line break at the end", () => {
  const csv = toCsv([{ key: "g", label: "killerGain" }, { key: "name", label: "name, full" }, { key: "v", label: "value" }], [{ g: 0.5, name: "TFT", v: 0.123 }, { g: 1, name: 'a "b"', v: null }]);
  assert.equal(csv, 'killerGain,"name, full",value\n0.5,TFT,0.123\n1,"a ""b""",\n');
  assert.equal(toCsv([{ key: "a", label: "a" }], []), "a\n");
});
