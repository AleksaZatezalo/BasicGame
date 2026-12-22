import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonical, decode, hashOf } from "./codec.js";
import { CAUSES } from "./partnerships.js";

export { canonical, decode, hashOf };

// The results of a sweep, in a SQLite file of their own (not the arena's database). Everything needed to repeat or
// check a run is stored with it: the full configuration that the run used, a hash of that configuration, the git
// commit of the code that ran, and the seed.

export const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- A sweep: a set of cells (pairs of killerGain and meanPartnershipSeconds), each run for the same list of seeds.
CREATE TABLE IF NOT EXISTS sweeps (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  preset TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  config TEXT NOT NULL,              -- the plan: the base configuration, the cells, the seeds, the generations (JSON)
  config_hash TEXT NOT NULL,         -- sha256 of that
  git_commit TEXT NOT NULL,
  git_dirty INTEGER NOT NULL,        -- 1 if the working tree had changes that the commit does not
  strategies TEXT NOT NULL,          -- JSON list: the strategy of index i is the one that "strategy" = i means
  kill_gains TEXT NOT NULL,          -- JSON lists: the two axes of the map
  mean_partnerships TEXT NOT NULL,
  seeds TEXT NOT NULL,
  generations INTEGER NOT NULL,      -- generations per run
  population INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'idle',-- running while a process is working on it
  heartbeat_ms INTEGER,              -- when that process last said so
  session_ms INTEGER,                -- when it started, and how many generations were done by then
  session_base INTEGER NOT NULL DEFAULT 0,
  workers INTEGER NOT NULL DEFAULT 0
);

-- One run: one cell, one seed, all its generations.
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  sweep_id INTEGER NOT NULL REFERENCES sweeps(id),
  cell INTEGER NOT NULL,
  kill_gain REAL NOT NULL,
  mean_partnership REAL NOT NULL,    -- seconds; Infinity means never
  seed INTEGER NOT NULL,
  config TEXT NOT NULL,              -- the full configuration this run used (JSON)
  config_hash TEXT NOT NULL,
  git_commit TEXT NOT NULL,
  generations INTEGER NOT NULL,      -- how many it is to run
  done INTEGER NOT NULL DEFAULT 0,   -- how many are stored
  status TEXT NOT NULL DEFAULT 'pending', -- pending | running | complete | error
  error TEXT,
  UNIQUE (sweep_id, kill_gain, mean_partnership, seed)
);
CREATE INDEX IF NOT EXISTS runs_by_sweep ON runs (sweep_id);

