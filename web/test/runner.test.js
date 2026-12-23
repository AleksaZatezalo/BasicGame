// The run panel's logic: the form, the request it makes, what that will cost, and the runner's state in words. The checks on the
// form are held to the server's: a form is accepted by one if and only if it is accepted by the other.
import test from "node:test";
import assert from "node:assert/strict";
import { EXPERIMENT } from "@arena/shared";
import { describeOptions, parseRequest } from "@arena/experiments/request";
import { pollDelayMs } from "../src/lab/model.js";
import {
  CUSTOM,
  blanks,
  canResume,
  check,
  costText,
  describeLast,
  describeRunner,
  emptyForm,
  followRunner,
  isActive,
  nameOf,
  parseAxis,
  presetLabel,
  resumeRequest,
  runnerPollMs,
  suggestName,
} from "../src/lab/runner.js";

const CORES = 8;
// What the server sends, as the page receives it.
const options = JSON.parse(JSON.stringify(describeOptions({ cores: CORES })));
const limits = options.limits;
const sweep = (name, complete = false) => ({ name, progress: { complete } });
const form = (over = {}) => ({ ...emptyForm(options), ...over });

test("the form starts on the first preset, with a name no sweep has, and the processes left to the server", () => {
  const f = emptyForm(options);
  assert.deepEqual(f, { preset: "smoke", name: null, procs: "", seeds: "", generations: "", killerGain: "", meanPartnership: "" });
  assert.equal(nameOf(f, []), "smoke");
  assert.equal(nameOf(f, [sweep("smoke")]), "smoke-2");
  assert.equal(nameOf({ ...f, name: "mine" }, [sweep("mine")]), "mine", "a name that was typed is left as it is");
  assert.equal(nameOf({ ...f, name: "" }, []), "", "even an empty one");
  assert.equal(emptyForm({ presets: [] }).preset, CUSTOM);
});

test("a suggested name is the preset's, and then the first of preset-2, preset-3 that no sweep has", () => {
  assert.equal(suggestName("pilot", []), "pilot");
  assert.equal(suggestName("pilot", [sweep("smoke")]), "pilot");
  assert.equal(suggestName("pilot", [sweep("pilot")]), "pilot-2");
  assert.equal(suggestName("pilot", [sweep("pilot"), sweep("pilot-2"), sweep("pilot-4")]), "pilot-3");
  assert.equal(suggestName(CUSTOM, []), "sweep", "with no preset, a plain word");
  assert.equal(suggestName(CUSTOM, [sweep("sweep")]), "sweep-2");
  assert.ok(new RegExp(options.namePattern).test(suggestName("full", [sweep("full")])), "and one the server will take");
});

test("an axis typed as a list is sorted, has no repeats, takes never (or inf) for lengths only, and says what is wrong", () => {
  assert.deepEqual(parseAxis("", "gain", limits), { values: null });
  assert.deepEqual(parseAxis("  ,, ", "length", limits), { values: null }, "nothing in it is nothing");
  assert.deepEqual(parseAxis("1, 0.25 0;0.25", "gain", limits), { values: [0, 0.25, 1] });
  assert.deepEqual(parseAxis("60, Never, 15, INF, infinity", "length", limits), { values: [15, 60, Infinity] });
  assert.deepEqual(parseAxis("1e2, .5, 5.", "length", limits), { values: [0.5, 5, 100] });
  assert.ok(Object.is(parseAxis("-0", "gain", limits).values[0], 0), "minus zero is zero");
  assert.match(parseAxis("0, 2", "gain", limits).error, /“2” is not a number from 0 to 1/);
  assert.match(parseAxis("never", "gain", limits).error, /“never” is not a number from 0 to 1/);
  assert.match(parseAxis("15, 0", "length", limits).error, /“0” is not a number of seconds above 0, or “never”/);
  for (const bad of ["0x10", "abc", "1,,2x", "1 2 three", "Infinity1", "NaN", "--1", "1e400", "1/2"]) {
    assert.ok(parseAxis(bad, bad.startsWith("1,") ? "gain" : "length", limits).error, bad);
  }
  assert.match(parseAxis("x".repeat(300), "gain", limits).error, /“x{20}…” is not/, "a long word is not quoted whole");
  const many = Array.from({ length: limits.maxAxisValues + 1 }, (_, i) => (i + 1) / 20).join(",");
  assert.match(parseAxis(many, "gain", limits).error, new RegExp(`at most ${limits.maxAxisValues} values here \\(the command line has no such limit\\)`));
});

