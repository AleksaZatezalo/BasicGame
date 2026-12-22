// Where a sweep's results live: one SQLite file, separate from the arena's own database.
//
// A sweep is a set of runs. A run is one seed in one cell (a killerGain and a meanPartnershipSeconds) and plays
// a number of generations. Each generation is stored together with the run's checkpoint (the labels of the
// next generation) in a single transaction, so a run that is killed can always be taken up where it stopped and
// gives exactly the results it would have given without the interruption. Only one process, the sweep's parent,
// writes; anything else (the dashboard's server) opens the file read-only.
//
// Every run keeps the full config it was run with, a hash of that config (the same for every seed in a cell),
// the seed and the git commit of the code. Timestamps are bookkeeping and nothing reads them back into a simulation.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;

/** Where the results are kept unless told otherwise: $LAB_DB_PATH, or data/lab.db at the root of the repository. */
export function defaultDbPath() {
  return process.env.LAB_DB_PATH || fileURLToPath(new URL("../../data/lab.db", import.meta.url));
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sweeps (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  preset TEXT,
  config TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  git_commit TEXT NOT NULL,
  git_dirty INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  sweep_id INTEGER NOT NULL REFERENCES sweeps(id) ON DELETE CASCADE,
  killer_gain REAL NOT NULL,
  mean_partnership REAL NOT NULL,
  seed INTEGER NOT NULL,
  generations INTEGER NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  labels TEXT NOT NULL,
  config TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  git_commit TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (sweep_id, killer_gain, mean_partnership, seed)
);
CREATE INDEX IF NOT EXISTS runs_by_sweep ON runs (sweep_id, seed);
CREATE TABLE IF NOT EXISTS generations (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  separations INTEGER NOT NULL,
  ms REAL,
  stored_at TEXT NOT NULL,
  PRIMARY KEY (run_id, generation)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS strategy_stats (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  strategy INTEGER NOT NULL,
  count INTEGER NOT NULL,
  fitness REAL,
  deaths INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  betrayals INTEGER NOT NULL,
  gifts_given INTEGER NOT NULL,
  gifts_repaid INTEGER NOT NULL,
  ejects INTEGER NOT NULL,
  food_income REAL NOT NULL,
  gift_income REAL NOT NULL,
  kill_income REAL NOT NULL,
  PRIMARY KEY (run_id, generation, strategy)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS partnership_stats (
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  reason TEXT NOT NULL,
  betrayer INTEGER NOT NULL,
  n INTEGER NOT NULL,
  duration REAL NOT NULL,
  exchanges INTEGER NOT NULL,
  mass REAL NOT NULL,
  mass_n INTEGER NOT NULL,
  PRIMARY KEY (run_id, generation, reason, betrayer)
) WITHOUT ROWID;
`;

const num = (v) => (typeof v === "bigint" ? Number(v) : v);

// ---- configs ---------------------------------------------------------------------------------------

const MARKS = { Infinity: "__Infinity__", "-Infinity": "__-Infinity__", NaN: "__NaN__" };
const UNMARKS = Object.fromEntries(Object.entries(MARKS).map(([value, mark]) => [mark, Number(value)]));

/** JSON with sorted keys, so that equal configs are equal text; Infinity and NaN, which JSON cannot hold, are marked. */
export function canonicalJson(value) {
  const sorted = (v) => {
    if (typeof v === "number" && !Number.isFinite(v)) return MARKS[String(v)];
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
    return v;
  };
  return JSON.stringify(sorted(value));
}

/** The inverse of canonicalJson. */
export function parseJson(text) {
  return JSON.parse(text, (key, v) => (typeof v === "string" && v in UNMARKS ? UNMARKS[v] : v));
}

export const hashOf = (value) => createHash("sha256").update(canonicalJson(value)).digest("hex").slice(0, 16);

/** The commit of the code that is running, and whether it has uncommitted changes. */
export function gitInfo(cwd = process.cwd()) {
  try {
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return { commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--untracked-files=no") !== "" };
  } catch {
    return { commit: "unknown", dirty: null };
  }
}

// ---- the store -------------------------------------------------------------------------------------

export class LabStore {
  constructor(file, { readonly = false } = {}) {
    this.file = file;
    this.readonly = readonly;
    if (!readonly && file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file, readonly ? { readOnly: true } : {});
    this.db.exec("PRAGMA busy_timeout = 5000");
    if (!readonly) {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA synchronous = NORMAL");
      this.db.exec("PRAGMA foreign_keys = ON");
      const version = num(this.db.prepare("PRAGMA user_version").get().user_version);
      if (version > SCHEMA_VERSION) throw new Error(`${file} was made by a newer version of the lab (schema ${version}, this is ${SCHEMA_VERSION})`);
      this.db.exec(SCHEMA);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
    this.q = new Map();
  }

  prepare(sql) {
    let stmt = this.q.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.q.set(sql, stmt);
    }
    return stmt;
  }

  close() {
    this.db.close();
  }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // ---- sweeps -----------------------------------------------------------------------------------

  /** A sweep by name (a string) or id (a number), with its config parsed; null if there is none. */
  findSweep(ref) {
    const row = typeof ref === "number" ? this.prepare("SELECT * FROM sweeps WHERE id = ?").get(ref) : this.prepare("SELECT * FROM sweeps WHERE name = ?").get(String(ref));
    return row ? { ...row, id: num(row.id), config: parseJson(row.config) } : null;
  }

  createSweep({ name, preset = null, config, git }) {
    const result = this.prepare(
      "INSERT INTO sweeps (name, preset, config, config_hash, git_commit, git_dirty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(name, preset, canonicalJson(config), hashOf(config), git.commit, git.dirty === null ? null : git.dirty ? 1 : 0, new Date().toISOString());
    return num(result.lastInsertRowid);
  }

  /** Add the runs a sweep needs that it does not have yet. Each is { killerGain, meanPartnership, seed, generations, config, labels }. */
  ensureRuns(sweepId, runs, commit) {
    const insert = this.prepare(
      `INSERT OR IGNORE INTO runs (sweep_id, killer_gain, mean_partnership, seed, generations, labels, config, config_hash, git_commit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let added = 0;
    this.transaction(() => {
      for (const r of runs) {
        const result = insert.run(sweepId, r.killerGain, r.meanPartnership, r.seed, r.generations, JSON.stringify(r.labels), canonicalJson(r.config), hashOf(r.config), commit);
        added += num(result.changes);
      }
    });
    return added;
  }

  /** Runs with generations left to play, one seed at a time across all the cells, so that every cell fills in together. */
  pendingRuns(sweepId) {
    return this.prepare(
      `SELECT id, killer_gain, mean_partnership, seed, generations, completed, labels, config, git_commit
       FROM runs WHERE sweep_id = ? AND completed < generations ORDER BY seed, killer_gain, mean_partnership`,
    )
      .all(sweepId)
      .map((r) => ({
        id: num(r.id),
        killerGain: r.killer_gain,
        meanPartnership: r.mean_partnership,
        seed: num(r.seed),
        generations: num(r.generations),
        completed: num(r.completed),
        labels: JSON.parse(r.labels),
        config: parseJson(r.config),
        commit: r.git_commit,
      }));
  }

  /** Note that a run is being worked on, under this commit. */
  startRun(runId, commit) {
    this.transaction(() => {
      this.prepare("UPDATE runs SET started_at = COALESCE(started_at, ?) WHERE id = ?").run(new Date().toISOString(), runId);
      this.prepare("UPDATE runs SET git_commit = git_commit || ',' || ? WHERE id = ? AND instr(',' || git_commit || ',', ',' || ? || ',') = 0").run(commit, runId, commit);
    });
  }

  /**
   * Store one generation and the checkpoint after it, together. `generation` must be the next one the run has
   * not stored; storing it twice, or out of order, is refused.
   */
  recordGeneration(runId, generation, { strategies, partnerships, separations, ms = null }, nextLabels) {
    this.transaction(() => {
      const run = this.prepare("SELECT completed, generations FROM runs WHERE id = ?").get(runId);
      if (!run) throw new Error(`no run ${runId}`);
      if (num(run.completed) !== generation) throw new Error(`run ${runId} has stored ${run.completed} generations, so it cannot store generation ${generation}`);
      this.prepare("INSERT INTO generations (run_id, generation, separations, ms, stored_at) VALUES (?, ?, ?, ?, ?)").run(runId, generation, separations, ms, new Date().toISOString());
      const stat = this.prepare(
        `INSERT INTO strategy_stats (run_id, generation, strategy, count, fitness, deaths, kills, betrayals, gifts_given, gifts_repaid, ejects, food_income, gift_income, kill_income)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      strategies.forEach((s, k) =>
        stat.run(runId, generation, k, s.count, s.fitness ?? null, s.deaths, s.kills, s.betrayals, s.giftsGiven, s.giftsRepaid, s.ejects, s.foodIncome, s.giftIncome, s.killIncome),
      );
      const part = this.prepare(
        "INSERT INTO partnership_stats (run_id, generation, reason, betrayer, n, duration, exchanges, mass, mass_n) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const p of partnerships) part.run(runId, generation, p.reason, p.betrayer, p.n, p.durSum, p.exchSum, p.massSum, p.massN);
      const done = generation + 1 >= num(run.generations);
      this.prepare("UPDATE runs SET completed = ?, labels = ?, finished_at = ? WHERE id = ?").run(generation + 1, JSON.stringify(nextLabels), done ? new Date().toISOString() : null, runId);
    });
  }
}

export function openStore(file, options) {
  return new LabStore(file, options);
}