-- One generation of a run. The strategies' own numbers are in strategy_generations.
CREATE TABLE IF NOT EXISTS generations (
  run_id INTEGER NOT NULL REFERENCES runs(id),
  generation INTEGER NOT NULL,
  ticks INTEGER NOT NULL,            -- ticks played
  next TEXT NOT NULL,                -- JSON: how many of each strategy the next generation starts with
  separations INTEGER NOT NULL,
  ended_separation INTEGER NOT NULL, -- partnerships that ended each way
  ended_betrayal INTEGER NOT NULL,
  ended_third_party INTEGER NOT NULL,
  ended_inactivity INTEGER NOT NULL,
  ended_generation_end INTEGER NOT NULL,
  partnership_ticks INTEGER NOT NULL, -- total duration of all of them
  exchanges INTEGER NOT NULL,         -- and their total number of exchanges
  w_continuations INTEGER NOT NULL,   -- what w is estimated from (partnerships in which nobody is a betrayer)
  w_terminations INTEGER NOT NULL,
  w_censored INTEGER NOT NULL,
  w_mass_sum REAL NOT NULL,           -- the mass of the two partners, added up at each exchange
  w_mass_n INTEGER NOT NULL,          -- and how many masses that is
  PRIMARY KEY (run_id, generation)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS strategy_generations (
  run_id INTEGER NOT NULL REFERENCES runs(id),
  generation INTEGER NOT NULL,
  strategy INTEGER NOT NULL,
  count INTEGER NOT NULL,            -- players of this strategy at the start: the strategy's share is count / population
  fitness REAL,                      -- their mean fitness (NULL if there were none)
  deaths INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  betrayals INTEGER NOT NULL,
  thrown INTEGER NOT NULL,
  given INTEGER NOT NULL,
  repaid INTEGER NOT NULL,
  income_food REAL NOT NULL,
  income_gift REAL NOT NULL,
  income_own REAL NOT NULL,
  income_kill REAL NOT NULL,
  alive_seconds REAL NOT NULL,
  PRIMARY KEY (run_id, generation, strategy)
) WITHOUT ROWID;

-- Every partnership. Times are in ticks since the generation began.
CREATE TABLE IF NOT EXISTS partnerships (
  run_id INTEGER NOT NULL REFERENCES runs(id),
  generation INTEGER NOT NULL,
  a INTEGER NOT NULL,                -- the two players (their slots in the generation), a < b
  b INTEGER NOT NULL,
  strategy_a INTEGER NOT NULL,
  strategy_b INTEGER NOT NULL,
  started INTEGER NOT NULL,
  ended INTEGER NOT NULL,
  exchanges INTEGER NOT NULL,
  cause INTEGER NOT NULL REFERENCES causes(id),
  PRIMARY KEY (run_id, generation, a, b, started)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS causes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
`;

const num = (v) => (typeof v === "bigint" ? Number(v) : v);

/** What identifies a sweep: the base configuration, the cells, the seeds and the number of generations. */
export const planText = (plan) => canonical({ config: plan.config, cells: plan.cells, seeds: plan.seeds, generations: plan.generations });
export const planHash = (plan) => hashOf(planText(plan));

export class LabStore {
  constructor(file, { readOnly = false } = {}) {
    this.file = file;
    this.readOnly = readOnly;
    if (!readOnly && file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file, { readOnly });
    this.q = new Map();
    if (!readOnly) {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA synchronous = NORMAL");
    }
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA foreign_keys = ON");
    if (!readOnly) {
      this.db.exec(SCHEMA);
      const insert = this.db.prepare("INSERT OR IGNORE INTO causes (id, name) VALUES (?, ?)");
      CAUSES.forEach((name, id) => insert.run(id, name));
      this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema', ?)").run(String(SCHEMA_VERSION));
    }
    const version = Number(this.db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value);
    if (version !== SCHEMA_VERSION) throw new Error(`${file} is not a lab database of this version (schema ${version}, expected ${SCHEMA_VERSION})`);
  }

  close() {
    this.db.close();
  }

  prepare(sql) {
    let stmt = this.q.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.q.set(sql, stmt);
    }
    return stmt;
  }

  all(sql, ...params) {
    return this.prepare(sql).all(...params);
  }

  get(sql, ...params) {
    return this.prepare(sql).get(...params);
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

  // ---- sweeps ------------------------------------------------------------------------------------

  /**
   * Add a sweep and all its runs (as pending). `plan` is {name, preset, config, cells: [[killGain, meanPartnership]],
   * seeds, generations, population, strategies, axes: {killGains, meanPartnerships}} and `git` is {commit, dirty};
   * `runConfig(cell, seed)` gives the configuration one run uses.
   */
  createSweep(plan, git, runConfig, now = Date.now()) {
    const text = planText(plan);
    return this.transaction(() => {
      const id = num(
        this.prepare(
          `INSERT INTO sweeps (name, preset, created_ms, config, config_hash, git_commit, git_dirty, strategies, kill_gains,
             mean_partnerships, seeds, generations, population)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          plan.name,
          plan.preset,
          now,
          text,
          hashOf(text),
          git.commit,
          git.dirty ? 1 : 0,
          canonical(plan.strategies),
          canonical(plan.axes.killGains),
          canonical(plan.axes.meanPartnerships),
          canonical(plan.seeds),
          plan.generations,
          plan.population,
        ).lastInsertRowid,
      );
      const insert = this.prepare(
        `INSERT INTO runs (sweep_id, cell, kill_gain, mean_partnership, seed, config, config_hash, git_commit, generations)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const seed of plan.seeds) {
        plan.cells.forEach(([killerGain, meanPartnership], cell) => {
          const config = canonical(runConfig(cell, seed));
          insert.run(id, cell, killerGain, meanPartnership, seed, config, hashOf(config), git.commit, plan.generations);
        });
      }
      return id;
    });
  }

  sweepByName(name) {
    return this._sweep(this.get("SELECT * FROM sweeps WHERE name = ?", name));
  }

  sweepById(id) {
    return this._sweep(this.get("SELECT * FROM sweeps WHERE id = ?", id));
  }

  listSweeps() {
    return this.all("SELECT * FROM sweeps ORDER BY id").map((row) => this._sweep(row));
  }

  _sweep(row) {
    if (!row) return null;
    return {
      ...row,
      id: num(row.id),
      git_dirty: row.git_dirty === 1,
      strategies: decode(row.strategies),
      kill_gains: decode(row.kill_gains),
      mean_partnerships: decode(row.mean_partnerships),
      seeds: decode(row.seeds),
    };
  }

  // ---- progress ----------------------------------------------------------------------------------

  runs(sweepId) {
    return this.all("SELECT id, cell, kill_gain, mean_partnership, seed, generations, done, status, error, config_hash, git_commit FROM runs WHERE sweep_id = ? ORDER BY seed, cell", sweepId);
  }

  /** The configuration a run uses, as the text that is stored (see decode()). */
  runConfigText(runId) {
    return this.get("SELECT config FROM runs WHERE id = ?", runId).config;
  }

  /** Where a run stands: the next generation to play and the counts it starts with (null counts: the equal split). */
  resumePoint(runId) {
    const run = this.get("SELECT done FROM runs WHERE id = ?", runId);
    if (run.done === 0) return { from: 0, counts: null };
    const last = this.get("SELECT next FROM generations WHERE run_id = ? AND generation = ?", runId, run.done - 1);
    return { from: run.done, counts: JSON.parse(last.next) };
  }

  setRunStatus(runId, status, error = null) {
    this.prepare("UPDATE runs SET status = ?, error = ? WHERE id = ?").run(status, error, runId);
  }

  /** Runs that were being played when a process died are not being played any more. */
  releaseRuns(sweepId) {
    this.prepare("UPDATE runs SET status = 'pending', error = NULL WHERE sweep_id = ? AND status IN ('running', 'error')").run(sweepId);
  }

  /** Store one generation of a run, with its partnerships; the run is complete when its last generation is in. */
  saveGeneration(runId, generation, record) {
    this.transaction(() => {
      const run = this.get("SELECT done, generations FROM runs WHERE id = ?", runId);
      if (run.done !== generation) throw new Error(`run ${runId}: generation ${generation} cannot follow ${run.done} stored`);
      const ended = record.partnerships.ended;
      const w = record.partnerships.w;
      this.prepare(
        `INSERT INTO generations (run_id, generation, ticks, next, separations, ended_separation, ended_betrayal, ended_third_party,
           ended_inactivity, ended_generation_end, partnership_ticks, exchanges, w_continuations, w_terminations, w_censored,
           w_mass_sum, w_mass_n)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        runId,
        generation,
        record.ticks,
        JSON.stringify(record.next),
        record.separations,
        ended.separation,
        ended.betrayal,
        ended.third_party,
        ended.inactivity,
        ended.generation_end,
        record.partnerships.ticks,
        record.partnerships.exchanges,
        w.continuations,
        w.terminations,
        w.censored,
        w.massSum,
        w.massN,
      );
      const insertStrategy = this.prepare(
        `INSERT INTO strategy_generations (run_id, generation, strategy, count, fitness, deaths, kills, betrayals, thrown, given, repaid,
           income_food, income_gift, income_own, income_kill, alive_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      record.strategies.forEach((s, i) => {
        insertStrategy.run(runId, generation, i, s.count, s.fitness, s.deaths, s.kills, s.betrayals, s.thrown, s.given, s.repaid, s.food, s.gift, s.own, s.kill, s.aliveSeconds);
      });
      const insertPartnership = this.prepare(
        "INSERT INTO partnerships (run_id, generation, a, b, strategy_a, strategy_b, started, ended, exchanges, cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const [a, b, sa, sb, started, endedAt, exchanges, cause] of record.rows) {
        insertPartnership.run(runId, generation, a, b, sa, sb, started, endedAt, exchanges, cause);
      }
      const done = generation + 1;
      this.prepare("UPDATE runs SET done = ?, status = ?, error = NULL WHERE id = ?").run(done, done >= run.generations ? "complete" : "running", runId);
    });
  }

  // ---- who is working on a sweep -----------------------------------------------------------------

  /** Mark a sweep as being worked on from now. Returns false if another process has said so within `staleMs`. */
  beginSession(sweepId, { workers, now = Date.now(), staleMs }) {
    return this.transaction(() => {
      const s = this.get("SELECT state, heartbeat_ms FROM sweeps WHERE id = ?", sweepId);
      if (s.state === "running" && s.heartbeat_ms !== null && now - s.heartbeat_ms < staleMs) return false;
      const base = this.get("SELECT COALESCE(SUM(done), 0) AS done FROM runs WHERE sweep_id = ?", sweepId).done;
      this.prepare("UPDATE sweeps SET state = 'running', heartbeat_ms = ?, session_ms = ?, session_base = ?, workers = ? WHERE id = ?").run(now, now, base, workers, sweepId);
      return true;
    });
  }

  heartbeat(sweepId, now = Date.now()) {
    this.prepare("UPDATE sweeps SET heartbeat_ms = ? WHERE id = ?").run(now, sweepId);
  }

  endSession(sweepId, now = Date.now()) {
    this.prepare("UPDATE sweeps SET state = 'idle', heartbeat_ms = ? WHERE id = ?").run(now, sweepId);
  }

  /** How far a sweep has got: runs by status, and generations stored out of generations planned. */
  progress(sweepId) {
    const sweep = this.get("SELECT generations, session_ms, session_base, heartbeat_ms, state, workers FROM sweeps WHERE id = ?", sweepId);
    const byStatus = Object.fromEntries(this.all("SELECT status, COUNT(*) AS n FROM runs WHERE sweep_id = ? GROUP BY status", sweepId).map((r) => [r.status, r.n]));
    const totals = this.get("SELECT COUNT(*) AS runs, COALESCE(SUM(done), 0) AS done, COALESCE(SUM(generations), 0) AS planned FROM runs WHERE sweep_id = ?", sweepId);
    return {
      runs: totals.runs,
      runsComplete: byStatus.complete ?? 0,
      runsRunning: byStatus.running ?? 0,
      runsError: byStatus.error ?? 0,
      generations: totals.done,
      generationsPlanned: totals.planned,
      state: sweep.state,
      heartbeatMs: sweep.heartbeat_ms,
      sessionMs: sweep.session_ms,
      sessionBase: sweep.session_base,
      workers: sweep.workers,
    };
  }
}
