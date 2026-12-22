import fs from "node:fs";
import express from "express";
import { LabStore } from "@arena/experiments/store";
import { cellDetail, cellSummaries, metricsOf, sweepContext, sweepOverview } from "@arena/experiments/summary";
import { HttpError } from "./http-error.js";

const CACHE_ENTRIES = 64;

const wholeNumber = (value, min) => {
  const n = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min) throw new HttpError(404, "Not found");
  return n;
};

/**
 * The experiment's results, read only: GET routes over the database that `npm run lab` writes. The server opens the
 * file read-only (so nothing here could change it), notices when it appears or is replaced, and keeps what it computed
 * until the sweep stores something new.
 *
 *   GET /sweeps                        the sweeps and how far each has got
 *   GET /sweeps/:id                    one sweep: its measures and a summary of every cell
 *   GET /sweeps/:id/progress           just how far it has got (cheap, for polling)
 *   GET /sweeps/:id/cells/:cell        one cell in detail
 *
 * A mean time between separations that is infinite (never) is sent as null, as JSON has no infinity.
 */
export function createLabRouter({ dbPath, log = () => {}, now = Date.now }) {
  const router = express.Router();
  let store = null;
  let inode = null;
  const cache = new Map();

  const close = () => {
    try {
      store?.close();
    } catch {
      // already closed
    }
    store = null;
    inode = null;
    cache.clear();
  };

  // The database, or null while there is none. A file that was replaced is opened afresh.
  function database() {
    let stat = null;
    try {
      stat = dbPath === ":memory:" ? null : fs.statSync(dbPath);
    } catch {
      stat = null;
    }
    if (!stat) {
      if (store) close();
      return null;
    }
    if (store && stat.ino !== inode) close();
    if (!store) {
      try {
        store = new LabStore(dbPath, { readOnly: true });
        inode = stat.ino;
      } catch (e) {
        log("warn", `the experiment's database ${dbPath} could not be opened: ${e.message}`);
        throw new HttpError(503, "The experiment's results cannot be read right now.");
      }
    }
    return store;
  }

  // Answers computed from the sweep's rows are kept until the sweep stores something new.
  function remembered(key, version, compute) {
    const hit = cache.get(key);
    if (hit && hit.version === version) return hit.value;
    const value = compute();
    if (cache.size >= CACHE_ENTRIES) cache.clear();
    cache.set(key, { version, value });
    return value;
  }

  const versionOf = (db, id) => {
    const p = db.progress(id);
    return `${p.generations}:${p.runsComplete}:${p.runsError}`;
  };

  function sweepOr404(db, req) {
    const sweep = db.sweepById(wholeNumber(req.params.id, 1));
    if (!sweep) throw new HttpError(404, "There is no such sweep.");
    return sweep;
  }

  const handler = (fn) => (req, res, next) => {
    try {
      res.json(fn(req));
    } catch (e) {
      if (e instanceof HttpError) return next(e);
      // a database that is being written, or is damaged, is not a bug in the request
      log("error", `lab ${req.path}: ${e?.stack ?? e}`);
      close();
      next(new HttpError(503, "The experiment's results cannot be read right now."));
    }
  };

  router.get(
    "/sweeps",
    handler(() => {
      const db = database();
      if (!db) return { exists: false, sweeps: [] };
      const at = now();
      return { exists: true, sweeps: db.listSweeps().map((s) => sweepOverview(db, s, at)) };
    }),
  );

  router.get(
    "/sweeps/:id",
    handler((req) => {
      const db = database();
      if (!db) throw new HttpError(404, "There is no such sweep.");
      const sweep = sweepOr404(db, req);
      const { metrics, cells } = remembered(`map:${sweep.id}`, versionOf(db, sweep.id), () => ({
        metrics: metricsOf(sweepContext(sweep)).map(({ id, label, unit, scale, baseline }) => ({ id, label, unit, scale, baseline })),
        cells: cellSummaries(db, sweep.id),
      }));
      return { sweep: sweepOverview(db, sweep, now()), metrics, cells };
    }),
  );

  router.get(
    "/sweeps/:id/progress",
    handler((req) => {
      const db = database();
      if (!db) throw new HttpError(404, "There is no such sweep.");
      return { sweep: sweepOverview(db, sweepOr404(db, req), now()) };
    }),
  );

  router.get(
    "/sweeps/:id/cells/:cell",
    handler((req) => {
      const db = database();
      if (!db) throw new HttpError(404, "There is no such sweep.");
      const sweep = sweepOr404(db, req);
      const cell = wholeNumber(req.params.cell, 0);
      const detail = remembered(`cell:${sweep.id}:${cell}`, versionOf(db, sweep.id), () => cellDetail(db, sweep.id, cell));
      if (!detail) throw new HttpError(404, "There is no such cell in this sweep.");
      return { detail };
    }),
  );

  router.close = close;
  return router;
}
