// The main-thread side of the game: owns the simulation worker, decides who may spawn, keeps the
// roster, and writes lives to the database. HTTP and WebSocket code talk to this class.
import { EventEmitter } from "node:events";
import { randomInt } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { MAX_BOTS, checkMix } from "./bots.js";
import { StrategyMetrics } from "./metrics.js";

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "sim/worker.js");

const emptyField = () => ({ tick: null, cells: [], moving: [], pellets: new Map() });
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

// What the dashboard calls a strategy: a house bot by its example, a player's by the strategy they uploaded.
const botKey = (slug) => `bot:${slug}`;
const playerKey = (strategyId) => `s:${strategyId}`;

export class GameError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export class GameHost extends EventEmitter {
  constructor({ store, config, botPlan = [], catalog = [], sandboxProcs = 2, log = () => {} }) {
    super();
    this.store = store;
    this.config = config;
    this.sandboxProcs = sandboxProcs;
    this.log = log;
    this.configVersion = store.configVersion(config);
    this.respawnMs = config.spawn.respawnSeconds * 1000;

    this.ready = false;
    this.closed = false;
    this.stopping = null;
    this.worker = null;
    this.seq = 0;
    this.accounts = new Map();
    this.queue = [];
    this.players = new Map();
    this.roster = new Map();
    this.pending = new Map();
    this.terminating = new Map(); // playerId -> requests waiting for the worker to report that blob's death
    this.rosterAdded = [];
    this.rosterRemoved = [];
    this.leaderboardRows = [];
    this.leaderboardTicks = 0;
    this.field = emptyField();
    this.stats = null;
    // One slot per house bot. A slot keeps its strategy for good; the admin adds and removes whole slots.
    this.catalog = new Map(catalog.map((entry) => [entry.slug, entry])); // the examples a bot can be
    this.maxBots = Math.min(MAX_BOTS, config.capacity);
    this.slotSeq = 0;
    this.slots = new Map();
    this.labels = new Map(); // strategy key -> how the dashboard names it
    for (const entry of this.catalog.values()) this._label(entry);
    for (const bot of botPlan.slice(0, this.maxBots)) this._addSlot(bot);
    this.metrics = new StrategyMetrics();
    this.timers = [];
  }

  _label(entry) {
    const key = botKey(entry.slug);
    if (!this.labels.has(key)) this.labels.set(key, { kind: "house", slug: entry.slug, name: entry.name, owner: null, version: null });
  }

  _addSlot(bot) {
    this._label(bot);
    const slot = { id: ++this.slotSeq, slug: bot.slug, bot, playerId: null, pending: false, nextAt: 0 };
    this.slots.set(slot.id, slot);
    return slot;
  }

  // ---- worker lifecycle -----------------------------------------------------------------------

  start() {
    this.timers.push(setInterval(() => this._pumpBots(), 1000));
    this.timers.push(setInterval(() => this.store.purgeSessions(Date.now()), 3_600_000));
    for (const t of this.timers) t.unref();
    return this._startWorker();
  }

  _startWorker() {
    return new Promise((resolve, reject) => {
      const worker = new Worker(WORKER, {
        workerData: { config: this.config, seed: randomInt(1, 2 ** 31), poolSize: this.sandboxProcs },
      });
      this.worker = worker;
      worker.exited = new Promise((done) => worker.once("exit", done));
      let started = false;
      const timer = setTimeout(() => {
        if (!started) reject(new Error("the simulation did not start in time"));
      }, 180_000);
      worker.on("message", (m) => {
        if (m.type === "ready") {
          started = true;
          clearTimeout(timer);
          this.ready = true;
          this.emit("ready");
          this._pumpBots();
          resolve();
        } else {
          this._onMessage(m);
        }
      });
      worker.on("error", (e) => this.log("error", `simulation worker: ${e?.stack ?? e}`));
      worker.on("exit", (code) => {
        clearTimeout(timer);
        if (this.worker !== worker) return;
        this.ready = false;
        if (this.closed) return;
        this.log("error", `the simulation worker stopped (code ${code}); restarting it`);
        this._resetWorld("restart");
        if (!started) reject(new Error("the simulation worker stopped while starting"));
        setTimeout(() => this._startWorker().catch((e) => this.log("error", e.message)), 2000).unref();
      });
    });
  }

