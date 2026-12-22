// What a request to run a sweep may say, and the checks on it. The website's server checks a request with this before it
// starts anything, and the runner checks it again before it touches the results file, so only a request that passed is
// ever acted on. The limits are EXPERIMENT.control's. The command line makes its own plan and has none of them.
//
//   { name?, preset?, seeds?, generations?, axes?: { killerGain?: [..], meanPartnershipSeconds?: [..] }, procs? }   a new sweep
//   { resume: "name", procs? }                                                                                      take one up again
//
// A new sweep needs a preset or axes of its own; whatever it does not say comes from the preset, or for an axis from the grid.
// "never" is a partnership length with no end (JSON has no Infinity), and an axis is sorted with repeated values dropped.

import os from "node:os";
import { EXPERIMENT } from "@arena/shared";
import { defaultProcs, presetAxes } from "./presets.js";

/** The letters a sweep's name may use. It ends up in addresses, so nothing that would need escaping. */
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const FIELDS = ["name", "preset", "seeds", "generations", "axes", "procs", "resume"];
const AXIS_KEYS = ["killerGain", "meanPartnershipSeconds"];
const NO_LIMIT = "the command line has no such limit";

/** A request that cannot be accepted. `field` is the part of it that is wrong, when there is one. */
export class RequestError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = "RequestError";
    this.field = field;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const given = (v) => v !== undefined && v !== null;
// A value as it is quoted back in a message, short, whatever it was.
const show = (v) => (typeof v === "string" ? JSON.stringify(v.length > 24 ? `${v.slice(0, 24)}…` : v) : typeof v === "number" ? String(v) : Array.isArray(v) ? "a list" : isObject(v) ? "an object" : String(v));

function count(value, field, max) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new RequestError(`${field} must be a whole number, 1 or more, not ${show(value)}`, field);
  if (value > max) throw new RequestError(`${field} can be at most ${max} from the website (${NO_LIMIT})`, field);
  return value;
}

function checkName(name, control, field = "name") {
  if (typeof name !== "string" || name === "") throw new RequestError("name must be text", field);
  if (name.length > control.nameLength) throw new RequestError(`name can be at most ${control.nameLength} characters`, field);
  if (!NAME_PATTERN.test(name)) throw new RequestError("name must start with a letter or a digit, and use only letters, digits, dots, hyphens and underscores", field);
  if (/^\d+$/.test(name)) throw new RequestError("name cannot be only digits: an address would take it for a sweep's number", field);
  return name;
}

// The two controls' domains are the engine's (a killerGain from 0 to 1, a mean partnership above 0 or never); a value outside
// them would fail in every run of the sweep, so it is refused here instead.
function axis(values, key, max) {
  const field = `axes.${key}`;
  if (!Array.isArray(values) || values.length === 0) throw new RequestError(`${field} must be a list with at least one value`, field);
  if (values.length > max) throw new RequestError(`${field} can have at most ${max} values from the website (${NO_LIMIT})`, field);
  const parsed = values.map((v) => {
    if (key === "killerGain") {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new RequestError(`${field} values must be numbers from 0 to 1, not ${show(v)}`, field);
      return v === 0 ? 0 : v;
    }
    if (v === "never" || v === Infinity) return Infinity;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new RequestError(`${field} values must be a number of seconds above 0, or "never", not ${show(v)}`, field);
    return v;
  });
  return [...new Set(parsed)].sort((a, b) => a - b);
}

/**
 * Check a request and fill in what it leaves out. Returns { resume, name, preset, seeds, generations, axes, procs, cells, runs,
 * totalGenerations } with the axes as numbers (Infinity for never), or throws a RequestError that says what is wrong.
 * A resume names a sweep and nothing else is known about it until the results file is read, so only `resume` and `procs` are set.
 */
