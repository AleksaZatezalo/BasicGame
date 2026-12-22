import express from "express";
import { Worker } from "node:worker_threads";
import { CONFIG } from "@arena/shared";
import { HttpError } from "./http-error.js";
import { LabError, LabReader, UNREADABLE } from "./lab-reader.js";

const WORKER_FILE = new URL("./lab-worker.js", import.meta.url);

// The reader in a thread of its own: what it works out can take a while, and the arena must not wait for it.
class Threaded {
  constructor(options, log, timeoutMs, file) {
    this.options = options;
    this.log = log;
    this.timeoutMs = timeoutMs;
    this.file = file;
    this.worker = null;
    this.pending = new Map();
    this.sequence = 0;
  }

  start() {
    if (this.worker) return this.worker;
    const worker = new Worker(this.file, { workerData: { dbPath: this.options.dbPath, staleMs: this.options.staleMs, maxDutyCycle: this.options.maxDutyCycle } });
    worker.unref(); // a request that is waiting keeps the server up; the thread itself need not
    worker.on("message", (message) => {
      if (message.log) return this.log(...message.log);
      const waiting = this.pending.get(message.id);
      if (!waiting) return undefined;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.ok) waiting.resolve(message.value);
      else waiting.reject(new HttpError(message.status, message.message));
      return undefined;
    });
    worker.on("error", (e) => {
      this.log("error", `the thread that reads the experiment's results failed: ${e?.stack ?? e}`);
      this.lose(worker);
    });
    worker.on("exit", () => this.lose(worker));
    this.worker = worker;
    return worker;
  }

  // A thread that has gone: whoever was waiting for it is told, and the next request starts another.
  lose(worker) {
    if (this.worker === worker) this.worker = null;
    for (const [id, waiting] of this.pending) {
      this.pending.delete(id);
      clearTimeout(waiting.timer);
      waiting.reject(new HttpError(503, UNREADABLE));
    }
  }

  call(op, args) {
    const worker = this.start();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HttpError(503, "The experiment's results are taking too long to work out."));
      }, this.timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, op, args });
    });
  }

  close() {
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      this.lose(worker);
      worker.terminate();
    }
  }
}

// The same reader in this thread (for tests, which want nothing else to be going on).
class InProcess {
  constructor(options, log) {
    this.reader = new LabReader({ ...options, log });
  }

  async call(op, args) {
    try {
      return JSON.stringify(this.reader[op](...args));
    } catch (e) {
      throw e instanceof LabError ? new HttpError(e.status, e.message) : e;
    }
  }

  close() {
    this.reader.close();
  }
}

/**
 * The experiment's results, read only: GET routes over the database that `npm run lab` writes (see LabReader).
 *
 *   GET /sweeps                        the sweeps and how far each has got
 *   GET /sweeps/:id                    one sweep: its measures and a summary of every cell
 *   GET /sweeps/:id/progress           just how far it has got (cheap, for polling)
 *   GET /sweeps/:id/cells/:cell        one cell in detail
 *
 * A time that is infinite (partnerships that never end) is sent as null, as JSON has no infinity.
 */
export function createLabRouter({
  dbPath,
  log = () => {},
  now = Date.now,
  dashboard = CONFIG.lab.dashboard,
  runner = CONFIG.lab.runner,
  inProcess = false,
  timeoutMs = dashboard.requestTimeoutSeconds * 1000,
  workerFile = WORKER_FILE,
}) {
  const router = express.Router();
  const options = { dbPath, staleMs: runner.staleSeconds * 1000, maxDutyCycle: dashboard.maxDutyCycle };
  const reader = inProcess ? new InProcess(options, log) : new Threaded(options, log, timeoutMs, workerFile);

  const handler = (fn) => async (req, res, next) => {
    try {
      res.type("json").send(await fn(req));
    } catch (e) {
      next(e instanceof HttpError ? e : new HttpError(503, UNREADABLE));
    }
  };

  router.get(
    "/sweeps",
    handler(() => reader.call("sweeps", [now()])),
  );
  router.get(
    "/sweeps/:id",
    handler((req) => reader.call("sweep", [req.params.id, now()])),
  );
  router.get(
    "/sweeps/:id/progress",
    handler((req) => reader.call("progress", [req.params.id, now()])),
  );
  router.get(
    "/sweeps/:id/cells/:cell",
    handler((req) => reader.call("cell", [req.params.id, req.params.cell, now()])),
  );

  router.close = () => reader.close();
  return router;
}
