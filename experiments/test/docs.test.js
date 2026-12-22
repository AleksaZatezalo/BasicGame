import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "@arena/shared";

// docs/experiment.md says what every parameter is and what it is now. A number that is written down twice drifts, so
// the table is read back and compared with the config.

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/experiment.md");
const text = fs.readFileSync(FILE, "utf8");

// | `lab.population` | `100` | what it is |
const documented = [...text.matchAll(/^\| `([A-Za-z][\w.]*)` \| `([^`]*)` \|/gm)].map(([, name, value]) => ({ name, value }));

const lookup = (name) => name.split(".").reduce((node, part) => (node !== null && typeof node === "object" ? node[part] : undefined), CONFIG);
const written = (value) => (value !== null && typeof value === "object" ? JSON.stringify(value) : String(value));
const compact = (s) => s.replace(/\s+/g, "");

function leaves(node, prefix) {
  if (node === null || typeof node !== "object" || Array.isArray(node)) return [prefix];
  return Object.entries(node).flatMap(([key, child]) => leaves(child, `${prefix}.${key}`));
}

test("the parameter tables are there, and every row names a parameter that the config has", () => {
  assert.ok(documented.length > 60, `${documented.length} rows read`);
  const seen = new Set();
  for (const { name } of documented) {
    assert.equal(seen.has(name), false, `${name} is documented twice`);
    seen.add(name);
    assert.notEqual(lookup(name), undefined, `${name} is in docs/experiment.md but not in the config`);
  }
});

test("every value in the tables is the config's", () => {
  for (const { name, value } of documented) {
    assert.equal(compact(value), compact(written(lookup(name))), `${name}: the document says ${value}, the config ${written(lookup(name))}`);
  }
});

test("every number of the experiment's section of the config is in the tables", () => {
  const names = new Set(documented.map((d) => d.name));
  const missing = leaves(CONFIG.lab, "lab").filter((name) => !names.has(name));
  assert.deepEqual(missing, [], "these are in the config but not documented");
});

test("the games' own numbers that the text leans on are in the tables as well", () => {
  const names = new Set(documented.map((d) => d.name));
  for (const name of ["giftCost", "giftBenefit", "giftCooldown", "eject.pelletMass", "eat.massRatio", "killerGain", "meanPartnershipSeconds", "tickRate", "decisionEvery"]) {
    assert.ok(names.has(name), name);
  }
});

test("numbers that are written in the prose follow from the config", () => {
  const { lab } = CONFIG;
  const ticks = lab.generationSeconds * CONFIG.tickRate;
  assert.ok(text.includes(`${ticks.toLocaleString("en-US")} ticks`), "ticks in a generation");
  assert.ok(text.includes(`${ticks / CONFIG.decisionEvery} decisions`) || text.includes(`${(ticks / CONFIG.decisionEvery).toLocaleString("en-US")} decisions`), "decisions in a generation");
  const each = lab.population / lab.strategies.length;
  assert.ok(text.includes(`${each} each`), "the equal split");
  const cells = lab.grid.killerGain.length * lab.grid.meanPartnershipSeconds.length;
  assert.ok(text.includes(`${lab.grid.killerGain.length} by ${lab.grid.meanPartnershipSeconds.length} = ${cells}`), "cells in the grid");
  const { smoke, pilot, full } = lab.presets;
  const corners = 4;
  assert.ok(text.includes(`${corners} cells × ${pilot.seeds} seeds × ${pilot.generations} = ${(corners * pilot.seeds * pilot.generations).toLocaleString("en-US")}`), "generations in the pilot");
  assert.ok(text.includes(`${cells} cells × ${full.seeds} seeds × ${full.generations} = ${(cells * full.seeds * full.generations).toLocaleString("en-US")}`), "generations in the full sweep");
  assert.equal(corners * smoke.seeds * smoke.generations, 40, "the smoke row of the cost table says 40 generations");
  assert.ok(text.includes("| smoke | 40 |"));
  const { b, c } = { b: CONFIG.giftBenefit, c: CONFIG.giftCost };
  assert.ok(text.includes(`*b* = ${b} and *c* = ${c}`), "the gift in the threshold");
  assert.ok(text.includes(`threshold is ${c / b} at *g* = 0`), "the threshold without a killer's gain");
});

test("it contains no complete Python strategy (those are checked by the sandbox, and this is not one)", () => {
  for (const [, code] of text.matchAll(/```python\n([\s\S]*?)```/g)) {
    assert.ok(!(/^NAME\s*=/m.test(code) && /def tick\(/.test(code)), "a strategy");
  }
});
