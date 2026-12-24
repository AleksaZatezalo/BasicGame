// The runner: does what a request to run a sweep asks, in a process of its own. The website's server starts one for each sweep
// (server/src/lab-runner.js); the command line has its own way in and does not use this. For as long as the sweep lasts the
// runner is the only process that writes to the results file. It takes the lock, and checks the request again before it acts.
//
//   server -> runner   { type: "run", request, dbPath }   once, to begin (see request.js for what a request says)
//                      { type: "stop" }                    wind up: each run keeps what it has stored, and the sweep can be resumed
//   runner -> server   { type: "started", sweep: { name, resumed, runs, generations, totalGenerations, procs } }
//                      { type: "rejected", status, message }                       nothing was started, and the runner exits
//                      { type: "log", line }
//                      { type: "done", outcome: "finished" | "stopped" | "failed", finished, failed: [...], message? }
//
// If the channel to the server closes, the runner stops as if it had been asked to: nothing it started is left running alone.

import os from "node:os";
import { fileURLToPath } from "node:url";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { acquireLock, LockHeld } from "./lock.js";
import { parseRequest, RequestError } from "./request.js";
import { gitInfo, openStore } from "./store.js";
import { planSweep, runSweep } from "./sweep.js";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

/** A request that was understood and cannot be carried out: `status` is an HTTP status for the server to answer with. */
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.name = "Refused";
    this.status = status;
  }
}

// The plan to carry out, and whether it takes up a sweep that exists. A new sweep may not have the name of one that exists
// (it would be taken for it), and a sweep is only taken up again if it was made with the config that the code has now.
function resolve(store, parsed, { engine, experiment }) {
  const existing = store.findSweep(parsed.name);
  if (parsed.resume === null) {
    if (existing) throw new Refused(409, `A sweep called "${parsed.name}" already exists. Give this one another name, or take that one up again.`);
    const { preset, name, seeds, generations, axes } = parsed;
    return { plan: planSweep({ preset, name, seeds, generations, axes, engine, experiment }), resumed: false };
  }
  if (!existing) throw new Refused(404, `There is no sweep called "${parsed.name}" to take up again.`);
  const c = existing.config;
  const plan = planSweep({ preset: c.preset, name: existing.name, seeds: c.seeds, generations: c.generations, axes: c.axes, settings: c.settings ?? null, engine, experiment });
  if (plan.hash !== existing.config_hash) {
    throw new Refused(409, `"${existing.name}" was made with other settings than the ones in use now (config ${existing.config_hash}; now ${plan.hash}), so it cannot be taken up again. Run a new sweep under another name.`);
  }
  const { runs, open } = store.prepare("SELECT COUNT(*) AS runs, COALESCE(SUM(completed < generations), 0) AS open FROM runs WHERE sweep_id = ?").get(existing.id);
  if (Number(runs) === plan.runs.length && Number(open) === 0) throw new Refused(409, `"${existing.name}" is complete: there is nothing left to run.`);
  return { plan, resumed: true };
}

/**
 * Carry out a request: check it, take the lock, make or take up the sweep, and run it until it is done, stopped (`signal`)
 * or out of runs that can be played. `onStarted` is told once the sweep is settled and just before it begins. Resolves with
 * { name, finished, failed, aborted } and throws Refused for a request that cannot be carried out.
 */
export async function runRequest({ request, dbPath, signal = null, log = () => {}, onStarted = () => {}, via = "website", cores = os.availableParallelism(), git = gitInfo(REPOSITORY), experiment = EXPERIMENT, engine = CONFIG }) {
  let parsed;
  try {
    parsed = parseRequest(request, { experiment, cores });
  } catch (e) {
    throw e instanceof RequestError ? new Refused(422, e.message) : e;
  }
  let lock;
  try {
    lock = acquireLock(dbPath, { via, sweep: parsed.name });
  } catch (e) {
    throw e instanceof LockHeld ? new Refused(409, e.message) : e;
  }
  let store = null;
  try {
    store = openStore(dbPath);
    const { plan, resumed } = resolve(store, parsed, { engine, experiment });
    onStarted({ name: plan.name, resumed, runs: plan.runs.length, generations: plan.config.generations, totalGenerations: plan.runs.length * plan.config.generations, procs: parsed.procs });
    const result = await runSweep({ store, plan, procs: parsed.procs, signal, log, git });
    return { name: plan.name, finished: result.finished, failed: result.failed, aborted: result.aborted };
  } finally {
    store?.close();
    lock.release();
  }
}

if (process.send) {
  const abort = new AbortController();
  // Winding up is one request, however it is made (a stop, a signal, a server that has gone). Asked again while it is
  // under way, by a signal, the runner goes at once: that is how the server ends one that is taking too long.
  let winding = false;
  const wind = () => {
    winding = true;
    abort.abort();
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (winding ? process.exit(130) : wind()));
  // A server that has gone leaves nobody to report to: wind up, and if that takes too long, go.
  process.on("disconnect", () => {
    wind();
    setTimeout(() => process.exit(1), EXPERIMENT.control.stopSeconds * 1000).unref();
  });

  // Nothing is sent to a server that has gone: that would be an error with nobody to read it.
  const tell = (message) => process.connected && process.send(message);
  const send = (message) => new Promise((resolve) => (process.connected ? process.send(message, () => resolve()) : resolve()));
  let begun = false;
  let started = false;
  process.on("message", async (message) => {
    if (message?.type === "stop") return wind();
    if (message?.type !== "run" || begun) return;
    begun = true;
    try {
      os.setPriority(0, EXPERIMENT.control.niceness); // the workers it starts inherit this
    } catch {
      // no priority to lower; carry on at the one it has
    }
    let code = 0;
    try {
      const result = await runRequest({
        request: message.request,
        dbPath: message.dbPath,
        signal: abort.signal,
        log: (line) => tell({ type: "log", line }),
        onStarted: (sweep) => {
          started = true;
          tell({ type: "started", sweep });
        },
      });
      const outcome = result.aborted ? "stopped" : result.failed.length > 0 ? "failed" : "finished";
      code = result.failed.length > 0 ? 1 : 0;
      await send({ type: "done", outcome, name: result.name, finished: result.finished, failed: result.failed });
    } catch (e) {
      code = e instanceof Refused ? 2 : 1;
      const why = String(e?.message ?? e);
      if (!(e instanceof Refused)) console.error(e?.stack ?? e);
      // Before the sweep has begun, whatever went wrong is a refusal to begin; after, it is how the sweep ended.
      await send(e instanceof Refused ? { type: "rejected", status: e.status, message: why } : started ? { type: "done", outcome: "failed", finished: 0, failed: [], message: why } : { type: "rejected", status: 500, message: `The sweep could not be started: ${why}` });
    }
    process.exit(code);
  });
}
