// docs/experiment.md describes the experiment in words and tables. It is not one of the pages the website serves (so its numbers
// are not filled in from the config), which means nothing would notice if the config moved and the page did not. These tests do.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { threshold } from "../src/theory.js";

const DOCS = fileURLToPath(new URL("../../docs/", import.meta.url));
const text = fs.readFileSync(path.join(DOCS, "experiment.md"), "utf8");
const lines = text.split("\n");

const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

const lookup = (dotted) => dotted.split(".").reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), { CONFIG, EXPERIMENT });

/** A table cell that holds a value as the config writes it: `Infinity`, a number, "a string", true, or a list. */
function valueOf(cell) {
  const raw = cell.replace(/^`|`$/g, "").trim();
  return raw === "Infinity" ? Infinity : JSON.parse(raw);
}

// Every leaf of an object, as a dotted path. Lists are leaves.
function leaves(object, prefix) {
  return Object.entries(object).flatMap(([key, value]) => {
    const path = `${prefix}.${key}`;
    return value !== null && typeof value === "object" && !Array.isArray(value) ? leaves(value, path) : [path];
  });
}

const parameterRows = lines
  .filter((line) => /^\|\s*`(?:CONFIG|EXPERIMENT)\.[\w.]+`\s*\|/.test(line))
  .map((line) => {
    const [name, value] = cellsOf(line);
    return { path: name.replace(/`/g, ""), value };
  });

test("every parameter the page quotes has the value the config has", () => {
  assert.ok(parameterRows.length > 60, `only ${parameterRows.length} parameter rows were found`);
  for (const { path: dotted, value } of parameterRows) {
    const actual = lookup(dotted);
    assert.notEqual(actual, undefined, `${dotted} is in the page but not in the config`);
    assert.deepEqual(valueOf(value), actual, `${dotted}: the page says ${value}`);
  }
});

test("every setting of the experiment is on the page, once", () => {
  const listed = parameterRows.map((r) => r.path);
  assert.equal(new Set(listed).size, listed.length, "a parameter is listed twice");
  const missing = leaves(EXPERIMENT, "EXPERIMENT").filter((p) => !listed.includes(p));
  assert.deepEqual(missing, [], "settings in EXPERIMENT that the page does not list");
});

test("the rules the page quotes are the ones the experiment's own formulas use", () => {
  // The formula's b and c, and the controls' defaults, are what the page's threshold table is computed from.
  for (const path_ of ["CONFIG.eject.giftBenefit", "CONFIG.eject.giftCost", "CONFIG.killerGain", "CONFIG.meanPartnershipSeconds"]) {
    assert.ok(parameterRows.some((r) => r.path === path_), `${path_} is not listed`);
  }
});

test("the illustrative thresholds are what the formula gives with the config's benefit and cost", () => {
  const header = lines.findIndex((line) => /^\|\s*\*g\*\s*\|\s*\*M\*\s*=\s*100\s*\|\s*\*M\*\s*=\s*300\s*\|/.test(line));
  assert.ok(header >= 0, "the threshold table was not found");
  const rows = [];
  for (let i = header + 2; i < lines.length && lines[i].startsWith("|"); i++) rows.push(cellsOf(lines[i]).map(Number));
  assert.deepEqual(
    rows.map((r) => r[0]),
    EXPERIMENT.sweep.grid.killerGain,
    "one row for each value of the gain on the grid",
  );
  const rules = { benefit: CONFIG.eject.giftBenefit, cost: CONFIG.eject.giftCost };
  for (const [g, atHundred, atThreeHundred] of rows) {
    assert.equal(atHundred, Number(threshold({ ...rules, killerGain: g, partnerMass: 100 }).toFixed(3)), `g = ${g}, M = 100`);
    assert.equal(atThreeHundred, Number(threshold({ ...rules, killerGain: g, partnerMass: 300 }).toFixed(3)), `g = ${g}, M = 300`);
  }
  assert.ok(CONFIG.spawn.mass === 100, 'the page says "Players start at 100 mass"');
});

test("the commands the page shows are ones the command line has", () => {
  const cli = fs.readFileSync(fileURLToPath(new URL("../src/cli.js", import.meta.url)), "utf8");
  const shown = [...text.matchAll(/^npm run lab -- (\w+)/gm)].map((m) => m[1]);
  assert.ok(shown.length >= 4);
  for (const command of new Set(shown)) assert.ok(cli.includes(`  ${command} `), `lab ${command} is not a command`);
  for (const preset of text.matchAll(/--preset (\w+)/g)) assert.ok(preset[1] in EXPERIMENT.sweep.presets, `${preset[1]} is not a preset`);
});

// GitHub's rule for the address of a heading: lower case, only letters, digits, spaces, hyphens and underscores, spaces as hyphens.
const slug = (heading) =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .replace(/ /g, "-");

test("every link in the page goes somewhere", () => {
  const anchors = new Set(lines.filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ""))));
  let checked = 0;
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    checked++;
    if (target.startsWith("#")) assert.ok(anchors.has(target.slice(1)), `no heading for ${target}`);
    else {
      const [file, anchor] = target.split("#");
      assert.ok(fs.existsSync(path.join(DOCS, file)), `${file} does not exist`);
      if (anchor) assert.ok(fs.readFileSync(path.join(DOCS, file), "utf8").split("\n").some((l) => /^#{1,6} /.test(l) && slug(l.replace(/^#+ /, "")) === anchor), `${file} has no heading for #${anchor}`);
    }
  }
  assert.ok(checked >= 6, `only ${checked} links were checked`);
});

test("the page does not print a whole strategy, which the docs tests would run and require to pass the upload checks", () => {
  for (const [, code] of text.matchAll(/```python\n([\s\S]*?)```/g)) {
    assert.ok(!(/^NAME\s*=/m.test(code) && /def tick\(/.test(code)), "a complete strategy in a python block");
  }
});
