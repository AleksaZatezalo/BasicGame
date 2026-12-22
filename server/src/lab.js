// The experiment's results, read-only: the sweeps in the lab's results file, one sweep as a grid of cells, and one
// cell in detail. The numbers come from @arena/experiments' aggregate module, the one the command line reports with,
// so a number means the same in both. They are read from the lab's own SQLite file and never from the arena's.
//
// The arena's game loop runs on this thread and a query on a full sweep takes a good fraction of a second, so the
// queries run in a worker thread (lab-worker.js). Identical requests made at the same moment share one query, and its
// answer is kept for a couple of seconds, so a few open tabs cost no more than one. When the server itself changes what is in
// the file (it starts a sweep, or its runner ends) it says so with changed(), and nothing kept is served after that.

import { Worker } from "node:worker_threads";
import { Router } from "express";
import { EXPERIMENT } from "@arena/shared";
import { HttpError } from "./http-error.js";

const TIMEOUT_MS = 30_000; // a query that takes longer is given up on
const MAX_PENDING = 16; // and when this many are waiting, more are turned away
const KEEP_MS = 2_000;
const KEEP_MAX = 64;

// JSON has no Infinity. A partnership length of "never" is the one place it turns up, and it is sent as that word.
const asJson = (key, value) => (value === Infinity ? "never" : value === -Infinity ? null : value);

const wholeNumber = (text) => /^\d+$/.test(text);

function parseGain(text) {
  const n = text === undefined || text === "" ? NaN : Number(text);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, "killerGain must be a number, 0 or more.");
  return n;
}

function parseLength(text) {
  if (text === "never") return Infinity;
  const n = text === undefined || text === "" ? NaN : Number(text);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, 'meanPartnership must be a number of seconds above 0, or "never".');
  return n;
}

/**
 * The routes (`router`, to be mounted at /api/lab) and `stop()`. `dbPath` is the results file, which need not exist yet.
 * `limits` are middlewares for the light routes and for the ones that run a real query.
 */
export function createLab({ dbPath, log = () => {}, limits = {}, now = Date.now, workerFile = new URL("./lab-worker.js", import.meta.url) }) {
  let worker = null;
  let epoch = 0; // how many times changed() has been said, so that an answer to a question asked before it is not kept
  let nextId = 1;
  let queries = 0; // how many have gone to the worker, which tests count
  const waiting = new Map(); // request id -> { resolve, reject, timer }
  const inflight = new Map(); // key -> promise
  const kept = new Map(); // key -> { at, value }

  function fail(error) {
    for (const [id, w] of waiting) {
      clearTimeout(w.timer);
      w.reject(error);
      waiting.delete(id);
    }
  }

  function thread() {
    if (worker) return worker;
    const w = new Worker(workerFile, { workerData: { dbPath } });
    w.unref();
    w.on("message", (m) => {
      if (m.log) return log(m.log.level, m.log.message);
      const request = waiting.get(m.id);
      if (!request) return;
      clearTimeout(request.timer);
      waiting.delete(m.id);
      if (m.ok) request.resolve(m.result);
      else request.reject(new HttpError(m.status, m.message));
    });
    w.on("error", (e) => {
      log("error", `lab worker: ${e?.stack ?? e}`);
      if (worker === w) worker = null;
      fail(new HttpError(500, "The results could not be read."));
    });
    w.on("exit", () => {
      if (worker === w) worker = null;
      fail(new HttpError(500, "The results could not be read."));
    });
    worker = w;
    return w;
  }

  function ask(op, args) {
    const key = `${op}|${JSON.stringify(args ?? {}, asJson)}`;
    const hit = kept.get(key);
    if (hit && now() - hit.at < KEEP_MS) return Promise.resolve(hit.value);
    if (inflight.has(key)) return inflight.get(key);
    if (waiting.size >= MAX_PENDING) return Promise.reject(new HttpError(503, "The results are busy. Try again in a moment."));
    const asked = epoch;
    const promise = new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new HttpError(504, "Reading the results took too long."));
      }, TIMEOUT_MS);
      waiting.set(id, { resolve, reject, timer });
      queries++;
      thread().postMessage({ id, op, args });
    }).then(
      (value) => {
        if (inflight.get(key) === promise) inflight.delete(key);
        if (asked === epoch) {
          kept.set(key, { at: now(), value });
          if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value);
        }
        return value;
      },
      (error) => {
        if (inflight.get(key) === promise) inflight.delete(key);
        throw error;
      },
    );
    inflight.set(key, promise);
    return promise;
  }

  const send = (res, data) => res.type("json").send(JSON.stringify(data, asJson));
  const route = (heavy, handler) => [heavy ? (limits.heavy ?? ((q, r, next) => next())) : (limits.light ?? ((q, r, next) => next())), async (req, res) => send(res, await handler(req))];
  const refOf = (req) => (wholeNumber(req.params.ref) ? Number(req.params.ref) : req.params.ref);

  const router = Router();

  // Every sweep in the file, newest first, with how far each has got; and how the page should follow a running one.
  router.get(
    "/sweeps",
    ...route(false, async () => {
      const answer = dbPath ? await ask("sweeps") : { available: false };
      return { ...answer, live: EXPERIMENT.live };
    }),
  );
  router.get("/sweeps/:ref", ...route(true, (req) => ask("summary", { ref: refOf(req) })));
  router.get("/sweeps/:ref/progress", ...route(false, (req) => ask("progress", { ref: refOf(req) })));
  router.get(
    "/sweeps/:ref/cell",
    ...route(true, (req) => ask("cell", { ref: refOf(req), killerGain: parseGain(req.query.killerGain), meanPartnership: parseLength(req.query.meanPartnership) })),
  );

  return {
    router,
    stats: () => ({ queries }),
    /** The file has been written to by something the server knows about: no answer kept, or on its way, is to be taken for how it is now. */
    changed() {
      epoch++;
      kept.clear();
      inflight.clear();
    },
    stop() {
      fail(new HttpError(503, "The server is shutting down."));
      worker?.terminate();
      worker = null;
    },
  };
}
