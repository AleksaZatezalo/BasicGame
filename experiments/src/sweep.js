// A sweep: every seed in every cell of a grid of the two controls, played in parallel processes and stored as it goes.
//
// Planning is pure. Running creates the sweep in the store if it is new, or takes up an existing one where it left off:
// a sweep is identified by its name, and refuses to continue if its config is not the one it was made with.

import { fork } from "node:child_process";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { engineConfigFor, strategiesToArray } from "./evolution.js";
import { labelsForShares } from "./population.js";
import { defaultProcs, presetAxes } from "./presets.js";
import { applySettings } from "./settings.js";
import { gitInfo, hashOf } from "./store.js";

export { defaultProcs, presetAxes };

/** A partnership length as a word or a number to read: "never" for one that does not end. */
export const lengthText = (seconds) => (seconds === Infinity ? "never" : String(seconds));
export const SCHEMA = 1;

const plain = (value) => JSON.parse(JSON.stringify(value, (k, v) => (typeof v === "number" && !Number.isFinite(v) ? `${v}` : v)), (k, v) => (v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v));

/** The part of EXPERIMENT that decides what a run does: the rest only says how results are read, shown and requested (and what the settings' defaults are). */
export function simulationPart(experiment = EXPERIMENT) {
  const { stats, sweep, live, control, settings, strategies, ...rest } = experiment;
  return { ...plain(rest), strategies: strategiesToArray(plain(strategies)) };
}

/**
 * The plan for a sweep: its axes, seeds and generations from a preset (with any of them overridden), and every run it
 * needs. Seeds are 1..seeds. `axes` overrides the grid with { killerGain: [...], meanPartnershipSeconds: [...] }, and `settings`
 * the defaults of { killing, startingShares, giftBenefit } (settings.js) for every cell.
 */
export function planSweep({ preset = null, name = preset, seeds = null, generations = null, axes = null, settings = null, engine = CONFIG, experiment = EXPERIMENT } = {}) {
  const p = preset === null ? null : Object.hasOwn(experiment.sweep.presets, preset) ? experiment.sweep.presets[preset] : null;
  if (preset !== null && !p) throw new Error(`no preset called ${preset}: the presets are ${Object.keys(experiment.sweep.presets).join(", ")}`);
  const chosen = axes ?? (p ? presetAxes(preset, experiment) : null);
  if (!chosen) throw new Error("a sweep needs a preset or its own axes");
  const nSeeds = seeds ?? p?.seeds;
  const nGenerations = generations ?? p?.generations;
  if (!Number.isInteger(nSeeds) || nSeeds < 1) throw new Error("a sweep needs at least one seed");
  if (!Number.isInteger(nGenerations) || nGenerations < 1) throw new Error("a sweep needs at least one generation");
  if (!name) throw new Error("a sweep needs a name");

  const applied = applySettings(settings, engine, experiment);
  const sim = simulationPart(applied.experiment);
  const rules = plain(applied.engine);
  const own = applied.isDefault ? {} : { settings: applied.settings }; // the defaults are not written, so that they hash as they always have
  const labels = labelsForShares(sim.population, applied.settings.startingShares.map((s) => s.share));
  const config = { schema: SCHEMA, preset, axes: chosen, seeds: nSeeds, generations: nGenerations, engine: rules, experiment: sim, ...own };
  const runs = [];
  for (let seed = 1; seed <= nSeeds; seed++) {
    for (const meanPartnershipSeconds of chosen.meanPartnershipSeconds) {
      for (const killerGain of chosen.killerGain) {
        runs.push({
          killerGain,
          meanPartnership: meanPartnershipSeconds,
          seed,
          generations: nGenerations,
          labels: [...labels],
          config: { killerGain, meanPartnershipSeconds, generations: nGenerations, engine: engineConfigFor({ killerGain, meanPartnershipSeconds }, rules), experiment: sim, ...own },
        });
      }
    }
  }
  return { name, preset, config, hash: hashOf(config), runs };
}

