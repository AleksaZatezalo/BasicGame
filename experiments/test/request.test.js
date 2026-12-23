// What a request to run a sweep may say: what is accepted, what each refusal says, and that the limits are the config's.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { World } from "@arena/engine";
import { defaultProcs } from "../src/presets.js";
import { describeOptions, NAME_PATTERN, parseRequest, RequestError, toRequest } from "../src/request.js";
import { planSweep } from "../src/sweep.js";

const CORES = 8;
const parse = (raw, options = {}) => parseRequest(raw, { cores: CORES, ...options });
const control = (over) => ({ ...EXPERIMENT, control: { ...EXPERIMENT.control, ...over } });

/** The error a request is refused with, as { field, message }. */
function refusal(raw, options) {
  try {
    parse(raw, options);
  } catch (e) {
    assert.ok(e instanceof RequestError, `a RequestError, not ${e}`);
    return { field: e.field, message: e.message };
  }
  assert.fail(`${JSON.stringify(raw)} was accepted`);
}

test("a preset on its own is a sweep of that name, with the preset's seeds, generations and axes", () => {
  assert.deepEqual(parse({ preset: "smoke" }), {
    resume: null,
    name: "smoke",
    preset: "smoke",
    seeds: 2,
    generations: 5,
    axes: { killerGain: [0, 1], meanPartnershipSeconds: [15, 240] },
    procs: CORES - EXPERIMENT.control.spareCores,
    cells: 4,
    runs: 8,
    totalGenerations: 40,
  });
  const full = parse({ preset: "full" });
  assert.deepEqual([full.cells, full.runs, full.totalGenerations], [25, 750, 150000]);
  assert.deepEqual(full.axes, { killerGain: EXPERIMENT.sweep.grid.killerGain, meanPartnershipSeconds: EXPERIMENT.sweep.grid.meanPartnershipSeconds });
});

test("what a request makes is the sweep the command line makes with the same choices, so either can take up the other's", () => {
  for (const preset of Object.keys(EXPERIMENT.sweep.presets)) {
    const r = parse({ preset });
    const fromRequest = planSweep({ preset: r.preset, name: r.name, seeds: r.seeds, generations: r.generations, axes: r.axes });
    assert.equal(fromRequest.hash, planSweep({ preset }).hash, preset);
  }
  const r = parse({ name: "own", axes: { killerGain: [1, 0], meanPartnershipSeconds: [30, "never"] }, seeds: 3, generations: 4 });
  const fromRequest = planSweep({ preset: r.preset, name: r.name, seeds: r.seeds, generations: r.generations, axes: r.axes });
  const fromFlags = planSweep({ name: "own", seeds: 3, generations: 4, axes: { killerGain: [0, 1], meanPartnershipSeconds: [30, Infinity] } });
  assert.equal(fromRequest.hash, fromFlags.hash);
});

test("anything the request says replaces what the preset would give", () => {
  const r = parse({ preset: "pilot", name: "pilot-2", seeds: 3, generations: 7, procs: 2 });
  assert.deepEqual([r.name, r.preset, r.seeds, r.generations, r.procs], ["pilot-2", "pilot", 3, 7, 2]);
  assert.deepEqual([r.cells, r.runs, r.totalGenerations], [6, 18, 126], "the pilot's six cells, 3 seeds, 7 generations");
  const pilot = parse({ preset: "pilot" });
  assert.deepEqual([pilot.cells, pilot.runs, pilot.totalGenerations], [6, 60, 6000]);
  assert.deepEqual(pilot.axes, { killerGain: [0, 0.05, 1], meanPartnershipSeconds: [15, 240] });
  const long = parse({ preset: "longterm" });
  assert.deepEqual([long.cells, long.runs, long.totalGenerations], [2, 20, 2000]);
  assert.deepEqual(long.axes, { killerGain: [0, 1], meanPartnershipSeconds: [2400] });
  const own = parse({ preset: "smoke", axes: { killerGain: [0.5] } });
  assert.deepEqual(own.axes, { killerGain: [0.5], meanPartnershipSeconds: EXPERIMENT.sweep.grid.meanPartnershipSeconds }, "the axis it does not give is the grid's, as on the command line");
  assert.equal(own.preset, "smoke");
  assert.equal(parse({ preset: "smoke", seeds: null, name: null, procs: null, axes: null }).seeds, 2, "null is the same as not saying");
});

