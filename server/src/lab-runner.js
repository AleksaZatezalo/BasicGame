// Starting and stopping sweeps from the website. A sweep runs in a process of its own (experiments/src/runner.js), started
// here and spoken to over IPC, so that the arena's game loop never waits on a simulation and so that stopping a sweep, or the
// server, stops everything that belongs to it. One sweep at a time, on the results file (the lock in experiments/src/lock.js
// makes that so for the command line as well).
//
// This module never writes to the results file, or reads it: the runner writes, and the page reads it through lab.js. What it
// keeps is only what the runner reports: whether one is running, what it said, and how the last one ended. The server has no
// say in what a request means: it is checked by experiments/src/request.js, here before anything is started and again by the
// runner, and what is passed on is the checked request, as data over the channel and never as a command line.
//
// The runner is only ever started with the entry file named here (never the server's own), with the server's environment.

import { fork } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { EXPERIMENT } from "@arena/shared";
import { holderOf, LockHeld } from "@arena/experiments/lock";
import { describeOptions, parseRequest, RequestError, toRequest } from "@arena/experiments/request";
import { HttpError } from "./http-error.js";

export const RUNNER_ENTRY = fileURLToPath(import.meta.resolve("@arena/experiments/runner"));

// JSON has no Infinity; a partnership that never ends is the word never, as everywhere else on the wire.
const wireFailure = (f) => ({ seed: f.seed, killerGain: f.killerGain, meanPartnership: f.meanPartnership === Infinity ? "never" : f.meanPartnership, message: String(f.message) });

/**
 * { start(request), stop(), status(), shutdown() }. `dbPath` is the results file. `entry` is the runner's script, which tests replace.
 * start() resolves once the runner has said that it has begun, and throws an HttpError that says why not otherwise.
 * `onChange()` is called when the results file has changed under the readers: a sweep has been made in it, and the runner has gone.
 */