  /** Safe to call more than once. */
  stop() {
    this.stopping ??= (async () => {
      this.closed = true;
      for (const t of this.timers) clearInterval(t);
      this._resetWorld("restart");
      const worker = this.worker;
      if (!worker) return;
      worker.postMessage({ type: "shutdown" });
      const timeout = setTimeout(() => worker.terminate(), 3000);
      await worker.exited;
      clearTimeout(timeout);
    })();
    return this.stopping;
  }

  // The world is gone (restart or crash): end every life and let everyone start over.
  _resetWorld(cause) {
    const now = Date.now();
    for (const info of this.players.values()) {
      if (info.lifeId != null) {
        this.store.finishLife(info.lifeId, { diedAt: now, peakMass: 0, finalMass: null, kills: 0, cause, killer: null, trace: [], mem: "{}", prints: [] });
      }
      if (info.accountId != null) {
        const st = this.stateOf(info.accountId);
        st.status = "idle";
        st.lastLifeId = info.lifeId;
        st.lifeId = st.playerId = null;
        st.lastDeathAt = 0;
        this.emit("state", info.accountId, this.publicState(info.accountId));
      }
    }
    for (const p of this.pending.values()) p.reject(new GameError(503, "The arena restarted. Try again."));
    this.pending.clear();
    for (const q of this.queue.splice(0)) {
      const st = this.stateOf(q.accountId);
      st.status = "idle";
      this.emit("state", q.accountId, this.publicState(q.accountId));
    }
    this.players.clear();
    this.roster.clear();
    this.rosterAdded = [];
    this.rosterRemoved = [];
    this.leaderboardRows = [];
    this.field = emptyField();
    for (const slot of this.slots.values()) Object.assign(slot, { playerId: null, pending: false, nextAt: 0 });
    this.metrics.clearLive();
    for (const playerId of [...this.terminating.keys()]) this._settleTerminations(playerId); // the blob is gone either way
  }

  // ---- account state --------------------------------------------------------------------------

  stateOf(accountId) {
    let st = this.accounts.get(accountId);
    if (!st) {
      const latest = this.store.latestLifeFor(accountId);
      st = {
        accountId,
        status: "idle",
        placing: false,
        lifeId: null,
        playerId: null,
        strategyId: null,
        lastLifeId: latest?.id ?? null,
        lastDeathAt: latest?.died_at && latest.cause !== "restart" ? latest.died_at : 0,
      };
      this.accounts.set(accountId, st);
    }
    return st;
  }

  _cooldown(st) {
    return Math.max(0, st.lastDeathAt + this.respawnMs - Date.now());
  }

  publicState(accountId) {
    const st = this.stateOf(accountId);
    return {
      status: st.status,
      lifeId: st.lifeId,
      playerId: st.playerId,
      strategyId: st.strategyId,
      queuePosition: st.status === "queued" ? this.queue.findIndex((q) => q.accountId === accountId) + 1 : null,
      cooldownMs: this._cooldown(st),
      lastLifeId: st.lastLifeId,
    };
  }

  // ---- spawning -------------------------------------------------------------------------------

  get occupied() {
    return this.players.size + this.pending.size;
  }

  _hasRoom() {
    return this.occupied < this.config.capacity;
  }

  /** Put an account's blob in the arena (or in the queue). Resolves to the account's new state. */
  async requestSpawn(account, strategy) {
    if (!this.ready) throw new GameError(503, "The arena is still starting up. Try again in a few seconds.");
    const st = this.stateOf(account.id);
    if (st.status === "alive" || st.placing) throw new GameError(409, "Your blob is already alive.");
    if (st.status === "queued") throw new GameError(409, "You are already in the queue.");
    const wait = this._cooldown(st);
    if (wait > 0) throw new GameError(429, "Respawning takes a moment.", { retryMs: wait });

    const spec = {
      accountId: account.id,
      owner: account.handle,
      name: strategy.name,
      bot: false,
      key: playerKey(strategy.id),
      strategy: { id: strategy.id, key: strategy.key, source: strategy.source, version: strategy.version },
    };
    st.strategyId = strategy.id;
    if (this.queue.length === 0 && this._hasRoom()) {
      st.placing = true; // a second request must not slip in while the worker is placing this blob
      try {
        await this._dispatch(spec);
      } finally {
        st.placing = false;
      }
    } else {
      st.status = "queued";
      this.queue.push(spec);
      this.emit("state", account.id, this.publicState(account.id));
    }
    return this.publicState(account.id);
  }