test("a box left blank shows what it stands for: the preset's seeds, generations and axes, or with no preset the grid's axes", () => {
  const smoke = options.presets.find((p) => p.name === "smoke");
  const b = blanks(form({ preset: "smoke" }), options);
  assert.equal(b.preset, smoke);
  assert.deepEqual([b.seeds, b.generations], [String(smoke.seeds), String(smoke.generations)]);
  assert.equal(b.killerGain, smoke.axes.killerGain.join(", "));
  assert.equal(b.meanPartnership, smoke.axes.meanPartnershipSeconds.join(", "));
  assert.notEqual(b.killerGain, options.grid.killerGain.join(", "), "which differ from the grid's, so the preset's is what is shown");
  const own = blanks(form({ preset: CUSTOM }), options);
  assert.deepEqual([own.preset, own.seeds, own.generations], [null, "", ""], "with no preset there is no count to stand for");
  assert.equal(own.killerGain, options.grid.killerGain.join(", "));
  assert.equal(own.meanPartnership, options.grid.meanPartnershipSeconds.join(", "));
  // What is shown is what the server will run: a blank axis, in a request with the preset, is the preset's.
  const parsed = parseRequest(check(form({ preset: "smoke" }), options).request, { cores: CORES });
  assert.deepEqual([parsed.axes.killerGain.join(", "), parsed.axes.meanPartnershipSeconds.map((v) => (v === Infinity ? "never" : v)).join(", ")], [b.killerGain, b.meanPartnership]);
  assert.deepEqual([parsed.seeds, parsed.generations], [smoke.seeds, smoke.generations]);
});

test("a form with nothing changed asks for its preset by the suggested name, and says what that costs", () => {
  const r = check(form(), options, []);
  assert.deepEqual(r.request, { name: "smoke", preset: "smoke" });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.cost, { cells: 4, seeds: 2, runs: 8, generations: 5, totalGenerations: 40 });
  assert.equal(costText(r.cost), "4 cells × 2 seeds = 8 runs of 5 generations, 40 generations in all");
  assert.equal(check(form({ preset: "full" }), options, [sweep("smoke")]).cost.totalGenerations, 150000);
  assert.equal(costText({ cells: 1, seeds: 1, runs: 1, generations: 1, totalGenerations: 1 }), "1 cell × 1 seed = 1 run of 1 generation, 1 generation in all");
  assert.equal(costText(check(form({ preset: "full" }), options).cost), "25 cells × 30 seeds = 750 runs of 200 generations, 150,000 generations in all");
  assert.equal(costText(null), "");
});

test("what is typed goes into the request as numbers, with the axes as the server takes them", () => {
  const r = check(form({ preset: "pilot", name: " pilot-b ", procs: "3", seeds: "4", generations: "6", killerGain: "1, 0", meanPartnership: "never, 30" }), options);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.request, { name: "pilot-b", preset: "pilot", seeds: 4, generations: 6, procs: 3, axes: { killerGain: [0, 1], meanPartnershipSeconds: [30, "never"] } });
  assert.deepEqual(r.cost, { cells: 4, seeds: 4, runs: 16, generations: 6, totalGenerations: 96 });
  const one = check(form({ killerGain: "0.5" }), options);
  assert.deepEqual(one.request.axes, { killerGain: [0.5] }, "one axis typed leaves the other to the grid");
  assert.equal(one.cost.cells, 1 * options.grid.meanPartnershipSeconds.length);
  const own = check(form({ preset: CUSTOM, name: "own", seeds: "2", generations: "3", killerGain: "0, 1", meanPartnership: "15, never" }), options);
  assert.deepEqual(own.request, { name: "own", seeds: 2, generations: 3, axes: { killerGain: [0, 1], meanPartnershipSeconds: [15, "never"] } }, "no preset is sent when there is none");
  assert.equal(JSON.parse(JSON.stringify(own.request)).axes.meanPartnershipSeconds[1], "never", "and it can be sent as JSON");
});

