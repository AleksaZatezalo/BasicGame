import { execFileSync, fork } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "@arena/shared";
import { canonical, planHash } from "./store.js";

const WORKER = fileURLToPath(new URL("./worker.js", import.meta.url));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// ---- the plan ----------------------------------------------------------------------------------------

const ascending = (xs) => [...xs].sort((a, b) => a - b);

/** The cells of the map: "all" of the grid, or its four "corners" (the smallest and the largest of each axis). */
export function gridCells(config, mode) {
  const { killerGain, meanPartnershipSeconds } = config.lab.grid;
  let gains;
  let means;
  if (mode === "all") {
    gains = ascending(killerGain);
    means = ascending(meanPartnershipSeconds);
  } else if (mode === "corners") {
    gains = [Math.min(...killerGain), Math.max(...killerGain)];
    means = [Math.min(...meanPartnershipSeconds), Math.max(...meanPartnershipSeconds)];
  } else {
    throw new RangeError(`cells must be "all" or "corners", not ${JSON.stringify(mode)}`);
  }
  return { cells: gains.flatMap((g) => means.map((m) => [g, m])), axes: { killGains: gains, meanPartnerships: means } };
}

/**
 * What a sweep is: a preset of the config (or that preset with some of its numbers replaced), as a list of cells, the seeds
 * 1..n, and how many generations each run plays. The configuration that goes with the plan is the whole of `config` except
 * the two numbers that the cells vary, and the parts of `lab` that say how to run and show a sweep, not what it is
 * (`presets`, which the plan already spells out, `runner` and `dashboard`).
 */
export function planSweep(config, { preset, name = preset, seeds, generations, cells } = {}) {
  const base = config.lab.presets[preset];
  if (!base) throw new RangeError(`unknown preset "${preset}" (the config has ${Object.keys(config.lab.presets).join(", ")})`);
  const spec = { cells: cells ?? base.cells, seeds: seeds ?? base.seeds, generations: generations ?? base.generations };
  for (const key of ["seeds", "generations"]) {
    if (!Number.isInteger(spec[key]) || spec[key] < 1) throw new RangeError(`${key} must be a whole number of at least 1, not ${spec[key]}`);
  }
  const grid = gridCells(config, spec.cells);
  // eslint-disable-next-line no-unused-vars
  const { killerGain, meanPartnershipSeconds, lab, ...rest } = config;
  // eslint-disable-next-line no-unused-vars
  const { presets, runner, dashboard, ...experiment } = lab;
  return {
    name,
    preset,
    config: JSON.parse(canonical({ ...rest, lab: experiment })), // a plain copy, so that what is stored is what was used
    cells: grid.cells,
    axes: grid.axes,
    seeds: Array.from({ length: spec.seeds }, (_, i) => i + 1),
    generations: spec.generations,
    population: config.lab.population,
    strategies: [...config.lab.strategies],
    overrides: { seeds: seeds !== undefined, generations: generations !== undefined, cells: cells !== undefined },
  };
}

/** The configuration of one run: the plan's, with the cell's two numbers. */
export const runConfigOf = (plan) => (cell) => ({ ...plan.config, killerGain: plan.cells[cell][0], meanPartnershipSeconds: plan.cells[cell][1] });

/** The commit that is checked out, and whether the files differ from it. */
export function gitInfo(cwd = ROOT) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    return { commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=no") !== "" };
  } catch {
    return { commit: "unknown", dirty: true };
  }
}

/**
 * The sweep of this plan in the store: made if it is not there, found if it is. A sweep that is there must have been
 * made from the same plan, and (unless `allowCommitChange`) by the same commit: its results would not be the results of
 * the code that is about to continue it otherwise.
 */
export function openSweep(store, plan, git, { allowCommitChange = false } = {}) {
  const found = store.sweepByName(plan.name);
  if (!found) return { id: store.createSweep(plan, git, runConfigOf(plan)), created: true, warnings: git.dirty ? ["the working tree has uncommitted changes, which the recorded commit does not include"] : [] };
  if (found.config_hash !== planHash(plan)) {
    throw new Error(
      `the sweep "${plan.name}" in ${store.file} was made from a different plan or configuration (hash ${found.config_hash.slice(0, 12)}, now ${planHash(plan).slice(0, 12)}). Use another --name, or another database.`,
    );
  }
  const warnings = [];
  if (found.git_commit !== git.commit) {
    if (!allowCommitChange) {
      throw new Error(`the sweep "${plan.name}" was run by commit ${found.git_commit.slice(0, 10)} and this is ${git.commit.slice(0, 10)}. Results from two versions of the code should not be mixed; pass --allow-commit-change to do it anyway.`);
    }
    warnings.push(`continuing a sweep that was started by commit ${found.git_commit.slice(0, 10)} with ${git.commit.slice(0, 10)}`);
  }
  if (found.git_dirty || git.dirty) warnings.push("the working tree has uncommitted changes, so the commit does not say exactly what ran");
  return { id: found.id, created: false, warnings };
}

