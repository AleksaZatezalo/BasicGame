// A pool of sandbox processes (child.js) that run strategies and validate uploads.
//
// Each process is Node with the permission model on (no file writes, no child processes), an
// empty environment, and Pyodide inside. The watchdog thread inside a process interrupts a call
// that runs long; this pool is the backstop for anything that can't be interrupted: it kills a
// process that stops answering, finds the call responsible by re-running its chunk one call at a
// time, and starts a fresh process.
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "@arena/shared";

const here = path.dirname(fileURLToPath(import.meta.url));
const PYODIDE_DIR = path.dirname(fileURLToPath(import.meta.resolve("pyodide")));
const CHILD = path.join(here, "child.js");
const SAMPLE_SCENARIOS = 6; // keep in step with harness.scenarios(); only sizes a timeout

// The watchdog inside each process stops every call that can be interrupted. The pool's own deadline is
// only for the ones that can't (a long C-level loop), so it can afford to be patient: a process on a
// busy machine can stall for tens of milliseconds without being stuck, and killing it then would blame
// an innocent strategy. A call that really is stuck costs one process for this long, and a restart
// takes seconds anyway.
const BACKSTOP_SLACK_MS = 400;

export const strategyKey = (source) => createHash("sha1").update(source).digest("hex").slice(0, 16);

export function harnessLimits(config = CONFIG) {
  const s = config.strategy;
  return {
    max_call_ms: s.maxCallMs,
    max_mem_bytes: s.maxMemBytes,
    max_source_bytes: s.maxSourceBytes,
    max_print_lines: s.maxPrintLinesPerCall,
    max_print_chars: s.maxPrintChars,
    max_name: s.maxNameLength,
    max_spare: config.vision.maxBlobs,
  };
}

export const defaultPoolSize = () => Math.max(1, Math.min(4, os.availableParallelism() - 1));

const skipped = () => ({ ok: false, kind: "skipped", error: "the sandbox was busy" });

class Proc {
  constructor(pool, index) {
    this.pool = pool;
    this.index = index;
    this.state = "dead"; // starting, idle, busy, dying, dead
    this.child = null;
    this.task = null;
    this.timer = null;
    this.loaded = new Set();
    this.rss = 0;
    this.fails = 0;
    this.stderr = "";
  }