test("each thing that is wrong is said at the field it is wrong in, and no request is made", () => {
  const problem = (over, field) => {
    const r = check(form(over), options, []);
    assert.equal(r.request, null, JSON.stringify(over));
    return r.problems.find((p) => p.field === field)?.message;
  };
  assert.match(problem({ name: "" }, "name"), /Give the sweep a name/);
  assert.match(problem({ name: "   " }, "name"), /Give the sweep a name/);
  assert.match(problem({ name: "x".repeat(41) }, "name"), /at most 40 characters/);
  assert.match(problem({ name: "my sweep" }, "name"), /starts with a letter or a digit/);
  assert.match(problem({ name: "2024" }, "name"), /only digits/);
  const clash = check(form({ name: "mine" }), options, [sweep("other"), sweep("mine")]);
  assert.equal(clash.request, null);
  assert.match(clash.problems.find((p) => p.field === "name").message, /There is a sweep called “mine” already\. Give this one another name, or take that one up again/);
  assert.equal(check(form({ name: "Mine" }), options, [sweep("mine")]).request.name, "Mine", "names are told apart by case, as the results file does");
  assert.equal(check(form({ name: "mine" }), options, []).problems.length, 0, "and with no list of sweeps to go by, there is nothing to clash with");
  assert.match(problem({ seeds: "0" }, "seeds"), /Seeds must be a whole number, 1 or more/);
  assert.match(problem({ seeds: "2.5" }, "seeds"), /whole number/);
  assert.match(problem({ seeds: "101" }, "seeds"), /Seeds can be at most 100 here \(the command line has no such limit\)/);
  assert.match(problem({ generations: "1001" }, "generations"), /Generations can be at most 1,000 here/);
  assert.match(problem({ procs: "9" }, "procs"), /Processes can be at most 8 \(the processors this machine has\)/);
  assert.match(problem({ procs: "x" }, "procs"), /whole number/);
  assert.match(problem({ killerGain: "3" }, "killerGain"), /not a number from 0 to 1/);
  assert.match(problem({ meanPartnership: "-4" }, "meanPartnership"), /not a number of seconds/);
  assert.match(problem({ preset: CUSTOM }, "preset"), /Choose a preset, or give axes of your own/);
  assert.match(problem({ preset: CUSTOM, killerGain: "0, 1" }, "seeds"), /Without a preset, give the number of seeds/);
  assert.match(problem({ preset: CUSTOM, killerGain: "0, 1", seeds: "2" }, "generations"), /Without a preset, give the number of generations/);
  const all = check(form({ preset: "full", seeds: "100", generations: "1000" }), options);
  assert.match(all.problems.find((p) => p.field === "generations").message, /That is 2,500 runs of 1,000 generations, 2,500,000 in all; at most 300,000 here/);
  assert.deepEqual(all.cost.totalGenerations, 2_500_000, "and what it would cost is still told");
  assert.equal(check(form({ seeds: "x" }), options).cost, null, "a cost is not told for what cannot be worked out");
});

test("the checks accept and refuse what the server accepts and refuses, field by field", () => {
  const bases = [
    { preset: "smoke" },
    { preset: "full", name: "big", seeds: "3", generations: "3" },
    { preset: "full", name: "bigger" },
    { preset: CUSTOM, name: "own", seeds: "2", generations: "2", killerGain: "0, 1", meanPartnership: "15, never" },
  ];
  const samples = {
    name: ["pilot", "a", "x".repeat(40), "x".repeat(41), "", "2024", "20x4", "a b", "-a", ".a", "a/b", "a.b-c_d", "ü"],
    preset: ["smoke", "pilot", "full", CUSTOM],
    seeds: ["", "1", "2", "60", "61", "100", "101", "0", "1.5", "abc", "-1"],
    generations: ["", "1", "1000", "1001", "0", "2.5", "x"],
    procs: ["", "1", String(CORES), String(CORES + 1), "0", "1.5", "z"],
    killerGain: ["", "0", "1", "0, 0.5, 1", "1.0000001", "-0.1", "x", "0,1,,", "0 1 0"],
    meanPartnership: ["", "15", "never", "0.001", "0", "-3", "inf", "15, 30, never", "abc"],
  };
  // The request a person means by a form, made without any checking, as the server will see it.
  const naive = (f) => {
    const r = { name: nameOf(f, []).trim() };
    if (f.preset) r.preset = f.preset;
    for (const key of ["seeds", "generations", "procs"]) if (f[key].trim() !== "") r[key] = Number(f[key]);
    const words = (t) => t.split(/[\s,;]+/).filter(Boolean);
    const axes = {};
    if (words(f.killerGain).length) axes.killerGain = words(f.killerGain).map(Number);
    if (words(f.meanPartnership).length) axes.meanPartnershipSeconds = words(f.meanPartnership).map((w) => (/^(never|inf|infinity)$/i.test(w) ? "never" : Number(w)));
    if (Object.keys(axes).length) r.axes = axes;
    return r;
  };
  let compared = 0;
  for (const base of bases) {
    for (const [field, values] of Object.entries(samples)) {
      for (const value of values) {
        const f = form({ ...base, [field]: value });
        const ours = check(f, options, []);
        let theirs = null;
        try {
          parseRequest(naive(f), { cores: CORES });
        } catch (e) {
          theirs = e.message;
        }
        assert.equal(ours.problems.length === 0, theirs === null, `${JSON.stringify(f)}: the page says ${JSON.stringify(ours.problems)}, the server ${theirs}`);
        if (ours.request) assert.doesNotThrow(() => parseRequest(ours.request, { cores: CORES }), JSON.stringify(ours.request));
        if (ours.request) {
          const parsed = parseRequest(ours.request, { cores: CORES });
          assert.deepEqual(ours.cost, { cells: parsed.cells, seeds: parsed.seeds, runs: parsed.runs, generations: parsed.generations, totalGenerations: parsed.totalGenerations }, `the cost of ${JSON.stringify(f)}`);
        }
        compared++;
      }
    }
  }
  assert.ok(compared > 200, `${compared} forms compared`);
});