// ---- running it --------------------------------------------------------------------------------------

/** One worker process per hardware thread, but never more than there are runs. */
export const defaultWorkers = () => Math.max(1, os.availableParallelism());

/**
 * Play every run of a sweep that is not complete, in worker processes, and store each generation as it arrives. The
 * parent is the only process that writes to the database. Runs go out in seed order (every cell of the first seed
 * before any of the second), so that a sweep that is stopped has the same seeds in every cell. A run that was stopped
 * continues at the generation after the last one stored.
 *
 * Returns {finished, stop}: `finished` is a promise of {complete, errors, stopped, generations}, and stop() asks the
 * workers to end after the generation they are playing.
 */
export function startSweep(
  store,
  sweepId,
  { workers = defaultWorkers(), log = () => {}, onProgress = null, stopAfter = Infinity, runner = CONFIG.lab.runner, heartbeatMs = runner.heartbeatSeconds * 1000, staleMs = runner.staleSeconds * 1000, graceMs = runner.graceSeconds * 1000, now = Date.now } = {},
) {
  if (!store.beginSession(sweepId, { workers, now: now(), staleMs })) throw new Error("another process is working on this sweep (it reported in a moment ago)");
  store.releaseRuns(sweepId);
  const queue = store.runs(sweepId).filter((r) => r.status !== "complete");
  const nWorkers = Math.max(1, Math.min(workers, queue.length));
  const children = new Set();
  let stopping = false;
  let stored = 0;
  let errors = 0;
  let respawns = 0;
  let killTimer = null;
  let resolve;
  const finished = new Promise((r) => (resolve = r));

  const stop = () => {
    if (stopping) return;
    stopping = true;
    for (const child of children) if (child.connected) child.send({ type: "stop" }, () => {});
    killTimer = setTimeout(() => {
      for (const child of children) child.kill("SIGKILL");
    }, graceMs);
    killTimer.unref();
  };

  const settle = () => {
    if (children.size > 0) return;
    clearInterval(beat);
    clearTimeout(killTimer);
    store.endSession(sweepId, now());
    const progress = store.progress(sweepId);
    resolve({ complete: progress.runsComplete, runs: progress.runs, errors, stopped: stopping, generations: stored });
  };

  const dispatch = (child) => {
    if (stopping || queue.length === 0) {
      child.disconnect();
      return;
    }
    const run = queue.shift();
    const { from, counts } = store.resumePoint(run.id);
    store.setRunStatus(run.id, "running");
    child.run = run;
    child.send({ type: "run", runId: run.id, config: store.runConfigText(run.id), seed: run.seed, generations: run.generations, from, counts });
  };

  const spawn = () => {
    const child = fork(WORKER, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    child.run = null;
    children.add(child);
    child.on("message", (msg) => {
      try {
        if (msg.type === "generation") {
          store.saveGeneration(msg.runId, msg.generation, msg.record);
          stored++;
          if (stored >= stopAfter) stop();
        } else if (msg.type === "done") {
          child.run = null;
          dispatch(child);
        } else if (msg.type === "error") {
          errors++;
          log("error", `run ${msg.runId} failed: ${msg.message}`);
          store.setRunStatus(msg.runId, "error", msg.message.slice(0, 2000));
          child.run = null;
          dispatch(child);
        }
      } catch (e) {
        errors++;
        log("error", `storing a result failed: ${e.stack ?? e}`);
        if (child.run) store.setRunStatus(child.run.id, "error", String(e.message).slice(0, 2000));
        child.run = null;
        child.kill("SIGKILL");
      }
    });
    child.on("exit", (code, signal) => {
      children.delete(child);
      if (child.run) {
        errors++;
        const why = `worker exited (${signal ?? `code ${code}`}) during run ${child.run.id}`;
        log("error", why);
        store.setRunStatus(child.run.id, "error", why);
        child.run = null;
        // a worker that dies is replaced, but not forever
        if (!stopping && queue.length > 0 && respawns++ < nWorkers * 3) spawn();
      }
      settle();
    });
    dispatch(child);
  };

  const beat = setInterval(() => {
    store.heartbeat(sweepId, now());
    onProgress?.(store.progress(sweepId));
  }, heartbeatMs);

  if (queue.length === 0) {
    queueMicrotask(() => settle());
  } else {
    for (let i = 0; i < nWorkers; i++) spawn();
  }
  return { finished, stop };
}
