// The main-thread side of the game: owns the simulation worker, decides who may spawn, keeps the
// roster, and writes lives to the database. HTTP and WebSocket code talk to this class.
import { EventEmitter } from "node:events";
import { randomInt } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "sim/worker.js");

const emptyField = () => ({ tick: null, cells: [], moving: [], pellets: new Map() });

export class GameError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export class GameHost extends EventEmitter {
  constructor({ store, config, botPlan = [], sandboxProcs = 2, log = () => {} }) {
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
    // one slot per house bot; a slot keeps its strategy for good, so the mix stays what it was started as
    this.slots = botPlan.slice(0, config.capacity).map((bot, index) => ({ index, bot, playerId: null, pending: false, nextAt: 0 }));
    this.timers = [];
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
    for (const slot of this.slots) Object.assign(slot, { playerId: null, pending: false, nextAt: 0 });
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
    } else if (spec.slot != null) {
      this.slots[spec.slot].playerId = m.playerId;
      this.slots[spec.slot].pending = false;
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
    if (spec.slot != null) this.slots[spec.slot].pending = false;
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
    if (info.bot) {
      const slot = info.slot != null ? this.slots[info.slot] : null;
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
    if (!this.ready || this.slots.length === 0) return;
    const now = Date.now();
    for (const slot of this.slots) {
      if (slot.playerId != null || slot.pending || now < slot.nextAt) continue;
      if (!this._hasRoom() || this.queue.length > 0) return;
      const { bot } = slot;
      slot.pending = true;
      this._dispatch({ accountId: null, owner: null, name: bot.name, bot: true, slot: slot.index, strategy: bot.strategy }).catch((e) => {
        slot.pending = false;
        slot.nextAt = Date.now() + 5000;
        this.log("warn", `house bot ${slot.index} did not start: ${e.message}`);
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