  start() {
    const { pool } = this;
    if (pool.closed) return;
    this.state = "starting";
    this.loaded.clear();
    this.stderr = "";
    const child = fork(CHILD, [PYODIDE_DIR, JSON.stringify(pool.limits)], {
      execArgv: [
        "--permission",
        "--allow-worker", // the watchdog thread
        `--allow-fs-read=${here}`,
        `--allow-fs-read=${PYODIDE_DIR}`,
        "--disallow-code-generation-from-strings",
        "--disable-warning=PERM0006",
        "--max-old-space-size=192",
      ],
      env: {},
      cwd: here,
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    this.child = child;
    child.stderr.on("data", (d) => {
      this.stderr = (this.stderr + d).slice(-4000);
    });
    child.on("message", (msg) => this.onMessage(msg));
    child.on("error", (e) => pool.log("warn", `sandbox ${this.index}: ${e.message}`));
    child.on("exit", (code, signal) => this.onExit(child, code, signal));
    this.timer = setTimeout(() => {
      pool.log("warn", `sandbox ${this.index} did not start in time`);
      this.kill();
    }, 120_000);
  }

  kill() {
    if (this.child && this.state !== "dead") this.child.kill("SIGKILL");
  }

  onMessage(msg) {
    const { pool } = this;
    if (msg.type === "ready") {
      clearTimeout(this.timer);
      this.state = "idle";
      this.fails = 0;
      this.rss = msg.rss ?? 0;
      pool.emit("ready", this.index);
      pool._pump();
      return;
    }
    const task = this.task;
    if (!task || msg.id !== task.id) return;
    clearTimeout(this.timer);
    this.task = null;
    this.rss = msg.rss ?? this.rss;
    if (msg.broken) {
      this.state = "dying"; // the process is exiting by itself
      pool._complete(this, task, msg);
      return;
    }
    if (this.rss > pool.maxRss) {
      // Condemned: leave the idle state now, so nothing is handed to a process that is about to die.
      this.state = "dying";
      pool.counters.recycled++;
      pool.log("info", `sandbox ${this.index} used ${Math.round(this.rss / 1e6)} MB; replacing it`);
      this.fails = -1; // restart straight away
      pool._complete(this, task, msg);
      this.kill();
      return;
    }
    this.state = "idle";
    pool._complete(this, task, msg);
    pool._pump();
  }

  onExit(child, code, signal) {
    if (child !== this.child) return;
    const { pool } = this;
    clearTimeout(this.timer);
    const task = this.task;
    const wasStarting = this.state === "starting";
    this.task = null;
    this.state = "dead";
    if (this.stderr.trim()) pool.log("warn", `sandbox ${this.index} stderr: ${this.stderr.trim().slice(-600)}`);
    if (task) {
      pool.counters.crashes++;
      pool._failTask(task, "crash", "the sandbox process stopped while running this call");
    }
    if (pool.closed) return;
    this.fails = wasStarting || this.fails >= 0 ? this.fails + 1 : 0;
    const delay = this.fails <= 0 ? 0 : Math.min(10_000, 500 * 2 ** (this.fails - 1));
    pool.counters.restarts++;
    if (this.fails >= 5) pool.log("error", `sandbox ${this.index} keeps failing (exit ${code ?? signal})`);
    setTimeout(() => this.start(), delay).unref();
  }

  run(task) {
    const { pool } = this;
    this.state = "busy";
    this.task = task;
    task.id = ++pool.seq;
    const limitMs = pool.callMs + 4;
    let message;
    let budget;
    if (task.type === "batch") {
      const sent = [];
      const calls = task.indices.map((i) => {
        const c = task.calls[i];
        const out = { key: c.key, view: c.view, mem: c.mem, seed: c.seed };
        if (task.forceSource || !this.loaded.has(c.key)) {
          out.source = c.source;
          sent.push(c.key);
        }
        return out;
      });
      task.sentSources = sent;
      message = { id: task.id, op: "batch", calls, limitMs };
      budget = calls.length * (limitMs + 8) + BACKSTOP_SLACK_MS;
    } else if (task.type === "check") {
      message = { id: task.id, op: "check", source: task.source };
      budget = SAMPLE_SCENARIOS * (limitMs + 8) + BACKSTOP_SLACK_MS;
    } else {
      message = { id: task.id, op: "load", source: task.source };
      budget = 600;
    }
    this.timer = setTimeout(() => pool._expired(this, task), budget);
    try {
      this.child.send(message);
    } catch (e) {
      pool.log("warn", `sandbox ${this.index}: could not send (${e.message})`);
      this.kill();
    }
  }
}

export class SandboxPool extends EventEmitter {
  constructor({ size = defaultPoolSize(), config = CONFIG, maxRssMB = 700, log = () => {} } = {}) {
    super();
    this.size = size;
    this.limits = harnessLimits(config);
    this.callMs = config.strategy.maxCallMs;
    this.maxRss = maxRssMB * 1024 * 1024;
    this.log = log;
    this.procs = [];
    this.queue = [];
    this.seq = 0;
    this.closed = false;
    this.counters = { hangs: 0, crashes: 0, restarts: 0, recycled: 0, skipped: 0 };
  }

  start() {
    for (let i = 0; i < this.size; i++) {
      const proc = new Proc(this, i);
      this.procs.push(proc);
      proc.start();
    }
    return this.whenReady();
  }

  get ready() {
    return this.procs.some((p) => p.state === "idle" || p.state === "busy");
  }

  get idle() {
    return this.procs.filter((p) => p.state === "idle").length;
  }

  get pending() {
    return this.queue.length + this.procs.filter((p) => p.state === "busy").length;
  }

  whenReady(timeoutMs = 120_000) {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.off("ready", onReady);
      };
      const onReady = () => {
        done();
        resolve();
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error("the sandbox did not start in time"));
      }, timeoutMs);
      this.on("ready", onReady);
    });
  }

  stats() {
    return {
      size: this.size,
      ready: this.procs.filter((p) => p.state === "idle" || p.state === "busy").length,
      queued: this.queue.length,
      rssMB: this.procs.map((p) => Math.round(p.rss / 1e6)),
      ...this.counters,
    };
  }

  /**
   * Run strategy calls. calls[i] = { key, source, view, mem (JSON text), seed }. Resolves with a
   * result per call: { ok: true, ms, action, prints, mem (JSON text) } or
   * { ok: false, kind, error, prints?, fatal? }. Calls not finished within timeoutMs are "skipped".
   */
  run(calls, { timeoutMs = 0, chunk = 4 } = {}) {
    const results = new Array(calls.length);
    if (calls.length === 0) return Promise.resolve(results);
    return new Promise((resolve) => {
      const job = { results, pending: calls.length, cancelled: false, timer: null };
      job.settle = (index, result) => {
        if (results[index] !== undefined) return;
        results[index] = result;
        if (--job.pending === 0) {
          clearTimeout(job.timer);
          resolve(results);
        }
      };
      for (let start = 0; start < calls.length; start += chunk) {
        const indices = [];
        for (let i = start; i < Math.min(start + chunk, calls.length); i++) indices.push(i);
        this.queue.push({ type: "batch", job, calls, indices, forceSource: false, solo: false });
      }
      if (timeoutMs > 0) {
        job.timer = setTimeout(() => {
          job.cancelled = true;
          this.queue = this.queue.filter((t) => t.job !== job);
          for (let i = 0; i < results.length; i++) {
            if (results[i] === undefined) {
              results[i] = skipped();
              this.counters.skipped++;
            }
          }
          resolve(results);
        }, timeoutMs);
      }
      this._pump();
    });
  }

  /** Static checks plus a dry run on sample views: { ok, name, errors, run }. */
  check(source) {
    return this._single({ type: "check", source });
  }

  /** Static checks only: { ok, name, errors }. */
  validate(source) {
    return this._single({ type: "load", source });
  }

  _single(task) {
    return new Promise((resolve) => {
      task.resolve = resolve;
      this.queue.push(task);
      this._pump();
    });
  }

  _pump() {
    if (this.closed) return;
    for (const proc of this.procs) {
      if (proc.state !== "idle") continue;
      let task = this.queue.shift();
      while (task && task.job?.cancelled) task = this.queue.shift();
      if (!task) return;
      proc.run(task);
    }
  }

  _complete(proc, task, msg) {
    if (task.type === "batch") {
      const { results } = msg;
      if (!Array.isArray(results)) {
        const error = msg.error ?? "no results";
        for (const index of task.indices) task.job.settle(index, { ok: false, kind: "internal", error });
        return;
      }
      for (const key of task.sentSources ?? []) proc.loaded.add(key);
      if (proc.loaded.size > 400) proc.loaded.clear();
      const again = [];
      task.indices.forEach((index, k) => {
        const r = results[k];
        if (r?.unknown && !task.forceSource) again.push(index);
        else task.job.settle(index, r ?? { ok: false, kind: "internal", error: "missing result" });
      });
      if (again.length > 0) this.queue.unshift({ ...task, indices: again, forceSource: true });
    } else if (msg.result) {
      task.resolve(msg.result);
    } else {
      task.resolve(this._failedCheck(task, msg.error ?? "no result"));
    }
    this._pump();
  }

  _expired(proc, task) {
    if (proc.task !== task) return;
    this.counters.hangs++;
    this.log("warn", `sandbox ${proc.index} stopped answering; killing it`);
    proc.task = null;
    proc.kill();
    this._failTask(task, "hang", "the strategy did not finish in time and its process had to be restarted");
  }

  // The process died or hung while running `task`. Find the culprit by running its calls alone.
  _failTask(task, kind, error) {
    if (task.type === "batch") {
      if (task.job.cancelled) return;
      if (task.indices.length > 1) {
        for (const index of task.indices.slice().reverse()) {
          this.queue.unshift({ ...task, indices: [index], forceSource: true, solo: true });
        }
        this._pump();
      } else {
        task.job.settle(task.indices[0], { ok: false, kind, fatal: true, error });
      }
    } else {
      task.resolve(this._failedCheck(task, error));
    }
  }

  _failedCheck(task, error) {
    if (task.type === "check") {
      return { ok: false, name: null, errors: [], run: { ok: false, ms: 0, action: null, prints: [], error } };
    }
    return { ok: false, name: null, errors: [{ line: 1, col: 1, message: error }] };
  }

  close() {
    this.closed = true;
    for (const task of this.queue.splice(0)) {
      if (task.type === "batch") for (const i of task.indices) task.job.settle(i, skipped());
      else task.resolve(this._failedCheck(task, "the sandbox is shutting down"));
    }
    for (const proc of this.procs) {
      clearTimeout(proc.timer);
      proc.kill();
    }
  }
}