/**
 * Run (or resume) a sweep in `procs` worker processes. Resolves with
 * { sweepId, finished, failed: [{ runId, message }], aborted } when there is nothing left to do, a run has failed
 * and the rest are done, or `signal` is aborted (the generation each worker was in the middle of is lost, and nothing else).
 */
export async function runSweep({ store, plan, procs = defaultProcs(), signal = null, log = () => {}, onGenerationStored = null, git = gitInfo() }) {
  let sweep = store.findSweep(plan.name);
  if (sweep) {
    if (sweep.config_hash !== plan.hash) {
      throw new Error(
        `a sweep called "${plan.name}" already exists with a different config (${sweep.config_hash}, this one is ${plan.hash}). ` +
          "Continue it with the config it was made with, or give this one another name.",
      );
    }
    if (sweep.git_commit !== git.commit) log(`note: this sweep was started at commit ${sweep.git_commit.slice(0, 10)} and the code is now at ${git.commit.slice(0, 10)}${git.dirty ? " (with uncommitted changes)" : ""}`);
    else if (git.dirty) log("note: the working tree has uncommitted changes");
  } else {
    store.createSweep({ name: plan.name, preset: plan.preset, config: plan.config, git });
    sweep = store.findSweep(plan.name);
    if (git.dirty) log("note: the working tree has uncommitted changes; the commit recorded with this sweep does not describe the code exactly");
  }
  const added = store.ensureRuns(sweep.id, plan.runs, git.commit);
  const pending = store.pendingRuns(sweep.id);
  log(`${sweep.name}: ${plan.runs.length} runs (${added} new), ${pending.length} with generations left to play, on ${Math.min(procs, Math.max(1, pending.length))} processes`);

  const failed = [];
  let finished = 0;
  let aborted = false;
  const children = new Set();
  const workerFile = new URL("./worker.js", import.meta.url).pathname;

  const play = (run) =>
    new Promise((resolve) => {
      store.startRun(run.id, git.commit);
      const child = fork(workerFile, [], { serialization: "advanced", stdio: ["ignore", "inherit", "inherit", "ipc"] });
      children.add(child);
      let settled = false;
      const end = (problem) => {
        if (settled) return;
        settled = true;
        children.delete(child);
        if (problem) failed.push({ runId: run.id, seed: run.seed, killerGain: run.killerGain, meanPartnership: run.meanPartnership, message: problem });
        else finished++;
        resolve();
      };
      child.on("message", (m) => {
        try {
          if (m.type === "generation") {
            store.recordGeneration(m.runId, m.generation, m, m.next);
            onGenerationStored?.(m);
          } else if (m.type === "done") {
            end(null);
          } else if (m.type === "error") {
            end(m.message);
          }
        } catch (e) {
          child.kill("SIGTERM");
          end(`could not store generation ${m.generation} of run ${m.runId}: ${e.message}`);
        }
      });
      // Messages the worker sent before it exited may still be on their way: the channel closes after the last of them.
      child.on("exit", (code, why) => {
        const problem = () => (aborted ? "aborted" : `the worker exited (${why ?? code}) before the run was done`);
        if (child.connected) child.once("disconnect", () => end(problem()));
        else end(problem());
      });
      child.on("error", (e) => end(e.message));
      child.send({ runId: run.id, seed: run.seed, generations: run.generations, completed: run.completed, labels: run.labels, config: run.config });
    });

  const onAbort = () => {
    aborted = true;
    for (const child of children) child.kill("SIGTERM");
  };
  if (signal?.aborted) aborted = true;
  signal?.addEventListener("abort", onAbort, { once: true });

  let next = 0;
  const lane = async () => {
    while (!aborted && next < pending.length) {
      const run = pending[next++];
      await play(run);
      if (!aborted) log(`run ${finished + failed.length}/${pending.length} done: killerGain ${run.killerGain}, meanPartnership ${lengthText(run.meanPartnership)}, seed ${run.seed}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(procs, pending.length) }, lane));
  signal?.removeEventListener("abort", onAbort);

  return { sweepId: sweep.id, finished, failed: failed.filter((f) => f.message !== "aborted"), aborted };
}