  // ---- ending a blob on request ---------------------------------------------------------------

  /**
   * End an account's blob: take it out of the queue, or remove the live one. Resolves to the new
   * state once the blob's life has been recorded, so the post-mortem can be read straight away.
   */
  async requestTerminate(account) {
    const st = this.stateOf(account.id);
    if (st.status === "queued") {
      const at = this.queue.findIndex((q) => q.accountId === account.id);
      if (at < 0) throw new GameError(409, "Your blob is being placed. Try again in a moment.");
      this.queue.splice(at, 1);
      st.status = "idle";
      this.emit("state", account.id, this.publicState(account.id));
      for (const q of this.queue.slice(at)) this.emit("state", q.accountId, this.publicState(q.accountId)); // everyone behind moves up
      return this.publicState(account.id);
    }
    if (st.placing) throw new GameError(409, "Your blob is being placed. Try again in a moment.");
    if (st.status !== "alive") throw new GameError(409, "You have no blob to terminate.");
    if (!this.ready) throw new GameError(503, "The arena is restarting. Try again in a few seconds.");
    await this._removePlayer(st.playerId, "terminated");
    return this.publicState(account.id);
  }

  // Ask the worker to remove a player, then wait for its report of the death (the next tick).
  _removePlayer(playerId, cause) {
    return new Promise((resolve, reject) => {
      const waiter = {
        timer: null,
        done() {
          clearTimeout(this.timer);
          resolve();
        },
      };
      waiter.timer = setTimeout(() => {
        const waiting = this.terminating.get(playerId);
        waiting?.delete(waiter);
        if (waiting?.size === 0) this.terminating.delete(playerId);
        reject(new GameError(503, "The arena did not answer. Try again."));
      }, 5000);
      let waiting = this.terminating.get(playerId);
      if (!waiting) {
        waiting = new Set();
        this.terminating.set(playerId, waiting);
        this.worker.postMessage({ type: "kill", playerId, cause }); // once, however many requests are waiting
      }
      waiting.add(waiter);
    });
  }

  _settleTerminations(playerId) {
    const waiting = this.terminating.get(playerId);
    if (!waiting) return;
    this.terminating.delete(playerId);
    for (const waiter of waiting) waiter.done();
  }

