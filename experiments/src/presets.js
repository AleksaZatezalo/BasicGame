// What the presets are and how many processes a sweep uses unless told. Pure, and light to import: the server's website
// reads these without loading the simulation.

import os from "node:os";
import { EXPERIMENT } from "@arena/shared";

const corners = (values) => (values.length <= 2 ? [...values] : [values[0], values[values.length - 1]]);

const AXES = ["killerGain", "meanPartnershipSeconds"];
// The two controls' domains are the engine's: a killerGain from 0 to 1, a partnership length above 0 (Infinity is never).
const IN_DOMAIN = {
  killerGain: (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1,
  meanPartnershipSeconds: (v) => typeof v === "number" && v > 0,
};

/** The values of each axis that a preset writes out. A mistake in the config is an error here, not a different sweep. */
function writtenOut(axes, preset) {
  const wrong = (what) => new Error(`preset ${preset}: its axes ${what}`);
  if (axes === null || typeof axes !== "object" || Array.isArray(axes)) throw wrong(`must be "corners", "grid", or the values of ${AXES.join(" and ")}`);
  const extra = Object.keys(axes).filter((k) => !AXES.includes(k));
  if (extra.length > 0) throw wrong(`have ${extra.join(", ")}: they are ${AXES.join(" and ")}`);
  const out = {};
  for (const key of AXES) {
    const values = axes[key];
    if (!Array.isArray(values) || values.length === 0) throw wrong(`need a list of values of ${key}`);
    if (!values.every(IN_DOMAIN[key])) throw wrong(`have a value of ${key} that the engine cannot run`);
    if (!values.every((v, i) => i === 0 || v > values[i - 1])) throw wrong(`need the values of ${key} to increase`);
    out[key] = [...values];
  }
  return out;
}

/**
 * The axes a preset runs over: the first and last value of each axis of the grid ("corners"), every value of the grid ("grid"),
 * or the values that the preset writes out itself.
 */
export function presetAxes(preset, experiment = EXPERIMENT) {
  const p = Object.hasOwn(experiment.sweep.presets, preset) ? experiment.sweep.presets[preset] : null;
  if (!p) throw new Error(`no preset called ${preset}: the presets are ${Object.keys(experiment.sweep.presets).join(", ")}`);
  const { killerGain, meanPartnershipSeconds } = experiment.sweep.grid;
  if (p.axes === "corners") return { killerGain: corners(killerGain), meanPartnershipSeconds: corners(meanPartnershipSeconds) };
  if (p.axes === "grid") return { killerGain: [...killerGain], meanPartnershipSeconds: [...meanPartnershipSeconds] };
  return writtenOut(p.axes, preset);
}

/** A preset's axes in words, for a person: "corners", "grid", or the values of each axis. */
export function axesText(axes) {
  if (typeof axes === "string") return axes;
  const list = (values) => `[${values.map((v) => (v === Infinity ? "never" : v)).join(", ")}]`;
  return AXES.map((key) => `${key} ${list(axes[key])}`).join(" x ");
}

/** How many processes a sweep uses unless told: every core but `control.spareCores`, and at least one. */
export const defaultProcs = (cores = os.availableParallelism(), experiment = EXPERIMENT) => Math.max(1, cores - experiment.control.spareCores);