test("axes of its own are sorted, have no repeats, and take never for a partnership with no end", () => {
  const r = parse({ name: "mine", seeds: 1, generations: 1, axes: { killerGain: [1, 0.25, 0, 0.25, -0], meanPartnershipSeconds: ["never", 60, 15, 60] } });
  assert.deepEqual(r.axes.killerGain, [0, 0.25, 1]);
  assert.deepEqual(r.axes.meanPartnershipSeconds, [15, 60, Infinity]);
  assert.ok(Object.is(r.axes.killerGain[0], 0), "minus zero is zero");
  assert.equal(r.cells, 9);
  assert.deepEqual(parse({ name: "mine", seeds: 1, generations: 1, axes: { meanPartnershipSeconds: [Infinity] } }).axes.meanPartnershipSeconds, [Infinity], "a program may say Infinity, which JSON cannot");
});

test("taking a sweep up again needs its name, and procs if wanted, and nothing else", () => {
  assert.deepEqual(parse({ resume: "pilot" }), { resume: "pilot", name: "pilot", preset: null, seeds: null, generations: null, axes: null, procs: CORES - EXPERIMENT.control.spareCores, cells: null, runs: null, totalGenerations: null });
  assert.equal(parse({ resume: "a sweep from the command line", procs: 3 }).procs, 3, "its name need not look like the names the website makes");
  assert.equal(parse({ resume: "pilot", seeds: null, preset: undefined }).resume, "pilot", "what is not said is not in the way");
  assert.deepEqual(refusal({ resume: "pilot", seeds: 5 }), { field: "seeds", message: "Taking a sweep up again needs only its name, and procs if wanted, not seeds" });
  assert.equal(refusal({ resume: "" }).field, "resume");
  assert.equal(refusal({ resume: 3 }).field, "resume");
  assert.equal(refusal({ resume: ["pilot"] }).field, "resume");
});

test("a request that is not an object, or has a field it does not know, is refused, so a misspelt option is not taken for a default", () => {
  for (const raw of [null, undefined, "smoke", 3, ["smoke"], true]) assert.match(refusal(raw).message, /must be an object/, String(raw));
  assert.deepEqual(refusal({ preset: "smoke", seed: 5 }), { field: "seed", message: 'Unknown field: "seed"' });
  assert.match(refusal({ preset: "smoke", seed: 5, gens: 1 }).message, /Unknown fields: "seed", "gens"/);
  assert.match(refusal({ preset: "smoke", __proto__x: 1 }).message, /Unknown field/);
});

test("a sweep needs a preset or axes of its own, and a name, and without a preset its seeds and generations", () => {
  assert.deepEqual(refusal({}), { field: "preset", message: "Give a preset, or axes of your own" });
  assert.equal(refusal({ name: "mine" }).field, "preset");
  const axes = { killerGain: [0, 1] };
  assert.deepEqual(refusal({ name: "mine", axes }), { field: "seeds", message: "Without a preset, a sweep needs seeds" });
  assert.deepEqual(refusal({ name: "mine", axes, seeds: 2 }), { field: "generations", message: "Without a preset, a sweep needs generations" });
  assert.deepEqual(refusal({ axes, seeds: 2, generations: 2 }), { field: "name", message: "Give the sweep a name" });
  assert.equal(parse({ name: "mine", axes, seeds: 2, generations: 2 }).preset, null);
});

test("a preset must be one of the config's, and the words of the object's own prototype are not presets", () => {
  assert.match(refusal({ preset: "enormous" }).message, /preset must be one of smoke, pilot, full, longterm, not "enormous"/);
  for (const preset of ["constructor", "__proto__", "toString", "hasOwnProperty", 4, ["smoke"], {}]) assert.equal(refusal({ preset }).field, "preset", String(preset));
  assert.equal(refusal({ preset: "x".repeat(5000) }).message.length < 120, true, "a long value is not quoted back whole");
});