test("a number typed into a box has to be written plainly: the page is stricter about how than the server, which is given numbers", () => {
  const seeds = (text) => check(form({ seeds: text }), options).request?.seeds;
  assert.equal(seeds(" 7 "), 7, "spaces round it do not matter");
  assert.equal(seeds("007"), 7);
  for (const text of ["1e2", "1.0", "+3", "0x10", "3 4", "3,4", "٣"]) assert.equal(seeds(text), undefined, text);
  assert.equal(check(form({ seeds: "1e2" }), options).problems[0].field, "seeds");
});

test("a preset is offered with what it will run, and taking a sweep up again names it and the processes if valid", () => {
  assert.equal(presetLabel(options.presets[0]), "smoke (4 cells, 2 seeds, 5 generations)");
  assert.equal(presetLabel(options.presets[1]), "pilot (6 cells, 10 seeds, 100 generations)");
  assert.equal(presetLabel(options.presets[2]), "full (25 cells, 30 seeds, 200 generations)");
  assert.equal(presetLabel(options.presets[3]), "longterm (2 cells, 10 seeds, 100 generations)");
  assert.deepEqual(resumeRequest("pilot", form({ procs: "3" }), options), { resume: "pilot", procs: 3 });
  assert.deepEqual(resumeRequest("pilot", form(), options), { resume: "pilot" });
  assert.deepEqual(resumeRequest("2024", form({ procs: "99" }), options), { resume: "2024" }, "a number the server would refuse is left out, and a sweep with only digits in its name is still found by it");
  assert.doesNotThrow(() => parseRequest(resumeRequest("pilot", form({ procs: "3" }), options), { cores: CORES }));
});

test("a sweep can be taken up again from here when it is not complete and nothing is under way", () => {
  assert.equal(canResume(sweep("a"), { state: "idle" }), true);
  assert.equal(canResume(sweep("a", true), { state: "idle" }), false, "nothing is left to run");
  assert.equal(canResume(null, { state: "idle" }), false);
  for (const state of ["starting", "running", "stopping", "external"]) assert.equal(canResume(sweep("a"), { state }), false, state);
  assert.equal(canResume(sweep("a"), null), false, "before the runner has been heard from");
});

test("the runner's state is put into words: what it is doing, and how the last sweep ended", () => {
  const running = { state: "running", sweep: { name: "pilot", resumed: false, runs: 40, generations: 50, procs: 8 } };
  assert.deepEqual(describeRunner(running), { tone: "running", text: "Running “pilot”: 40 runs of 50 generations, on 8 processes." });
  assert.equal(describeRunner({ ...running, sweep: { ...running.sweep, resumed: true, procs: 1, runs: 1, generations: 1 } }).text, "Taking up “pilot”: 1 run of 1 generation, on 1 process.");
  assert.deepEqual(describeRunner({ state: "starting" }), { tone: "running", text: "Starting…" });
  assert.match(describeRunner({ state: "stopping", sweep: running.sweep }).text, /^Stopping “pilot”: each run keeps what it has stored/);
  assert.equal(describeRunner({ state: "stopping", sweep: null }).tone, "stopping");
  assert.match(describeRunner({ state: "external", external: { pid: 7, via: "command line", sweep: "full" } }).text, /A sweep, “full”, is running from the command line \(process 7\)\. Only one sweep runs at a time, and it can be stopped only where it was started/);
  assert.equal(describeRunner({ state: "idle" }).text, "No sweep is running.");
  assert.equal(describeRunner(null).tone, "idle");

  assert.equal(describeLast(null), null);
  assert.deepEqual(describeLast({ outcome: "finished", sweep: "pilot", finished: 40, failed: [], message: null }), { tone: "ok", text: "“pilot” finished: 40 runs played.", failures: [] });
  assert.equal(describeLast({ outcome: "finished", sweep: "pilot", finished: null, failed: [], message: null }).text, "“pilot” finished.");
  assert.equal(describeLast({ outcome: "stopped", sweep: "pilot", failed: [], message: null }).text, "“pilot” was stopped. Taking it up again goes on where it left off.");
  assert.equal(describeLast({ outcome: "stopped", sweep: "pilot", failed: [], message: "The runner had to be ended by force." }).text, "“pilot” was stopped. The runner had to be ended by force. Taking it up again goes on where it left off.");
  const failed = describeLast({ outcome: "failed", sweep: "pilot", finished: 38, failed: [{ seed: 3, killerGain: 1, meanPartnership: "never", message: "the worker exited (SIGKILL) before the run was done" }, { seed: 4, killerGain: 0, meanPartnership: 15, message: "x" }], message: null });
  assert.equal(failed.tone, "bad");
  assert.equal(failed.text, "“pilot” ended with 2 runs that did not finish.");
  assert.deepEqual(failed.failures, ["killerGain 1, meanPartnership never, seed 3: the worker exited (SIGKILL) before the run was done", "killerGain 0, meanPartnership 15, seed 4: x"]);
  assert.equal(describeLast({ outcome: "failed", sweep: "pilot", failed: [], message: "The runner ended without finishing (code 3)." }).text, "“pilot” did not finish. The runner ended without finishing (code 3).");
});

