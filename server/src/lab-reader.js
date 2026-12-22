import fs from "node:fs";
import { LabStore } from "@arena/experiments/store";
import { cellDetail, cellSummaries, metricsOf, sweepContext, sweepOverview } from "@arena/experiments/summary";

/** An answer that is not a result: `status` is the HTTP status that goes with it. */
export class LabError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const CACHE_ENTRIES = 64;
const UNREADABLE = "The experiment's results cannot be read right now.";

const wholeNumber = (value, min) => {
  const n = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min) throw new LabError(404, "Not found");
  return n;
};

/** What changes whenever a sweep has stored something. */
const versionOf = (progress) => `${progress.generations}:${progress.runsComplete}:${progress.runsError}`;

/**
 * Reads the results database that `npm run lab` writes and works out what the page shows. Everything here is
 * synchronous (the database is read with node:sqlite), and the numbers can take a second or more to work out for a
 * big sweep, so the server runs this in a thread of its own (lab-worker.js) and not where the arena is.
 *
 * The file is opened read only, and opened again if it is replaced; one that is missing is an empty list. What was
 * worked out is kept until the sweep stores something new. A sweep that is running stores something new all the time,
 * so for one that is running what was worked out a little while ago is used again, until enough time has passed that
 * working it out again takes no more than `maxDutyCycle` of this thread (a sweep that is quick to summarise is worked out
 * again straight away, a slow one not so often).
 */
export class LabReader {
  constructor({ dbPath, staleMs, maxDutyCycle = 1, log = () => {}, clock = () => performance.now() }) {
    this.dbPath = dbPath;
    this.overview = { staleMs }; // how long without a word from a sweep before it is not running
    this.maxDutyCycle = maxDutyCycle > 0 ? maxDutyCycle : 1;
    this.log = log;
    this.clock = clock;
    this.store = null;
    this.inode = null;
    this.cache = new Map();
  }

  close() {
    try {
      this.store?.close();
    } catch {
      // already closed
    }
    this.store = null;
    this.inode = null;
    this.cache.clear();
  }

  // The database, or null while there is none.
  database() {
    let stat = null;
    try {
      stat = this.dbPath === ":memory:" ? null : fs.statSync(this.dbPath);
    } catch {
      stat = null;
    }
    if (!stat) {
      if (this.store) this.close();
      return null;
    }
    if (this.store && stat.ino !== this.inode) this.close();
    if (!this.store) {
      try {
        this.store = new LabStore(this.dbPath, { readOnly: true });
        this.inode = stat.ino;
      } catch (e) {
        this.log("warn", `the experiment's database ${this.dbPath} could not be opened: ${e.message}`);
        throw new LabError(503, UNREADABLE);
      }
    }
    return this.store;
  }

  // Anything that goes wrong that is not the request's doing: the database is being written, or is damaged.
  guard(fn) {
    try {
      return fn();
    } catch (e) {
      if (e instanceof LabError) throw e;
      this.log("error", `lab: ${e?.stack ?? e}`);
      this.close();
      throw new LabError(503, UNREADABLE);
    }
  }

  remembered(key, version, running, now, compute) {
    const hit = this.cache.get(key);
    if (hit) {
      if (hit.version === version) return hit.value;
      if (running && now - hit.computedAt < hit.cost / this.maxDutyCycle) return hit.value;
    }
    const started = this.clock();
    const value = { ...compute(), computedAt: now };
    if (this.cache.size >= CACHE_ENTRIES) this.cache.clear();
    this.cache.set(key, { version, computedAt: now, cost: this.clock() - started, value });
    return value;
  }

  sweepOrThrow(db, id) {
    const sweep = db.sweepById(wholeNumber(id, 1));
    if (!sweep) throw new LabError(404, "There is no such sweep.");
    return sweep;
  }

  /** The sweeps and how far each has got. */
  sweeps(now) {
    return this.guard(() => {
      const db = this.database();
      if (!db) return { exists: false, sweeps: [] };
      return { exists: true, sweeps: db.listSweeps().map((s) => sweepOverview(db, s, now, this.overview)) };
    });
  }

  /** One sweep: what it is, the measures, and a summary of every cell. */
  sweep(id, now) {
    return this.guard(() => {
      const db = this.database();
      if (!db) throw new LabError(404, "There is no such sweep.");
      const sweep = this.sweepOrThrow(db, id);
      const overview = sweepOverview(db, sweep, now, this.overview);
      const { metrics, cells, computedAt } = this.remembered(`map:${sweep.id}`, versionOf(overview.progress), overview.progress.running, now, () => ({
        metrics: metricsOf(sweepContext(sweep)).map(({ id: metric, label, unit, scale, baseline }) => ({ id: metric, label, unit, scale, baseline })),
        cells: cellSummaries(db, sweep.id),
      }));
      return { sweep: overview, metrics, cells, computedAt };
    });
  }

  /** Just how far a sweep has got: cheap, for polling. */
  progress(id, now) {
    return this.guard(() => {
      const db = this.database();
      if (!db) throw new LabError(404, "There is no such sweep.");
      return { sweep: sweepOverview(db, this.sweepOrThrow(db, id), now, this.overview) };
    });
  }

  /** One cell in detail. */
  cell(id, cell, now) {
    return this.guard(() => {
      const db = this.database();
      if (!db) throw new LabError(404, "There is no such sweep.");
      const sweep = this.sweepOrThrow(db, id);
      const index = wholeNumber(cell, 0);
      const { progress } = sweepOverview(db, sweep, now, this.overview);
      const { detail, computedAt } = this.remembered(`cell:${sweep.id}:${index}`, versionOf(progress), progress.running, now, () => ({ detail: cellDetail(db, sweep.id, index) }));
      if (!detail) throw new LabError(404, "There is no such cell in this sweep.");
      return { detail, computedAt };
    });
  }
}

export { UNREADABLE };