test("a name is short, of plain characters, and not a number, because the page would take a number for a sweep's id", () => {
  const ok = ["a", "Pilot-2", "run_3.v2", "2024-pilot", "x".repeat(EXPERIMENT.control.nameLength)];
  for (const name of ok) assert.equal(parse({ preset: "smoke", name }).name, name);
  assert.match(refusal({ preset: "smoke", name: "x".repeat(EXPERIMENT.control.nameLength + 1) }).message, /at most 40 characters/);
  for (const name of ["", " pilot", "pilot ", "my sweep", "-pilot", ".hidden", "../x", "a/b", "a\\b", "ü", "a\nb", "a;b", "$(x)"]) assert.equal(refusal({ preset: "smoke", name }).field, "name", JSON.stringify(name));
  assert.match(refusal({ preset: "smoke", name: "2024" }).message, /only digits/);
  assert.match(refusal({ preset: "smoke", name: 7 }).message, /must be text/);
  assert.ok(NAME_PATTERN.test("a.b-c_d") && !NAME_PATTERN.test("a b"));
});

test("seeds, generations and processes are whole numbers within the limits, and the message says which limit", () => {
  const c = EXPERIMENT.control;
  assert.equal(parse({ preset: "smoke", seeds: c.maxSeeds, generations: 1 }).seeds, c.maxSeeds);
  assert.equal(parse({ preset: "smoke", seeds: 1, generations: c.maxGenerations }).generations, c.maxGenerations);
  assert.match(refusal({ preset: "smoke", seeds: c.maxSeeds + 1 }).message, /seeds can be at most 100 from the website \(the command line has no such limit\)/);
  assert.match(refusal({ preset: "smoke", generations: c.maxGenerations + 1 }).message, /generations can be at most 1000/);
  for (const bad of [0, -1, 1.5, "3", NaN, [3], {}, true]) {
    assert.equal(refusal({ preset: "smoke", seeds: bad }).field, "seeds", String(bad));
    assert.equal(refusal({ preset: "smoke", generations: bad }).field, "generations", String(bad));
    assert.equal(refusal({ preset: "smoke", procs: bad }).field, "procs", String(bad));
  }
  assert.equal(parse({ preset: "smoke", procs: CORES }).procs, CORES);
  assert.match(refusal({ preset: "smoke", procs: CORES + 1 }).message, /procs must be a whole number from 1 to 8/);
});

test("the two controls take the values the engine takes, and the same ones are refused", () => {
  const gains = [-1, -0.0001, 0, 0.5, 1, 1.0000001, 2];
  for (const g of gains) {
    let engine = true;
    try {
      new World({ ...CONFIG, killerGain: g });
    } catch {
      engine = false;
    }
    let request = true;
    try {
      parse({ name: "g", seeds: 1, generations: 1, axes: { killerGain: [g] } });
    } catch {
      request = false;
    }
    assert.equal(request, engine, `killerGain ${g}`);
  }
  const lengths = [-5, 0, 1e-9, 15, 240, 1e9];
  for (const l of [...lengths, Infinity]) {
    let engine = true;
    try {
      new World({ ...CONFIG, meanPartnershipSeconds: l });
    } catch {
      engine = false;
    }
    let request = true;
    try {
      parse({ name: "l", seeds: 1, generations: 1, axes: { meanPartnershipSeconds: [l === Infinity ? "never" : l] } });
    } catch {
      request = false;
    }
    assert.equal(request, engine, `meanPartnershipSeconds ${l}`);
  }
  for (const bad of ["0", "15", "inf", "Never", null, NaN, {}, [15]]) {
    const raw = { name: "l", seeds: 1, generations: 1, axes: { meanPartnershipSeconds: [bad] } };
    assert.equal(refusal(raw).field, "axes.meanPartnershipSeconds", String(bad));
  }
  assert.match(refusal({ name: "g", seeds: 1, generations: 1, axes: { killerGain: [1.5] } }).message, /numbers from 0 to 1, not 1.5/);
  assert.match(refusal({ name: "l", seeds: 1, generations: 1, axes: { meanPartnershipSeconds: [0] } }).message, /above 0, or "never", not 0/);
});