test("the runner is asked as often as the config says while a sweep is under way here, and less often otherwise", () => {
  const live = { pollSeconds: 5, idlePollFactor: 6 };
  for (const state of ["starting", "running", "stopping"]) {
    assert.equal(isActive({ state }), true);
    assert.equal(runnerPollMs({ state, live }), 5000, state);
  }
  for (const state of ["idle", "external"]) {
    assert.equal(isActive({ state }), false);
    assert.equal(runnerPollMs({ state, live }), 30000, state);
  }
  assert.equal(runnerPollMs({ state: "idle", live: { pollSeconds: 2, idlePollFactor: 3 } }), 6000, "from the config, not from a number of the page's");
  assert.equal(runnerPollMs(null), 30000, "with nothing known, slowly");
  assert.equal(isActive(null), false);
  assert.deepEqual(options.presets.map((p) => p.name), Object.keys(EXPERIMENT.sweep.presets));
});

test("a sweep is running when the runner says so, and none is when it is idle, whatever the last stored generation's age says", () => {
  const sweeps = [
    { name: "a", progress: { active: true, complete: false } },
    { name: "b", progress: { active: false, complete: false } },
    { name: "c", progress: { active: false, complete: true } },
    { name: "d", progress: null },
  ];
  const actives = (runner) => followRunner(sweeps, runner).map((s) => s.progress?.active ?? null);
  assert.deepEqual(actives({ state: "idle" }), [false, false, false, null], "idle: a stop, or a run that ended, is not 'running' for two minutes more");
  for (const state of ["starting", "running", "stopping"]) assert.deepEqual(actives({ state, sweep: { name: "b" } }), [false, true, false, null], `${state}: the one under way is running, from its first moment`);
  assert.deepEqual(actives({ state: "starting", sweep: null }), [false, false, false, null], "before it is known which, none");
  assert.deepEqual(actives({ state: "external", external: { pid: 1 } }), [true, false, false, null], "with a sweep from elsewhere the reader's guess stands");
  assert.deepEqual(actives(null), [true, false, false, null], "and before the runner has been heard from");
  assert.equal(followRunner(sweeps, { state: "external" }), sweeps, "the same list, not a copy");
  assert.equal(followRunner(null, { state: "idle" }), null, "no results, no list");
  const [a] = followRunner(sweeps, { state: "idle" });
  assert.deepEqual([a.name, a.progress.complete, sweeps[0].progress.active], ["a", false, true], "the rest of it is kept, and the list it was given is not changed");
  const same = followRunner(sweeps, { state: "running", sweep: { name: "a" } });
  assert.equal(same[0], sweeps[0], "a sweep that already says what the runner says is not copied");
});

test("the sweep list is asked at the quick rate while a sweep is under way here, even before the list shows it", () => {
  const list = { live: { pollSeconds: 5, idlePollFactor: 6 }, sweeps: [{ progress: { active: false } }] };
  assert.equal(pollDelayMs(list), 30000);
  assert.equal(pollDelayMs(list, true), 5000);
  assert.equal(pollDelayMs(null, true), 30000, "with nothing known, slowly, whatever is said");
});
