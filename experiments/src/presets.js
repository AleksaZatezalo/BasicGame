// What the presets are and how many processes a sweep uses unless told. Pure, and light to import: the server's website
// reads these without loading the simulation.

import os from "node:os";
import { EXPERIMENT } from "@arena/shared";

const corners = (values) => (values.length <= 2 ? [...values] : [values[0], values[values.length - 1]]);

/** The axes a preset runs over: the first and last value of each axis of the grid ("corners"), or every value ("grid"). */
export function presetAxes(preset, experiment = EXPERIMENT) {
  const p = Object.hasOwn(experiment.sweep.presets, preset) ? experiment.sweep.presets[preset] : null;
  if (!p) throw new Error(`no preset called ${preset}: the presets are ${Object.keys(experiment.sweep.presets).join(", ")}`);
  const { killerGain, meanPartnershipSeconds } = experiment.sweep.grid;
  return p.axes === "corners" ? { killerGain: corners(killerGain), meanPartnershipSeconds: corners(meanPartnershipSeconds) } : { killerGain: [...killerGain], meanPartnershipSeconds: [...meanPartnershipSeconds] };
}

/** How many processes a sweep uses unless told: every core but `control.spareCores`, and at least one. */
export const defaultProcs = (cores = os.availableParallelism(), experiment = EXPERIMENT) => Math.max(1, cores - experiment.control.spareCores);
