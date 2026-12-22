// What the run panel does apart from drawing it: the form, the request it makes, what that request will cost, the problems
// that can be found before the server is asked, and the runner's state in words. No DOM and no React, so tests can run it.
//
// The server checks every request again and is the one that decides. These checks only save a round trip, and
// web/test/runner.test.js holds them to the server's (experiments/src/request.js): they accept and refuse the same requests.
// What the form may offer, and the limits, come from the server with the runner's state; nothing here has a number of its own.

export const NEVER = "never";
export const CUSTOM = ""; // the preset choice that means axes of one's own

const ACTIVE = ["starting", "running", "stopping"];
export const isActive = (runner) => ACTIVE.includes(runner?.state);

const FALLBACK_POLL_MS = 30_000; // before the server has said how often to ask

/** How long to wait before asking the runner again: the poll interval while a sweep is under way here, and longer while not. */
export function runnerPollMs(runner) {
  const live = runner?.live;
  if (!live) return FALLBACK_POLL_MS;
  return live.pollSeconds * 1000 * (isActive(runner) ? 1 : live.idlePollFactor);
}

/**
 * The sweeps with `active` taken from the runner, for the admin who has it: the sweep it has under way is running, and when it
 * is idle none is, for it holds the results file whenever anything is being written. The reader can only guess, from how long ago
 * a generation was stored, which is wrong for a while after a start and after a stop. With a sweep from the command line, or
 * before the runner has been heard from, the guess stands.
 */
export function followRunner(sweeps, runner) {
  if (!sweeps || !runner) return sweeps;
  const underway = isActive(runner);
  if (!underway && runner.state !== "idle") return sweeps;
  const name = underway ? (runner.sweep?.name ?? null) : null;
  return sweeps.map((s) => {
    const active = s.name === name;
    return !s.progress || s.progress.active === active ? s : { ...s, progress: { ...s.progress, active } };
  });
}

const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const short = (text) => (text.length > 20 ? `${text.slice(0, 20)}…` : text);

// ---- the form ------------------------------------------------------------------------------------------
// Everything in the form is text, as typed. `name` is null until the user types one, so that the suggestion follows the preset.

export const emptyForm = (options) => ({ preset: options.presets[0]?.name ?? CUSTOM, name: null, procs: "", seeds: "", generations: "", killerGain: "", meanPartnership: "" });