test("axes are a list with at least one value and not many more than the limit, and have no other parts", () => {
  const base = { name: "a", seeds: 1, generations: 1 };
  assert.equal(refusal({ ...base, axes: "all" }).field, "axes");
  assert.equal(refusal({ ...base, axes: [] }).field, "axes");
  assert.match(refusal({ ...base, axes: {} }).message, /killerGain, meanPartnershipSeconds, or both/);
  assert.match(refusal({ ...base, axes: { gain: [0] } }).message, /axes has no "gain"/);
  assert.equal(refusal({ ...base, axes: { killerGain: [] } }).field, "axes.killerGain");
  assert.equal(refusal({ ...base, axes: { killerGain: 0.5 } }).field, "axes.killerGain");
  const nine = Array.from({ length: EXPERIMENT.control.maxAxisValues }, (_, i) => i / 10);
  assert.equal(parse({ ...base, axes: { killerGain: nine } }).axes.killerGain.length, 9);
  assert.match(refusal({ ...base, axes: { killerGain: [...nine, 0.95] } }).message, /axes.killerGain can have at most 9 values/);
  assert.equal(refusal({ ...base, axes: { meanPartnershipSeconds: Array.from({ length: 1e5 }, (_, i) => i + 1) } }).field, "axes.meanPartnershipSeconds", "a long list is refused before its values are read");
});

test("a sweep may not ask for more generations in all than the config allows, which is room for every preset", () => {
  const { maxTotalGenerations: most } = EXPERIMENT.control;
  for (const [name, p] of Object.entries(EXPERIMENT.sweep.presets)) {
    const r = parse({ preset: name });
    assert.ok(r.totalGenerations <= most, `${name} asks for ${r.totalGenerations}`);
    assert.ok(r.seeds <= EXPERIMENT.control.maxSeeds && r.generations <= EXPERIMENT.control.maxGenerations && p.seeds === r.seeds, name);
    assert.ok(r.axes.killerGain.length <= EXPERIMENT.control.maxAxisValues && r.axes.meanPartnershipSeconds.length <= EXPERIMENT.control.maxAxisValues, name);
  }
  assert.ok(most >= 2 * parse({ preset: "full" }).totalGenerations, "the full preset fits with room to spare");
  const big = { name: "big", axes: { killerGain: [0, 0.5, 1], meanPartnershipSeconds: [15, 60, 240] }, seeds: 100, generations: 1000 };
  assert.match(refusal(big).message, /That is 900 runs of 1000 generations, 900000 in all; at most 300000 from the website/);
  assert.equal(refusal(big).field, "generations");
  assert.equal(parse({ ...big, seeds: 33 }).totalGenerations, 297000, "just under");
  assert.equal(refusal({ ...big, seeds: 34 }).field, "generations", "just over");
});

test("the limits and the processes come from the config and the machine, not from this file", () => {
  const tight = control({ maxSeeds: 3, maxGenerations: 4, maxAxisValues: 2, maxTotalGenerations: 100, nameLength: 5, spareCores: 6 });
  const t = (raw) => parseRequest(raw, { experiment: tight, cores: 8 });
  assert.equal(t({ preset: "smoke", seeds: 3, generations: 4 }).seeds, 3);
  assert.throws(() => t({ preset: "smoke", seeds: 4 }), /at most 3/);
  assert.throws(() => t({ preset: "smoke", generations: 5 }), /at most 4/);
  assert.throws(() => t({ name: "n", seeds: 1, generations: 1, axes: { killerGain: [0, 0.5, 1] } }), /at most 2 values/);
  assert.throws(() => t({ preset: "smoke", name: "toolong", seeds: 1, generations: 1 }), /at most 5 characters/);
  assert.throws(() => t({ preset: "full", seeds: 3, generations: 4 }), /300 in all; at most 100/, "25 cells x 3 seeds x 4 generations");
  const small = { preset: "smoke", seeds: 1, generations: 1 };
  assert.equal(t(small).procs, 2, "all the cores but the spare ones");
  assert.equal(parseRequest(small, { experiment: tight, cores: 4 }).procs, 1, "and at least one");
  assert.throws(() => t({ preset: "smoke" }), /generations can be at most 4/, "a preset's own values are held to the limits too");
  assert.equal(parseRequest({ preset: "smoke", procs: 16 }, { cores: 16 }).procs, 16);
  assert.equal(defaultProcs(16), 14);
  assert.equal(defaultProcs(1), 1);
});

