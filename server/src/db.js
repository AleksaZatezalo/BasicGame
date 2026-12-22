import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS config_versions (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  config TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pw_salt BLOB NOT NULL,
  pw_hash BLOB NOT NULL,
  api_token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  source TEXT NOT NULL,
  key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, name, version)
);
CREATE INDEX IF NOT EXISTS strategies_by_key ON strategies (account_id, key);
CREATE TABLE IF NOT EXISTS lives (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  strategy_id INTEGER NOT NULL REFERENCES strategies(id),
  config_version INTEGER NOT NULL REFERENCES config_versions(id),
  bot INTEGER NOT NULL DEFAULT 0,
  spawned_at INTEGER NOT NULL,
  died_at INTEGER,
  peak_mass REAL NOT NULL DEFAULT 0,
  final_mass REAL,
  kills INTEGER NOT NULL DEFAULT 0,
  cause TEXT,
  killer TEXT,
  trace TEXT,
  mem TEXT,
  prints TEXT
);
CREATE INDEX IF NOT EXISTS lives_by_account ON lives (account_id, spawned_at);
CREATE INDEX IF NOT EXISTS lives_by_strategy ON lives (strategy_id);
CREATE INDEX IF NOT EXISTS lives_by_death ON lives (died_at);
`;

// Column to order the history board by. Never interpolate user input into the query.
const HISTORY_SORT = {
  peak: "peakMass DESC, longestMs DESC",
  life: "longestMs DESC, peakMass DESC",
  kills: "kills DESC, peakMass DESC",
};

const num = (v) => (typeof v === "bigint" ? Number(v) : v);

export class Store {
  constructor(file) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA busy_timeout = 3000");
    this.db.exec(SCHEMA);
    this.migrate();
    this.q = new Map();
  }

  // Changes to tables that an older version of the server created. Each one runs once.
  migrate() {
    const accountColumns = this.db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
    if (!accountColumns.includes("is_admin")) {
      this.db.exec("ALTER TABLE accounts ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
      // The first account ever registered is the admin, so an arena that predates the role gets one too.
      this.db.exec("UPDATE accounts SET is_admin = 1 WHERE id = (SELECT MIN(id) FROM accounts)");
    }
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
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // ---- config versions ------------------------------------------------------------------------

  // The version is of the rules of the game. `lab` is the evolution experiment's section, which the game does not read
  // (and which the results page and the sweep runner take their numbers from): changing it is not a change of rules.
  configVersion(config) {
    // eslint-disable-next-line no-unused-vars
    const { lab, ...rules } = config;
    const sorted = (v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
        : v;
    const text = JSON.stringify(sorted(rules));
    const hash = createHash("sha256").update(text).digest("hex").slice(0, 16);
    const found = this.prepare("SELECT id FROM config_versions WHERE hash = ?").get(hash);
    if (found) return found.id;
    return num(this.prepare("INSERT INTO config_versions (hash, config, created_at) VALUES (?, ?, ?)").run(hash, text, Date.now()).lastInsertRowid);
  }

  // ---- accounts and sessions ------------------------------------------------------------------

  // The first account in an empty database is the admin. It is decided inside the one statement, so
  // two sign-ups at the same moment can't both get it.
  createAccount({ handle, salt, hash, token }) {
    const r = this.prepare(
      `INSERT INTO accounts (handle, pw_salt, pw_hash, api_token, created_at, is_admin)
       VALUES (?, ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM accounts) THEN 0 ELSE 1 END)`,
    ).run(handle, salt, hash, token, Date.now());
    return num(r.lastInsertRowid);
  }

  // ---- settings -------------------------------------------------------------------------------

  getSetting(key) {
    return this.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
  }

  setSetting(key, value) {
    this.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  accountByHandle(handle) {
    return this.prepare("SELECT * FROM accounts WHERE handle = ?").get(handle);
  }

  accountById(id) {
    return this.prepare("SELECT * FROM accounts WHERE id = ?").get(id);
  }

  accountByToken(token) {
    return this.prepare("SELECT * FROM accounts WHERE api_token = ?").get(token);
  }

  setToken(accountId, token) {
    this.prepare("UPDATE accounts SET api_token = ? WHERE id = ?").run(token, accountId);
  }

  createSession(id, accountId, expiresAt) {
    this.prepare("INSERT INTO sessions (id, account_id, expires_at) VALUES (?, ?, ?)").run(id, accountId, expiresAt);
  }

  sessionAccount(id, now) {
    return this.prepare(
      "SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ? AND s.expires_at > ?",
    ).get(id, now);
  }

  deleteSession(id) {
    this.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  purgeSessions(now) {
    this.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  }

  // ---- strategies -----------------------------------------------------------------------------

  insertStrategy({ accountId, name, source, key }) {
    return this.transaction(() => {
      const row = this.prepare("SELECT MAX(version) AS v FROM strategies WHERE account_id = ? AND name = ?").get(accountId, name);
      const version = (row?.v ?? 0) + 1;
      const createdAt = Date.now();
      const sizeBytes = Buffer.byteLength(source);
      const r = this.prepare(
        "INSERT INTO strategies (account_id, name, version, source, key, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(accountId, name, version, source, key, sizeBytes, createdAt);
      return { id: num(r.lastInsertRowid), name, version, createdAt, sizeBytes };
    });
  }

  strategyBySource(accountId, key, source) {
    const rows = this.prepare("SELECT * FROM strategies WHERE account_id = ? AND key = ?").all(accountId, key);
    return rows.find((r) => r.source === source);
  }

  strategyById(id) {
    return this.prepare("SELECT * FROM strategies WHERE id = ?").get(id);
  }

  strategiesFor(accountId) {
    return this.prepare(
      `SELECT s.id, s.name, s.version, s.created_at AS createdAt, s.size_bytes AS sizeBytes,
              COUNT(l.id) AS lives, COALESCE(MAX(l.peak_mass), 0) AS bestPeakMass
       FROM strategies s LEFT JOIN lives l ON l.strategy_id = s.id
       WHERE s.account_id = ? GROUP BY s.id ORDER BY s.id DESC`,
    ).all(accountId);
  }

  // ---- lives ----------------------------------------------------------------------------------

  insertLife({ accountId, strategyId, configVersion, bot = false, spawnedAt }) {
    const r = this.prepare(
      "INSERT INTO lives (account_id, strategy_id, config_version, bot, spawned_at) VALUES (?, ?, ?, ?, ?)",
    ).run(accountId, strategyId, configVersion, bot ? 1 : 0, spawnedAt);
    return num(r.lastInsertRowid);
  }

  touchLives(rows) {
    if (rows.length === 0) return;
    const stmt = this.prepare("UPDATE lives SET peak_mass = MAX(peak_mass, ?), kills = MAX(kills, ?) WHERE id = ? AND died_at IS NULL");
    this.transaction(() => {
      for (const r of rows) stmt.run(r.peak, r.kills, r.lifeId);
    });
  }

  finishLife(id, { diedAt, peakMass, finalMass, kills, cause, killer, trace, mem, prints }) {
    this.prepare(
      `UPDATE lives SET died_at = ?, peak_mass = MAX(peak_mass, ?), final_mass = ?, kills = ?, cause = ?,
         killer = ?, trace = ?, mem = ?, prints = ? WHERE id = ?`,
    ).run(diedAt, peakMass, finalMass, kills, cause, JSON.stringify(killer ?? null), JSON.stringify(trace ?? []), mem ?? "{}", JSON.stringify(prints ?? []), id);
  }

  endStaleLives(now) {
    return num(this.prepare("UPDATE lives SET died_at = ?, cause = 'restart' WHERE died_at IS NULL").run(now).changes);
  }

  lifeById(id) {
    return this.prepare(
      `SELECT l.*, s.name AS strategyName, s.version AS strategyVersion
       FROM lives l JOIN strategies s ON s.id = l.strategy_id WHERE l.id = ?`,
    ).get(id);
  }

  livesFor(accountId, limit = 50) {
    return this.prepare(
      `SELECT l.id, l.strategy_id AS strategyId, s.name, s.version, l.spawned_at AS spawnedAt, l.died_at AS diedAt,
              l.peak_mass AS peakMass, l.kills, l.cause
       FROM lives l JOIN strategies s ON s.id = l.strategy_id
       WHERE l.account_id = ? ORDER BY l.id DESC LIMIT ?`,
    ).all(accountId, limit);
  }

  latestLifeFor(accountId) {
    return this.prepare("SELECT id, died_at, cause FROM lives WHERE account_id = ? AND bot = 0 ORDER BY id DESC LIMIT 1").get(accountId);
  }

  history({ since, sort, now, limit = 100 }) {
    const order = HISTORY_SORT[sort] ?? HISTORY_SORT.peak;
    return this.prepare(
      `SELECT s.id AS strategyId, s.name, s.version, a.handle AS owner,
              MAX(l.peak_mass) AS peakMass,
              MAX(COALESCE(l.died_at, ?) - l.spawned_at) AS longestMs,
              SUM(l.kills) AS kills,
              COUNT(l.id) AS lives
       FROM lives l
       JOIN strategies s ON s.id = l.strategy_id
       JOIN accounts a ON a.id = s.account_id
       WHERE l.bot = 0 AND COALESCE(l.died_at, ?) >= ?
       GROUP BY s.id
       ORDER BY ${order}, s.id ASC
       LIMIT ?`,
    ).all(now, now, since, limit);
  }
}