/** A name no sweep has, from the preset's own: pilot, then pilot-2, pilot-3. */
export function suggestName(preset, sweeps = []) {
  const taken = new Set(sweeps.map((s) => s.name));
  const base = preset || "sweep";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export const nameOf = (form, sweeps) => (form.name === null ? suggestName(form.preset, sweeps) : form.name);

/**
 * What a box left blank stands for, to show in it: the chosen preset's seeds, generations and axes; with no preset, the
 * grid's axes and nothing for the two counts, which then have to be given.
 */
export function blanks(form, options) {
  const preset = options.presets.find((p) => p.name === form.preset) ?? null;
  const axes = preset?.axes ?? options.grid;
  return {
    preset,
    seeds: preset ? String(preset.seeds) : "",
    generations: preset ? String(preset.generations) : "",
    killerGain: axes.killerGain.join(", "),
    meanPartnership: axes.meanPartnershipSeconds.join(", "),
  };
}

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;

const NO_LIMIT = "here (the command line has no such limit)";

// A whole number typed in a box: { value } (null if the box is empty) or { error }.
function whole(text, { max, label, over = NO_LIMIT }) {
  const t = String(text ?? "").trim();
  if (t === "") return { value: null };
  if (!/^\d+$/.test(t) || Number(t) < 1) return { error: `${label} must be a whole number, 1 or more.` };
  if (Number(t) > max) return { error: `${label} can be at most ${max.toLocaleString("en-US")} ${over}.` };
  return { value: Number(t) };
}

/**
 * One axis typed as a list ("0, 0.5, 1"; for lengths also "never"): { values } sorted and without repeats, null if the box is
 * empty, or { error }. `kind` is "gain" (0 to 1) or "length" (seconds above 0, or never).
 */
export function parseAxis(text, kind, limits) {
  const words = String(text ?? "").split(/[\s,;]+/).filter(Boolean);
  if (words.length === 0) return { values: null };
  if (words.length > limits.maxAxisValues) return { error: `An axis can have at most ${limits.maxAxisValues} values here (the command line has no such limit).` };
  const values = [];
  for (const word of words) {
    if (kind === "length" && /^(never|inf|infinity)$/i.test(word)) {
      values.push(Infinity);
      continue;
    }
    const n = NUMBER.test(word) ? Number(word) : NaN;
    if (kind === "gain" && !(n >= 0 && n <= 1)) return { error: `“${short(word)}” is not a number from 0 to 1.` };
    if (kind === "length" && !(Number.isFinite(n) && n > 0)) return { error: `“${short(word)}” is not a number of seconds above 0, or “never”.` };
    values.push(n === 0 ? 0 : n);
  }
  return { values: [...new Set(values)].sort((a, b) => a - b) };
}

const toWire = (values) => values.map((v) => (v === Infinity ? NEVER : v));
const fromWire = (values) => values.map((v) => (v === NEVER ? Infinity : v));

/** What a check of the form finds: `request` to send (null if there are problems), the `problems` as { field, message }, and `cost` when it can be told. */
export function check(form, options, sweeps = []) {
  const { limits } = options;
  const problems = [];
  const fail = (field, message) => problems.push({ field, message });
  const request = {};
  const preset = options.presets.find((p) => p.name === form.preset) ?? null;

  const name = nameOf(form, sweeps).trim();
  if (name === "") fail("name", "Give the sweep a name.");
  else if (name.length > limits.nameLength) fail("name", `A name can have at most ${limits.nameLength} characters.`);
  else if (!new RegExp(options.namePattern).test(name)) fail("name", "A name starts with a letter or a digit, and uses only letters, digits, dots, hyphens and underscores.");
  else if (/^\d+$/.test(name)) fail("name", "A name cannot be only digits: an address would take it for a sweep's number.");
  else if (sweeps.some((s) => s.name === name)) fail("name", `There is a sweep called “${name}” already. Give this one another name, or take that one up again.`);
  else request.name = name;

  if (preset) request.preset = preset.name;

  const seeds = whole(form.seeds, { max: limits.maxSeeds, label: "Seeds" });
  const generations = whole(form.generations, { max: limits.maxGenerations, label: "Generations" });
  const procs = whole(form.procs, { max: options.cores, label: "Processes", over: "(the processors this machine has)" });
  if (seeds.error) fail("seeds", seeds.error);
  if (generations.error) fail("generations", generations.error);
  if (procs.error) fail("procs", procs.error);
  if (typeof seeds.value === "number") request.seeds = seeds.value;
  if (typeof generations.value === "number") request.generations = generations.value;
  if (typeof procs.value === "number") request.procs = procs.value;

  const gains = parseAxis(form.killerGain, "gain", limits);
  const lengths = parseAxis(form.meanPartnership, "length", limits);
  if (gains.error) fail("killerGain", gains.error);
  if (lengths.error) fail("meanPartnership", lengths.error);
  const own = Boolean(gains.values || lengths.values);
  if (gains.values || lengths.values) {
    request.axes = {};
    if (gains.values) request.axes.killerGain = gains.values;
    if (lengths.values) request.axes.meanPartnershipSeconds = toWire(lengths.values);
  }

  if (!preset && !own) fail("preset", "Choose a preset, or give axes of your own.");
  if (!preset && seeds.value === null) fail("seeds", "Without a preset, give the number of seeds.");
  if (!preset && generations.value === null) fail("generations", "Without a preset, give the number of generations.");

  // What it will cost: the axes it will run over, the seeds and the generations, from the form or else from the preset.
  const grid = options.grid;
  const killerGain = gains.values ?? (own ? fromWire(grid.killerGain) : fromWire(preset?.axes.killerGain ?? []));
  const lengthAxis = lengths.values ?? (own ? fromWire(grid.meanPartnershipSeconds) : fromWire(preset?.axes.meanPartnershipSeconds ?? []));
  const nSeeds = seeds.value ?? preset?.seeds ?? null;
  const nGenerations = generations.value ?? preset?.generations ?? null;
  let cost = null;
  if (killerGain.length > 0 && lengthAxis.length > 0 && nSeeds !== null && nGenerations !== null && !seeds.error && !generations.error && !gains.error && !lengths.error) {
    const cells = killerGain.length * lengthAxis.length;
    const runs = cells * nSeeds;
    cost = { cells, seeds: nSeeds, runs, generations: nGenerations, totalGenerations: runs * nGenerations };
    if (cost.totalGenerations > limits.maxTotalGenerations) {
      fail("generations", `That is ${count(runs, "run")} of ${count(nGenerations, "generation")}, ${cost.totalGenerations.toLocaleString("en-US")} in all; at most ${limits.maxTotalGenerations.toLocaleString("en-US")} here (the command line has no such limit).`);
    }
  }
  return { request: problems.length === 0 ? request : null, problems, cost };
}

/** What the request will do, in a line: "4 cells × 2 seeds = 8 runs of 5 generations, 40 generations in all". */
export function costText(cost) {
  if (!cost) return "";
  return `${count(cost.cells, "cell")} × ${count(cost.seeds, "seed")} = ${count(cost.runs, "run")} of ${count(cost.generations, "generation")}, ${count(cost.totalGenerations, "generation")} in all`;
}

/** An option of the preset box. */
export function presetLabel(preset) {
  const cells = preset.axes.killerGain.length * preset.axes.meanPartnershipSeconds.length;
  return `${preset.name} (${count(cells, "cell")}, ${count(preset.seeds, "seed")}, ${count(preset.generations, "generation")})`;
}

/** The request to take a sweep up again: its name, and the number of processes if the box has a valid one. */
export function resumeRequest(sweepName, form, options) {
  const procs = whole(form.procs, { max: options.cores, label: "Processes" });
  return procs.value ? { resume: sweepName, procs: procs.value } : { resume: sweepName };
}

/** A sweep can be taken up again from here when it is not complete and nothing is running. */
export const canResume = (sweep, runner) => Boolean(sweep) && !sweep.progress?.complete && runner?.state === "idle";

// ---- the runner in words -------------------------------------------------------------------------------

/** { tone, text } for what the runner is doing now. */
export function describeRunner(runner) {
  const sweep = runner?.sweep;
  switch (runner?.state) {
    case "starting":
      return { tone: "running", text: "Starting…" };
    case "running":
      return {
        tone: "running",
        text: `${sweep.resumed ? "Taking up" : "Running"} “${sweep.name}”: ${count(sweep.runs, "run")} of ${count(sweep.generations, "generation")}, on ${count(sweep.procs, "process", "processes")}.`,
      };
    case "stopping":
      return { tone: "stopping", text: `Stopping${sweep ? ` “${sweep.name}”` : ""}: each run keeps what it has stored, and the sweep can be taken up again.` };
    case "external": {
      const e = runner.external;
      return { tone: "external", text: `A sweep${e.sweep ? `, “${e.sweep}”,` : ""} is running from the ${e.via ?? "command line"} (process ${e.pid}). Only one sweep runs at a time, and it can be stopped only where it was started.` };
    }
    default:
      return { tone: "idle", text: "No sweep is running." };
  }
}

/** How the last sweep started here ended: { tone, text, failures } or null. A failure is a line: the cell, the seed, and why. */
export function describeLast(last) {
  if (!last) return null;
  const name = last.sweep ? `“${last.sweep}”` : "The sweep";
  const failures = (last.failed ?? []).map((f) => `killerGain ${f.killerGain}, meanPartnership ${f.meanPartnership}, seed ${f.seed}: ${f.message}`);
  const said = last.message ? ` ${last.message}` : "";
  if (last.outcome === "finished") return { tone: "ok", text: `${name} finished${typeof last.finished === "number" ? `: ${count(last.finished, "run")} played` : ""}.${said}`, failures };
  if (last.outcome === "stopped") return { tone: "warn", text: `${name} was stopped.${said} Taking it up again goes on where it left off.`, failures };
  return { tone: "bad", text: `${failures.length ? `${name} ended with ${count(failures.length, "run")} that did not finish.` : `${name} did not finish.`}${said}`, failures };
}