export function createLabRunner({ dbPath, log = () => {}, onChange = () => {}, experiment = EXPERIMENT, entry = RUNNER_ENTRY, cores = os.availableParallelism(), now = () => new Date() }) {
  const { control } = experiment;
  const options = describeOptions({ experiment, cores });
  let phase = "idle"; // idle, starting (forked, not yet heard from), running, stopping
  let child = null;
  let ended = Promise.resolve(); // settles when the current runner has gone
  let current = null; // the sweep it is running, as it said, and when
  let last = null; // how the last one ended
  let lines = [];
  let waiting = null; // the start request that is waiting to hear whether the runner has begun
  let timers = [];
  let forced = false;
  let closing = false;

  const stamp = () => now().toISOString();
  const note = (line) => {
    lines.push(line);
    if (lines.length > control.logLines) lines.splice(0, lines.length - control.logLines);
  };
  const clearTimers = () => {
    for (const t of timers) clearTimeout(t);
    timers = [];
  };

  function settle(error) {
    if (!waiting) return;
    const { resolve, reject, timer } = waiting;
    waiting = null;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve();
  }

  function status() {
    const external = phase === "idle" ? holderOf(dbPath) : null; // while one is running here the lock is its own
    return { state: external ? "external" : phase, sweep: current, external, last, log: [...lines], options, live: experiment.live };
  }

  // Wind the runner up, and if it does not: ask it to go, and then make it.
  function wind() {
    if (phase === "stopping" || !child) return;
    const proc = child;
    phase = "stopping";
    note("stopping: each run keeps what it has stored, and the sweep can be taken up again");
    try {
      proc.send({ type: "stop" });
    } catch {
      // the channel has closed, which means it is on its way out
    }
    const grace = control.stopSeconds * 1000;
    timers.push(
      setTimeout(() => {
        forced = true;
        log("warn", "lab: the runner did not stop in time; ending it");
        proc.kill("SIGTERM");
      }, grace),
      setTimeout(() => proc.kill("SIGKILL"), 2 * grace),
    );
  }

  async function start(raw) {
    if (closing) throw new HttpError(503, "The server is shutting down.");
    if (!dbPath) throw new HttpError(409, "There is no results file to keep a sweep in.");
    if (phase === "stopping") throw new HttpError(409, "The sweep that was running is still stopping. Try again in a moment.");
    if (phase !== "idle") throw new HttpError(409, "A sweep is already running. Only one runs at a time.");
    const holder = holderOf(dbPath);
    if (holder) throw new HttpError(409, new LockHeld(holder, dbPath).message);
    let request;
    try {
      request = toRequest(parseRequest(raw, { experiment, cores }));
    } catch (e) {
      if (e instanceof RequestError) throw new HttpError(422, e.message, { field: e.field });
      throw e;
    }

    const proc = fork(entry, [], { serialization: "advanced", execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"] });
    child = proc;
    phase = "starting";
    current = null;
    lines = [];
    forced = false;
    let result = null; // what the runner said when it was done
    let refusal = null; // or, instead of beginning, why it would not; the request is answered once the runner has gone, so that the next can begin
    ended = new Promise((resolve) => {
      let over = false;
      const finish = (code, signal) => {
        if (over) return;
        over = true;
        clearTimers();
        const why = signal ?? `code ${code}`;
        settle(refusal ?? new HttpError(500, `The runner ended before it began (${why}).`));
        if (result) {
          last = { outcome: result.outcome, sweep: result.name ?? current?.name ?? null, finished: result.finished ?? null, failed: (result.failed ?? []).map(wireFailure), message: result.message ?? null, endedAt: stamp() };
        } else if (current) {
          // It began and went without a word: stopped by the server's own order, or lost.
          const stopped = phase === "stopping";
          last = { outcome: stopped ? "stopped" : "failed", sweep: current.name, finished: null, failed: [], message: forced ? "The runner had to be ended by force." : stopped ? null : `The runner ended without finishing (${why}).`, endedAt: stamp() };
          if (!stopped) log("error", `lab: the runner ended without finishing (${why})`);
        }
        if (child === proc) {
          child = null;
          current = null;
          phase = "idle";
        }
        onChange();
        resolve();
      };
      proc.once("exit", finish);
      proc.once("error", (e) => {
        log("error", `lab: the runner process: ${e?.message ?? e}`);
        if (proc.pid === undefined) finish(null, "it could not be started"); // spawning failed: there will be no exit to wait for
      });
    });
    proc.on("message", (m) => {
      if (proc !== child) return;
      if (m?.type === "started") {
        current = { ...m.sweep, startedAt: stamp() };
        if (phase === "starting") phase = "running";
        log("info", `lab: sweep "${m.sweep?.name}" started from the website`);
        onChange();
        settle(null);
      } else if (m?.type === "rejected") {
        refusal = new HttpError(Number.isInteger(m.status) ? m.status : 500, String(m.message ?? "The sweep could not be started."));
      } else if (m?.type === "log") {
        note(String(m.line));
        log("info", `lab: ${m.line}`);
      } else if (m?.type === "done") {
        result = m;
      }
    });

    const began = new Promise((resolve, reject) => {
      waiting = {
        resolve,
        reject,
        timer: setTimeout(() => {
          settle(new HttpError(504, "The runner did not start in time."));
          wind();
        }, control.startSeconds * 1000),
      };
    });
    try {
      proc.send({ type: "run", request, dbPath });
    } catch (e) {
      settle(new HttpError(500, `The runner could not be given the request: ${e?.message ?? e}`));
      proc.kill("SIGKILL");
    }
    await began;
    return status();
  }

  function stop() {
    if (phase === "idle") {
      const holder = holderOf(dbPath);
      if (holder) throw new HttpError(409, `That sweep was started from the ${holder.via ?? "command line"}, so it can only be stopped there (Ctrl-C in its terminal). It can be taken up again afterwards.`);
      return status();
    }
    wind();
    return status();
  }

  async function shutdown() {
    closing = true;
    if (!child) return;
    log("info", "lab: stopping the sweep that is running; it can be taken up again");
    wind();
    await ended;
  }

  return { start, stop, status, shutdown };
}