test("a page is told what it may offer: the presets as they will run, the grid, the limits and the machine", () => {
  const o = describeOptions({ cores: 8 });
  assert.deepEqual(o.presets.map((p) => p.name), Object.keys(EXPERIMENT.sweep.presets));
  assert.deepEqual(o.presets[0], { name: "smoke", seeds: 2, generations: 5, axes: { killerGain: [0, 1], meanPartnershipSeconds: [15, 240] } });
  assert.deepEqual(o.presets[1], { name: "pilot", seeds: 10, generations: 100, axes: { killerGain: [0, 0.05, 1], meanPartnershipSeconds: [15, 240] } }, "the pilot's values, written out");
  assert.deepEqual(o.presets[2].axes, o.grid, "the full preset runs the whole grid");
  assert.deepEqual(o.presets[3], { name: "longterm", seeds: 10, generations: 100, axes: { killerGain: [0, 1], meanPartnershipSeconds: [2400] } }, "the long-term preset's values, written out");
  assert.deepEqual(o.limits, { nameLength: 40, maxSeeds: 100, maxGenerations: 1000, maxAxisValues: 9, maxTotalGenerations: 300000 });
  assert.deepEqual([o.cores, o.defaultProcs], [8, 6]);
  assert.equal(new RegExp(o.namePattern).test("pilot-2"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(o)), o, "all of it can be sent as JSON");
  const never = describeOptions({ experiment: { ...EXPERIMENT, sweep: { ...EXPERIMENT.sweep, grid: { killerGain: [0, 1], meanPartnershipSeconds: [15, Infinity] } } } });
  assert.deepEqual(never.grid.meanPartnershipSeconds, [15, "never"]);
});

test("the control settings can be used: whole numbers, and a priority the system accepts", () => {
  const { niceness, ...counts } = EXPERIMENT.control;
  for (const [key, value] of Object.entries(counts)) assert.ok(Number.isInteger(value) && value >= (key === "spareCores" ? 0 : 1), `${key} is ${value}`);
  assert.ok(Number.isInteger(niceness) && niceness >= 0 && niceness <= 19, "a niceness that only gives way, never takes more");
});

test("what is handed on is a request that parses to the same thing, so what runs is what was checked", () => {
  for (const raw of [{ preset: "pilot" }, { preset: "smoke", name: "s2", seeds: 3, generations: 2, procs: 2 }, { name: "own", seeds: 2, generations: 3, axes: { killerGain: [0.5, 0], meanPartnershipSeconds: ["never", 30] } }, { resume: "pilot", procs: 3 }]) {
    const parsed = parse(raw);
    const handed = toRequest(parsed);
    assert.deepEqual(parse(handed), parsed, JSON.stringify(raw));
    assert.deepEqual(toRequest(parse(handed)), handed);
  }
  assert.deepEqual(toRequest(parse({ resume: "pilot" })), { resume: "pilot", procs: CORES - EXPERIMENT.control.spareCores });
  assert.deepEqual(Object.keys(toRequest(parse({ preset: "smoke" }))), ["name", "preset", "seeds", "generations", "axes", "procs"], "and nothing that was worked out from it");
  const sent = structuredClone(toRequest(parse({ name: "own", seeds: 1, generations: 1, axes: { meanPartnershipSeconds: ["never"] } })));
  assert.deepEqual(sent.axes.meanPartnershipSeconds, [Infinity], "it survives the channel between the processes, which JSON would not");
});