export function parseRequest(raw, { experiment = EXPERIMENT, cores = os.availableParallelism() } = {}) {
  const { control, sweep } = experiment;
  if (!isObject(raw)) throw new RequestError("The request must be an object");
  const unknown = Object.keys(raw).filter((k) => !FIELDS.includes(k));
  if (unknown.length > 0) throw new RequestError(`Unknown ${unknown.length === 1 ? "field" : "fields"}: ${unknown.map(show).join(", ")}`, unknown[0]);

  let procs = defaultProcs(cores, experiment);
  if (given(raw.procs)) {
    if (typeof raw.procs !== "number" || !Number.isInteger(raw.procs) || raw.procs < 1 || raw.procs > cores) throw new RequestError(`procs must be a whole number from 1 to ${cores} (the processors this machine has), not ${show(raw.procs)}`, "procs");
    procs = raw.procs;
  }

  if (given(raw.resume)) {
    const others = Object.keys(raw).filter((k) => given(raw[k]) && k !== "resume" && k !== "procs");
    if (others.length > 0) throw new RequestError(`Taking a sweep up again needs only its name, and procs if wanted, not ${others.join(", ")}`, others[0]);
    if (typeof raw.resume !== "string" || raw.resume === "") throw new RequestError("resume must be the name of a sweep", "resume");
    return { resume: raw.resume, name: raw.resume, preset: null, seeds: null, generations: null, axes: null, procs, cells: null, runs: null, totalGenerations: null };
  }

  const preset = given(raw.preset) ? raw.preset : null;
  if (preset !== null && (typeof preset !== "string" || !Object.hasOwn(sweep.presets, preset))) throw new RequestError(`preset must be one of ${Object.keys(sweep.presets).join(", ")}, not ${show(preset)}`, "preset");

  let own = null;
  if (given(raw.axes)) {
    if (!isObject(raw.axes)) throw new RequestError("axes must be an object with killerGain and meanPartnershipSeconds", "axes");
    const extra = Object.keys(raw.axes).filter((k) => !AXIS_KEYS.includes(k));
    if (extra.length > 0) throw new RequestError(`axes has no ${extra.map(show).join(", ")}: its parts are killerGain and meanPartnershipSeconds`, "axes");
    if (!AXIS_KEYS.some((k) => given(raw.axes[k]))) throw new RequestError("axes must give killerGain, meanPartnershipSeconds, or both", "axes");
    own = {
      killerGain: given(raw.axes.killerGain) ? axis(raw.axes.killerGain, "killerGain", control.maxAxisValues) : [...sweep.grid.killerGain],
      meanPartnershipSeconds: given(raw.axes.meanPartnershipSeconds) ? axis(raw.axes.meanPartnershipSeconds, "meanPartnershipSeconds", control.maxAxisValues) : [...sweep.grid.meanPartnershipSeconds],
    };
  }
  if (preset === null && own === null) throw new RequestError("Give a preset, or axes of your own", "preset");

  const p = preset === null ? null : sweep.presets[preset];
  const wanted = (value, preferred, field) => {
    if (given(value)) return value;
    if (preferred === undefined) throw new RequestError(`Without a preset, a sweep needs ${field}`, field);
    return preferred;
  };
  const seeds = count(wanted(raw.seeds, p?.seeds, "seeds"), "seeds", control.maxSeeds);
  const generations = count(wanted(raw.generations, p?.generations, "generations"), "generations", control.maxGenerations);
  const named = given(raw.name) ? raw.name : preset;
  if (named === null) throw new RequestError("Give the sweep a name", "name");
  const name = checkName(named, control);

  const axes = own ?? presetAxes(preset, experiment);
  const cells = axes.killerGain.length * axes.meanPartnershipSeconds.length;
  const runs = cells * seeds;
  const totalGenerations = runs * generations;
  if (totalGenerations > control.maxTotalGenerations) {
    throw new RequestError(`That is ${runs} runs of ${generations} generations, ${totalGenerations} in all; at most ${control.maxTotalGenerations} from the website (${NO_LIMIT})`, "generations");
  }
  return { resume: null, name, preset, seeds, generations, axes, procs, cells, runs, totalGenerations };
}

/** The smallest request that parses to `parsed`: what the server hands the runner, so that what runs is what it checked. */
export function toRequest(parsed) {
  if (parsed.resume !== null) return { resume: parsed.resume, procs: parsed.procs };
  const { name, preset, seeds, generations, axes, procs } = parsed;
  return { name, preset, seeds, generations, axes, procs };
}

const wireAxes = (axes) => ({ killerGain: [...axes.killerGain], meanPartnershipSeconds: axes.meanPartnershipSeconds.map((v) => (v === Infinity ? "never" : v)) });

/** What a page needs to offer the choices and to say what each will cost, with "never" in place of Infinity: the presets as they will run, the grid, the limits. */
export function describeOptions({ experiment = EXPERIMENT, cores = os.availableParallelism() } = {}) {
  const { control, sweep } = experiment;
  const presets = Object.entries(sweep.presets).map(([name, p]) => ({ name, seeds: p.seeds, generations: p.generations, axes: wireAxes(presetAxes(name, experiment)) }));
  return {
    presets,
    grid: wireAxes(sweep.grid),
    limits: { nameLength: control.nameLength, maxSeeds: control.maxSeeds, maxGenerations: control.maxGenerations, maxAxisValues: control.maxAxisValues, maxTotalGenerations: control.maxTotalGenerations },
    namePattern: NAME_PATTERN.source,
    cores,
    defaultProcs: defaultProcs(cores, experiment),
  };
}
