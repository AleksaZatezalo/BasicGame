import test from "node:test";
import assert from "node:assert/strict";
import { EXPERIMENT } from "@arena/shared";
import { axesText, presetAxes } from "../src/presets.js";

// An experiment whose only preset is "mine", with the given axes, over the given grid.
const withPreset = (axes, grid = EXPERIMENT.sweep.grid) => ({ ...EXPERIMENT, sweep: { ...EXPERIMENT.sweep, grid, presets: { mine: { axes, seeds: 1, generations: 1 } } } });

test("the presets run over the corners of the grid, over the values the pilot and the long-term one write out, and over the whole grid", () => {
  assert.deepEqual(presetAxes("smoke"), { killerGain: [0, 1], meanPartnershipSeconds: [15, 240] });
  assert.deepEqual(presetAxes("pilot"), { killerGain: [0, 0.05, 1], meanPartnershipSeconds: [15, 240] });
  assert.deepEqual(presetAxes("full"), EXPERIMENT.sweep.grid);
  assert.deepEqual(presetAxes("longterm"), { killerGain: [0, 1], meanPartnershipSeconds: [2400] });
  assert.throws(() => presetAxes("huge"), /no preset called huge: the presets are smoke, pilot, full, longterm/);
  assert.throws(() => presetAxes("toString"), /no preset called toString/, "a preset is one the config names, not one that every object has");
});

test("the corners of a grid are the first and last value of each axis, or all of an axis that has two or one", () => {
  const corners = (killerGain, meanPartnershipSeconds) => presetAxes("mine", withPreset("corners", { killerGain, meanPartnershipSeconds }));
  assert.deepEqual(corners([0, 0.25, 0.5, 1], [15, 30, 60]), { killerGain: [0, 1], meanPartnershipSeconds: [15, 60] });
  assert.deepEqual(corners([0, 1], [15]), { killerGain: [0, 1], meanPartnershipSeconds: [15] });
  assert.deepEqual(corners([0.5], [15, 240]), { killerGain: [0.5], meanPartnershipSeconds: [15, 240] });
});

test("a preset's own axes are used as written, as a copy, and any value of the engine's domain will do, a partnership that never ends included", () => {
  const experiment = withPreset({ killerGain: [0, 0.5], meanPartnershipSeconds: [30, Infinity] });
  const axes = presetAxes("mine", experiment);
  assert.deepEqual(axes, { killerGain: [0, 0.5], meanPartnershipSeconds: [30, Infinity] });
  axes.killerGain.push(1);
  assert.deepEqual(experiment.sweep.presets.mine.axes.killerGain, [0, 0.5], "the config is not changed by what a sweep does with its axes");
  assert.deepEqual(presetAxes("mine", withPreset({ killerGain: [0.25], meanPartnershipSeconds: [1e-3] })), { killerGain: [0.25], meanPartnershipSeconds: [1e-3] }, "one value each is a grid of one cell");
});

test("a mistake in a preset's axes is an error, and not a different sweep: a word that is not one of the two used to give the whole grid", () => {
  const mistakes = [
    ["corner", /must be "corners", "grid", or the values of killerGain and meanPartnershipSeconds/],
    ["GRID", /must be "corners"/],
    [null, /must be "corners"/],
    [[0, 1], /must be "corners"/],
    [{ killerGain: [0, 1] }, /need a list of values of meanPartnershipSeconds/],
    [{ killerGain: [], meanPartnershipSeconds: [15] }, /need a list of values of killerGain/],
    [{ killerGain: 1, meanPartnershipSeconds: [15] }, /need a list of values of killerGain/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: [15], gain: [1] }, /have gain: they are killerGain and meanPartnershipSeconds/],
    [{ killerGain: [0, 1.5], meanPartnershipSeconds: [15] }, /have a value of killerGain that the engine cannot run/],
    [{ killerGain: [-0.1, 1], meanPartnershipSeconds: [15] }, /killerGain that the engine cannot run/],
    [{ killerGain: [0, NaN], meanPartnershipSeconds: [15] }, /killerGain that the engine cannot run/],
    [{ killerGain: ["0.5"], meanPartnershipSeconds: [15] }, /killerGain that the engine cannot run/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: [0, 15] }, /have a value of meanPartnershipSeconds that the engine cannot run/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: [-15] }, /meanPartnershipSeconds that the engine cannot run/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: ["never"] }, /meanPartnershipSeconds that the engine cannot run/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: ["15"] }, /meanPartnershipSeconds that the engine cannot run/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: [NaN] }, /meanPartnershipSeconds that the engine cannot run/],
    [{ killerGain: [1, 0], meanPartnershipSeconds: [15] }, /need the values of killerGain to increase/],
    [{ killerGain: [0, 0, 1], meanPartnershipSeconds: [15] }, /need the values of killerGain to increase/],
    [{ killerGain: [0, 1], meanPartnershipSeconds: [240, 15] }, /need the values of meanPartnershipSeconds to increase/],
  ];
  for (const [axes, message] of mistakes) assert.throws(() => presetAxes("mine", withPreset(axes)), message, JSON.stringify(axes));
  assert.throws(() => presetAxes("mine", withPreset("corner")), { message: /^preset mine: its axes/ }, "and says which preset it is");
  assert.doesNotThrow(() => presetAxes("mine", withPreset({ killerGain: [0, 1], meanPartnershipSeconds: [15] })));
});

test("the long-term preset is the two ends of killerGain, a kill that gains nothing and the plain game, with a length well beyond the grid's and a generation's", () => {
  const { axes, seeds, generations } = EXPERIMENT.sweep.presets.longterm;
  assert.deepEqual(axes.killerGain, [0, 1], "no reward for killing, and the full reward");
  assert.equal(axes.meanPartnershipSeconds.length, 1, "one length, so two cells");
  const [length] = axes.meanPartnershipSeconds;
  const longest = Math.max(...EXPERIMENT.sweep.grid.meanPartnershipSeconds);
  assert.ok(length >= 10 * longest, `${length} s is at least ten times the grid's longest, ${longest} s`);
  assert.ok(Number.isFinite(length), "it is a length, not never: partnerships still end by separation, only later");
  assert.ok(length / 2 > EXPERIMENT.generationSeconds, `a pair's first separation is ${length / 2} s away on average, further off than the ${EXPERIMENT.generationSeconds} s of a generation`);
  assert.deepEqual([seeds, generations], [EXPERIMENT.sweep.presets.pilot.seeds, EXPERIMENT.sweep.presets.pilot.generations], "with the pilot's seeds and generations, so that its cells can be read beside the pilot's");
  const generationsInAll = (p) => p.axes.killerGain.length * p.axes.meanPartnershipSeconds.length * p.seeds * p.generations;
  assert.ok(generationsInAll(EXPERIMENT.sweep.presets.longterm) < generationsInAll(EXPERIMENT.sweep.presets.pilot), "and is a smaller sweep than the pilot");
});

test("a preset's axes are in words as they are in the help: the two words, or the values of each axis, with never for a length that does not end", () => {
  assert.equal(axesText("corners"), "corners");
  assert.equal(axesText("grid"), "grid");
  assert.equal(axesText(EXPERIMENT.sweep.presets.pilot.axes), "killerGain [0, 0.05, 1] x meanPartnershipSeconds [15, 240]");
  assert.equal(axesText({ killerGain: [0], meanPartnershipSeconds: [30, Infinity] }), "killerGain [0] x meanPartnershipSeconds [30, never]");
});