  _dispatch(spec) {
    const requestId = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(requestId)) reject(new GameError(503, "The arena did not answer. Try again."));
      }, 5000);
      this.pending.set(requestId, {
        spec,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.worker.postMessage({
        type: "spawn",
        requestId,
        name: spec.name,
        owner: spec.owner,
        bot: spec.bot,
        key: spec.key,
        strategy: spec.strategy,
      });
    });
  }

  _onSpawned(m) {
    const p = this.pending.get(m.requestId);
    if (!p) {
      this.worker.postMessage({ type: "kill", playerId: m.playerId, cause: "removed" });
      return;
    }
    this.pending.delete(m.requestId);
    const { spec } = p;
    if (spec.bot && spec.slot != null && !this.slots.has(spec.slot)) {
      // the admin took this bot away while it was being placed
      this.worker.postMessage({ type: "kill", playerId: m.playerId, cause: "removed" });
      p.resolve(null);
      return;
    }
    const now = Date.now();
    const info = {
      playerId: m.playerId,
      lifeId: null,
      accountId: spec.bot ? null : spec.accountId,
      bot: spec.bot,
      name: m.name,
      owner: m.owner,
      strategyId: spec.strategy.id,
      slot: spec.slot ?? null,
      key: spec.key,
    };
    if (!spec.bot) {
      info.lifeId = this.store.insertLife({
        accountId: spec.accountId,
        strategyId: spec.strategy.id,
        configVersion: this.configVersion,
        spawnedAt: now,
      });
      const st = this.stateOf(spec.accountId);
      st.status = "alive";
      st.lifeId = info.lifeId;
      st.playerId = m.playerId;
      st.strategyId = spec.strategy.id;
      st.lastLifeId = info.lifeId;
      this.labels.set(spec.key, { kind: "player", strategyId: spec.strategy.id, name: m.name, owner: m.owner, version: spec.strategy.version });
    } else if (spec.slot != null) {
      const slot = this.slots.get(spec.slot); // it is there: checked above
      slot.playerId = m.playerId;
      slot.pending = false;
    }
    this.players.set(m.playerId, info);
    const entry = { id: m.playerId, name: m.name, owner: m.owner, bot: m.bot };
    this.roster.set(m.playerId, entry);
    this.rosterAdded.push(entry);
    p.resolve(info);
    if (!spec.bot) this.emit("state", spec.accountId, this.publicState(spec.accountId));
  }

  _onSpawnFailed(m) {
    const p = this.pending.get(m.requestId);
    if (!p) return;
    this.pending.delete(m.requestId);
    const { spec } = p;
    if (spec.slot != null) {
      const slot = this.slots.get(spec.slot);
      if (slot) slot.pending = false;
    }
    if (!spec.bot) {
      const st = this.stateOf(spec.accountId);
      st.status = "idle";
      this.emit("state", spec.accountId, this.publicState(spec.accountId));
    }
    p.reject(new GameError(503, "The arena is full. Try again shortly."));
  }

  _onDied(m) {
    const info = this.players.get(m.playerId);
    if (!info) {
      this._settleTerminations(m.playerId);
      return;
    }
    this.players.delete(m.playerId);
    this.roster.delete(m.playerId);
    this.rosterRemoved.push(m.playerId);
    const now = Date.now();
    this.metrics.death(now, { key: info.key, cause: m.cause, age: m.stats?.ageSeconds ?? 0, killerKey: m.killerKey ?? null });
    if (info.bot) {
      const slot = info.slot != null ? this.slots.get(info.slot) : null; // gone, if the admin removed this bot
      if (slot) Object.assign(slot, { playerId: null, nextAt: now + this.respawnMs });
    } else {
      this.store.finishLife(info.lifeId, {
        diedAt: now,
        peakMass: m.stats.peakMass,
        finalMass: m.stats.finalMass,
        kills: m.stats.kills,
        cause: m.cause,
        killer: m.killer,
        trace: m.stats.trace,
        mem: m.mem,
        prints: m.prints,
      });
      const st = this.stateOf(info.accountId);
      st.status = "idle";
      st.lastLifeId = info.lifeId;
      st.lifeId = st.playerId = null;
      st.lastDeathAt = now;
      this.emit("state", info.accountId, this.publicState(info.accountId));
    }
    this._settleTerminations(m.playerId);
    this._pumpQueue();
    this._pumpBots();
  }

  _pumpQueue() {
    let moved = false;
    while (this.queue.length > 0 && this._hasRoom() && this.ready) {
      const spec = this.queue.shift();
      moved = true;
      this._dispatch(spec).catch((e) => {
        this.log("warn", `queued spawn failed: ${e.message}`);
        const st = this.stateOf(spec.accountId);
        st.status = "idle";
        this.emit("state", spec.accountId, this.publicState(spec.accountId));
      });
    }
    if (moved) for (const q of this.queue) this.emit("state", q.accountId, this.publicState(q.accountId));
  }

  _pumpBots() {
    if (!this.ready || this.slots.size === 0) return;
    const now = Date.now();
    for (const slot of this.slots.values()) {
      if (slot.playerId != null || slot.pending || now < slot.nextAt) continue;
      if (!this._hasRoom() || this.queue.length > 0) return;
      const { bot } = slot;
      slot.pending = true;
      this._dispatch({ accountId: null, owner: null, name: bot.name, bot: true, slot: slot.id, key: botKey(slot.slug), strategy: bot.strategy }).catch((e) => {
        slot.pending = false;
        slot.nextAt = Date.now() + 5000;
        this.log("warn", `house bot ${slot.id} (${slot.slug}) did not start: ${e.message}`);
      });
    }
  }

  // ---- what the worker reports ----------------------------------------------------------------

  _onMessage(m) {
    switch (m.type) {
      case "spawned":
        return this._onSpawned(m);
      case "spawnFailed":
        return this._onSpawnFailed(m);
      case "died":
        return this._onDied(m);
      case "snapshot":
        return this._onSnapshot(m);
      case "leaderboard":
        return this._onLeaderboard(m);
      case "stats":
        this.stats = m;
        return undefined;
      case "log":
        return this.log(m.level, m.msg);
      default:
        return undefined;
    }
  }

  _onSnapshot(m) {
    const { type, ...snapshot } = m;
    this._follow(snapshot);
    if (this.rosterAdded.length > 0 || this.rosterRemoved.length > 0) {
      this.emit("roster", JSON.stringify({ type: "roster", full: false, players: this.rosterAdded, removed: this.rosterRemoved }));
      this.rosterAdded = [];
      this.rosterRemoved = [];
    }
    this.emit("snapshot", JSON.stringify({ type: "snapshot", ...snapshot }));
  }

  _onLeaderboard(m) {
    this.leaderboardRows = m.rows.slice(0, 50).map(({ peak, ...row }) => row);
    this.emit("leaderboard", JSON.stringify({ type: "leaderboard", rows: this.leaderboardRows }));
    const blobs = [];
    for (const row of m.rows) {
      const info = this.players.get(row.playerId);
      if (info) blobs.push({ key: info.key, mass: row.mass });
    }
    this.metrics.sample(Date.now(), blobs);
    if (++this.leaderboardTicks % 10 === 0) {
      const alive = [];
      for (const row of m.rows) {
        const info = this.players.get(row.playerId);
        if (info?.lifeId != null) alive.push({ lifeId: info.lifeId, peak: row.peak, kills: row.kills });
      }
      try {
        this.store.touchLives(alive);
      } catch (e) {
        this.log("warn", `could not save progress of living blobs: ${e.message}`);
      }
    }
  }

  // ---- what the WebSocket layer needs ----------------------------------------------------------

  rosterFull() {
    return JSON.stringify({ type: "roster", full: true, players: [...this.roster.values()], removed: [] });
  }

  /**
   * The whole field as one snapshot, for a client that has just connected: the pellets that the
   * snapshots so far have added and not removed, and the newest cells. Null before the first
   * snapshot. Only the new client gets it; everyone else is on the stream of changes already.
   */
  snapshotFull() {
    const f = this.field;
    if (f.tick === null) return null;
    return JSON.stringify({ type: "snapshot", tick: f.tick, full: true, cells: f.cells, moving: f.moving, pAdd: [...f.pellets.values()], pDel: [] });
  }

  // Keeps the picture that snapshotFull() hands out: what a client would hold after every snapshot so far.
  _follow({ tick, full, cells, moving, pAdd, pDel }) {
    const f = this.field;
    if (full) f.pellets.clear();
    for (const p of pAdd) f.pellets.set(p[0], p);
    for (const id of pDel) f.pellets.delete(id);
    f.tick = tick;
    f.cells = cells;
    f.moving = moving;
  }

  // ---- the house bots, for the admin ------------------------------------------------------------

  _countBySlug() {
    const counts = new Map();
    for (const slot of this.slots.values()) counts.set(slot.slug, (counts.get(slot.slug) ?? 0) + 1);
    return counts;
  }

  /** The bots as counts, { hunter: 5 }, in the order of the examples. */
  currentMix() {
    const counts = this._countBySlug();
    const mix = {};
    for (const slug of this.catalog.keys()) if (counts.get(slug)) mix[slug] = counts.get(slug);
    return mix;
  }

  /** Every example, with how many bots of it are set and how many of those are in the arena now. */
  botSummary() {
    const counts = this._countBySlug();
    const alive = new Map();
    for (const slot of this.slots.values()) if (slot.playerId != null) alive.set(slot.slug, (alive.get(slot.slug) ?? 0) + 1);
    return {
      total: this.slots.size,
      max: this.maxBots,
      mix: [...this.catalog.values()].map((e) => ({ slug: e.slug, name: e.name, count: counts.get(e.slug) ?? 0, alive: alive.get(e.slug) ?? 0 })),
    };
  }

  /** Make the bots exactly `counts` ({ slug: count }; an example that is left out gets none), and keep that for next time. */
  setBotMix(counts) {
    const checked = checkMix(counts, [...this.catalog.keys()], this.maxBots);
    if (checked.error) throw new GameError(422, checked.error);
    for (const slug of this.catalog.keys()) this._setBotCount(slug, checked.mix[slug] ?? 0);
    this._saveMix();
    this._pumpBots();
    return this.botSummary();
  }

  /** Set how many bots run one example, and leave the rest as they are. */
  setBotCount(slug, count) {
    if (!this.catalog.has(slug)) throw new GameError(404, `"${slug}" is not an example. The examples are: ${[...this.catalog.keys()].join(", ")}.`);
    return this.setBotMix({ ...this.currentMix(), [slug]: count });
  }

  _setBotCount(slug, wanted) {
    const mine = [...this.slots.values()].filter((s) => s.slug === slug);
    for (let i = mine.length; i < wanted; i++) this._addSlot(this.catalog.get(slug));
    if (mine.length <= wanted) return;
    // Lose the bots that are not in the arena first, then the newest. A bot that is in the arena goes now.
    mine.sort((a, b) => Number(a.playerId != null || a.pending) - Number(b.playerId != null || b.pending) || b.id - a.id);
    for (const slot of mine.slice(0, mine.length - wanted)) {
      this.slots.delete(slot.id);
      if (slot.playerId != null && this.ready) this.worker.postMessage({ type: "kill", playerId: slot.playerId, cause: "removed" });
    }
  }

  _saveMix() {
    try {
      this.store.setSetting("bots", JSON.stringify(this.currentMix()));
    } catch (e) {
      this.log("warn", `could not save the bot mix: ${e.message}`);
    }
  }

  // ---- the dashboard -----------------------------------------------------------------------------

  /**
   * One row per strategy that has something to report, and one for every example, so that an
   * example with no bots yet can still be added. `windowMs` is how far back to look.
   */
  dashboard(windowMs) {
    const { rows: report, coverageSeconds } = this.metrics.report(Date.now(), windowMs);
    const configured = this._countBySlug();
    const keys = new Set(report.keys());
    for (const slug of this.catalog.keys()) keys.add(botKey(slug));

    const rows = [];
    for (const key of keys) {
      const label = this.labels.get(key);
      if (!label) continue;
      const r = report.get(key);
      const killer = r?.eatenBy ? this.labels.get(r.eatenBy.key) : null;
      rows.push({
        key,
        kind: label.kind,
        slug: label.slug ?? null,
        name: label.name,
        owner: label.owner,
        version: label.version,
        bots: label.kind === "house" ? (configured.get(label.slug) ?? 0) : null,
        alive: r?.alive ?? 0,
        massNow: r1(r?.massNow),
        bestNow: r1(r?.bestNow),
        avgMass: r1(r?.avgMass),
        sampleSeconds: Math.round(r?.blobSeconds ?? 0),
        peak: r1(r?.peak) || null,
        deaths: r?.deaths ?? 0,
        avgLife: r1(r?.avgLife),
        kills: r?.kills ?? 0,
        faults: r?.faults ?? 0,
        eatenBy: killer ? { name: killer.name, count: r.eatenBy.count } : null,
      });
    }
    rows.sort((a, b) => (b.avgMass ?? -1) - (a.avgMass ?? -1) || b.alive - a.alive || a.name.localeCompare(b.name));

    const inArena = [...this.players.values()];
    return {
      windowSeconds: Math.round(windowMs / 1000),
      coverageSeconds: Math.round(coverageSeconds),
      arena: {
        ready: this.ready,
        live: inArena.length,
        bots: inArena.filter((p) => p.bot).length,
        players: inArena.filter((p) => !p.bot).length,
        queued: this.queue.length,
        capacity: this.config.capacity,
        tickMs: this.stats?.tickMs ?? null,
      },
      bots: { total: this.slots.size, max: this.maxBots },
      rows,
    };
  }

  status() {
    return {
      ready: this.ready,
      live: this.players.size,
      bots: [...this.players.values()].filter((p) => p.bot).length,
      queued: this.queue.length,
      capacity: this.config.capacity,
      simulation: this.stats,
    };
  }
}
