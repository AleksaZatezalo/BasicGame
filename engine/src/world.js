import { mulberry32, hash32 } from "./rng.js";

const GRID = 300; // spatial hash bucket size for cell queries

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;

// Rule values that would make the game meaningless are refused up front, with the name of the culprit.
function checkRules(cfg) {
  const bad = (name, why) => {
    throw new RangeError(`config.${name} ${why}`);
  };
  const atLeastZero = (name, value) => {
    if (!Number.isFinite(value) || value < 0) bad(name, `must be a number of at least 0, got ${value}`);
  };
  atLeastZero("giftCost", cfg.giftCost);
  atLeastZero("giftBenefit", cfg.giftBenefit);
  atLeastZero("giftCooldown", cfg.giftCooldown);
  atLeastZero("eject.pelletMass", cfg.eject.pelletMass);
  if (cfg.eject.pelletMass > cfg.giftCost) {
    bad("eject.pelletMass", `must not exceed giftCost (${cfg.giftCost}): a blob that feeds itself must never gain mass`);
  }
}

/**
 * The whole game state and its rules. Pure and deterministic: no I/O, no clocks, no Math.random.
 * The host (server) decides when strategies are called and feeds their actions in with applyAction().
 */
export class World {
  constructor(config, { seed = 1 } = {}) {
    checkRules(config);
    this.cfg = config;
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed);
    this.tick = 0;
    this.dt = 1 / config.tickRate;

    this.players = new Map(); // live players, by id
    this.cells = new Map(); // live cells, by id
    this.nextPlayerId = 1;
    this.nextCellId = 1;
    this.nextPelletId = 1;

    const n = config.world.patches;
    this.patchW = config.world.width / n;
    this.patchH = config.world.height / n;
    this.patches = Array.from({ length: n * n }, () => ({ pellets: new Map(), food: 0, acc: 0 }));
    this.moving = new Map(); // ejected pellets still in flight
    this.journal = { added: [], removed: [] }; // static pellet changes since the last snapshot

    this.lifecycle = []; // spawned / died records for the host
    this.tickEvents = [];
    this.onEvent = null; // optional hook for tools and tests: called with every event as it happens

    this.gridW = Math.ceil(config.world.width / GRID);
    this.gridH = Math.ceil(config.world.height / GRID);
    this.grid = Array.from({ length: this.gridW * this.gridH }, () => []);
    this.gridDirty = true;
    this.maxRadius = 0;

    this._seedFood();
  }

  // ---- small helpers -------------------------------------------------------------------------

  radius(mass) {
    return this.cfg.cell.radiusFactor * Math.sqrt(mass);
  }

  speed(mass) {
    return this.cfg.cell.speedFactor / Math.sqrt(mass);
  }

  ticks(seconds) {
    return Math.round(seconds * this.cfg.tickRate);
  }

  get size() {
    return this.players.size;
  }

  publicId(playerId) {
    return hash32(this.seed ^ 0x9e3779b9, playerId).toString(36).padStart(7, "0");
  }

  callSeed(playerId, n) {
    return hash32(hash32(this.seed, playerId), n);
  }

  mass(player) {
    let m = 0;
    for (const c of player.cells) m += c.mass;
    return m;
  }

  centroid(player) {
    let m = 0;
    let x = 0;
    let y = 0;
    for (const c of player.cells) {
      m += c.mass;
      x += c.x * c.mass;
      y += c.y * c.mass;
    }
    return m > 0 ? { x: x / m, y: y / m } : { x: 0, y: 0 };
  }

  // ---- food ----------------------------------------------------------------------------------

  _patchIndex(x, y) {
    const n = this.cfg.world.patches;
    const px = clamp(Math.floor(x / this.patchW), 0, n - 1);
    const py = clamp(Math.floor(y / this.patchH), 0, n - 1);
    return py * n + px;
  }

  _addPellet(x, y, mass, owner = 0, vx = 0, vy = 0, flight = 0) {
    const p = {
      id: this.nextPelletId++,
      x,
      y,
      mass,
      owner, // 0 = ordinary food, otherwise the player id that ejected it
      vx,
      vy,
      t: flight,
      patch: this._patchIndex(x, y),
      food: owner === 0,
      moving: flight > 0,
      dead: false,
    };
    const patch = this.patches[p.patch];
    patch.pellets.set(p.id, p);
    if (p.food) patch.food++;
    if (p.moving) this.moving.set(p.id, p);
    else this.journal.added.push(p);
    return p;
  }

  _removePellet(p) {
    p.dead = true;
    const patch = this.patches[p.patch];
    patch.pellets.delete(p.id);
    if (p.food) patch.food--;
    if (p.moving) this.moving.delete(p.id); // viewers never heard of it
    else this.journal.removed.push(p.id);
  }

  _spawnFoodIn(index) {
    const n = this.cfg.world.patches;
    const px = index % n;
    const py = Math.floor(index / n);
    const x = (px + this.rng()) * this.patchW;
    const y = (py + this.rng()) * this.patchH;
    this._addPellet(x, y, this.cfg.food.pelletMass);
  }

  _seedFood() {
    const count = Math.floor(this.cfg.food.patchCapacity * this.cfg.food.initialFill);
    for (let i = 0; i < this.patches.length; i++) {
      for (let k = 0; k < count; k++) this._spawnFoodIn(i);
    }
    this.journal.added.length = 0; // the first full snapshot carries them
  }

  // Logistic regrowth with stock: empty patches regrow slowly (seed only), half-full ones fastest.
  _regrowFood() {
    const { patchCapacity: K, regrowthRate: r, seedRate } = this.cfg.food;
    for (let i = 0; i < this.patches.length; i++) {
      const patch = this.patches[i];
      const N = patch.food;
      if (N >= K) {
        patch.acc = 0;
        continue;
      }
      patch.acc += (seedRate + r * N * (1 - N / K)) * this.dt;
      while (patch.acc >= 1 && patch.food < K) {
        patch.acc -= 1;
        this._spawnFoodIn(i);
      }
    }
  }

  // ---- players and cells ---------------------------------------------------------------------

  _addCell(player, x, y, mass) {
    const cell = {
      id: this.nextCellId++,
      player,
      x,
      y,
      px: x,
      py: y,
      vx: 0,
      vy: 0,
      mass,
      bvx: 0, // launch burst velocity, decays linearly to zero
      bvy: 0,
      bt: 0,
      mergeAt: 0,
      dead: false,
    };
    player.cells.push(cell);
    this.cells.set(cell.id, cell);
    this.gridDirty = true;
    return cell;
  }

  _removeCell(cell) {
    cell.dead = true;
    this.cells.delete(cell.id);
    const arr = cell.player.cells;
    const i = arr.indexOf(cell);
    if (i >= 0) arr.splice(i, 1);
    this.gridDirty = true;
  }

  _spawnPoint() {
    const { margin } = this.cfg.spawn;
    const { width, height } = this.cfg.world;
    let best = { x: width / 2, y: height / 2 };
    let bestScore = -Infinity;
    for (let i = 0; i < 12; i++) {
      const x = margin + this.rng() * (width - 2 * margin);
      const y = margin + this.rng() * (height - 2 * margin);
      let score = Infinity;
      for (const c of this.cells.values()) {
        const d = Math.hypot(c.x - x, c.y - y) - this.radius(c.mass);
        if (d < score) score = d;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
    return best;
  }

  addPlayer({ name, owner = null, bot = false, meta = null, x, y, mass } = {}) {
    const cfg = this.cfg;
    const id = this.nextPlayerId++;
    const player = {
      id,
      name,
      owner,
      bot,
      meta,
      cells: [],
      move: null,
      moveCos: 0,
      moveSin: 0,
      pendingSplit: null,
      pendingEject: null,
      spawnTick: this.tick,
      protectedUntil: this.tick + this.ticks(cfg.spawn.protectionSeconds),
      kills: 0,
      peakMass: 0,
      lastMass: 0,
      splitReady: 0,
      ejectReady: 0,
      trace: [],
      inbox: [],
      dead: false,
    };
    const spot = x !== undefined && y !== undefined ? { x, y } : this._spawnPoint();
    this._addCell(player, spot.x, spot.y, mass ?? cfg.spawn.mass);
    player.peakMass = player.lastMass = this.mass(player);
    this.players.set(id, player);
    this.lifecycle.push({ type: "spawned", playerId: id, tick: this.tick });
    return player;
  }

  removePlayer(playerId, cause = "removed") {
    const player = this.players.get(playerId);
    if (!player) return;
    for (const cell of [...player.cells]) this._removeCell(cell);
    this._kill(player, cause, 0);
  }

  _kill(player, cause, killerId) {
    player.dead = true;
    this.players.delete(player.id);
    this.lifecycle.push({
      type: "died",
      playerId: player.id,
      cause,
      killerId,
      tick: this.tick,
      stats: this.stats(player),
    });
  }

  stats(player) {
    return {
      peakMass: player.peakMass,
      kills: player.kills,
      finalMass: player.lastMass,
      ageSeconds: (this.tick - player.spawnTick) * this.dt,
      trace: player.trace.slice(),
    };
  }

  drainLifecycle() {
    const out = this.lifecycle;
    this.lifecycle = [];
    return out;
  }

  rosterEntry(player) {
    return { id: player.id, name: player.name, owner: player.owner, bot: player.bot };
  }

  // ---- actions -------------------------------------------------------------------------------

  /**
   * action: { move?: angle, split?: angle, eject?: angle }. A missing `move` means stop.
   * Pass null/undefined to leave the player's last move untouched.
   */
  applyAction(playerId, action) {
    const p = this.players.get(playerId);
    if (!p || action == null || typeof action !== "object") return;
    if (Number.isFinite(action.move)) {
      p.move = action.move;
      p.moveCos = Math.cos(action.move);
      p.moveSin = Math.sin(action.move);
    } else {
      p.move = null;
    }
    p.pendingSplit = Number.isFinite(action.split) ? action.split : null;
    p.pendingEject = Number.isFinite(action.eject) ? action.eject : null;
  }

  _emit(ev) {
    this.tickEvents.push(ev);
    if (this.onEvent) this.onEvent(ev);
  }

  _applyPending() {
    for (const p of this.players.values()) {
      if (p.pendingSplit !== null) {
        this._split(p, p.pendingSplit);
        p.pendingSplit = null;
      }
      if (p.pendingEject !== null) {
        this._eject(p, p.pendingEject);
        p.pendingEject = null;
      }
    }
  }

  _split(p, angle) {
    if (this.tick < p.splitReady) return;
    const cfg = this.cfg.split;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const origin = this.centroid(p);
    let did = false;
    for (const cell of [...p.cells]) {
      if (p.cells.length >= this.cfg.cell.maxCells) break;
      if (cell.mass < cfg.minMass) continue;
      const half = cell.mass / 2;
      cell.mass = half;
      const r = this.radius(half);
      const child = this._addCell(p, cell.x + cos * r, cell.y + sin * r, half);
      const burst = this.speed(half) * cfg.burstSpeedMultiplier;
      child.bvx = cos * burst;
      child.bvy = sin * burst;
      child.bt = cfg.burstSeconds;
      const mergeAt = this.tick + this.ticks(cfg.recombineSeconds);
      cell.mergeAt = mergeAt;
      child.mergeAt = mergeAt;
      did = true;
    }
    if (did) {
      p.splitReady = this.tick + this.ticks(cfg.cooldownSeconds);
      this._emit({ type: "split", owner: p.id, x: origin.x, y: origin.y, angle });
    }
  }

  // An ejected pellet is a gift: the cell pays giftCost, and the pellet is worth giftBenefit to any other
  // player that absorbs it (see _resolveEating). One eject per player per giftCooldown, so that two
  // players handing each other gifts can't mint mass faster than (giftBenefit - giftCost) per cooldown.
  _eject(p, angle) {
    if (this.tick < p.ejectReady) return;
    const cfg = this.cfg.eject;
    const { giftCost, giftBenefit, giftCooldown } = this.cfg;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const origin = this.centroid(p);
    let did = false;
    for (const cell of p.cells) {
      if (cell.mass < cfg.minMass) continue;
      cell.mass -= giftCost;
      const r = this.radius(cell.mass) + 4;
      this._addPellet(
        cell.x + cos * r,
        cell.y + sin * r,
        giftBenefit,
        p.id,
        cos * cfg.speed,
        sin * cfg.speed,
        cfg.travelSeconds,
      );
      did = true;
    }
    if (did) {
      p.ejectReady = this.tick + this.ticks(Math.max(cfg.cooldownSeconds, giftCooldown));
      this._emit({ type: "eject", owner: p.id, x: origin.x, y: origin.y, angle });
    }
  }

  // ---- movement ------------------------------------------------------------------------------

  // Once two or more of a player's cells have served their recombine timer, the smaller ones
  // drift toward the largest of them. Without this, cells that all steer the same way never meet.
  _mergeAnchor(p) {
    let best = null;
    let ready = 0;
    for (const c of p.cells) {
      if (this.tick < c.mergeAt) continue;
      ready++;
      if (!best || c.mass > best.mass) best = c;
    }
    return ready >= 2 ? best : null;
  }

  _moveCells() {
    const { width: W, height: H } = this.cfg.world;
    const dt = this.dt;
    const burstT = this.cfg.split.burstSeconds;
    const drift = this.cfg.split.mergeDrift;
    for (const p of this.players.values()) {
      const anchor = p.cells.length > 1 ? this._mergeAnchor(p) : null;
      for (const cell of p.cells) {
        const s = this.speed(cell.mass);
        let vx = 0;
        let vy = 0;
        if (p.move !== null) {
          vx = p.moveCos * s;
          vy = p.moveSin * s;
        }
        if (anchor && cell !== anchor && this.tick >= cell.mergeAt) {
          const dx = anchor.x - cell.x;
          const dy = anchor.y - cell.y;
          const d = Math.hypot(dx, dy);
          if (d > 1e-6) {
            vx += (dx / d) * s * drift;
            vy += (dy / d) * s * drift;
          }
        }
        if (cell.bt > 0) {
          const f = cell.bt / burstT;
          vx += cell.bvx * f;
          vy += cell.bvy * f;
          cell.bt = Math.max(0, cell.bt - dt);
        }
        cell.px = cell.x;
        cell.py = cell.y;
        const r = this.radius(cell.mass);
        cell.x = clamp(cell.x + vx * dt, r, W - r);
        cell.y = clamp(cell.y + vy * dt, r, H - r);
        cell.vx = (cell.x - cell.px) / dt;
        cell.vy = (cell.y - cell.py) / dt;
      }
    }
    this.gridDirty = true;
  }

  _movePellets() {
    const { width: W, height: H } = this.cfg.world;
    const travel = this.cfg.eject.travelSeconds;
    const dt = this.dt;
    for (const p of this.moving.values()) {
      const f = p.t / travel;
      p.x = clamp(p.x + p.vx * f * dt, 0, W);
      p.y = clamp(p.y + p.vy * f * dt, 0, H);
      p.t -= dt;
      const idx = this._patchIndex(p.x, p.y);
      if (idx !== p.patch) {
        this.patches[p.patch].pellets.delete(p.id);
        p.patch = idx;
        this.patches[idx].pellets.set(p.id, p);
      }
      if (p.t <= 0) {
        p.moving = false;
        this.moving.delete(p.id);
        this.journal.added.push(p);
      }
    }
  }

  // A player's own cells push apart until they can recombine; then any contact merges them.
  _separateAndMerge() {
    const { width: W, height: H } = this.cfg.world;
    for (const p of this.players.values()) {
      if (p.cells.length < 2) continue;
      let merged = true;
      while (merged) {
        merged = false;
        const cs = p.cells;
        outer: for (let i = 0; i < cs.length; i++) {
          for (let j = i + 1; j < cs.length; j++) {
            const a = cs[i];
            const b = cs[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.hypot(dx, dy);
            const ra = this.radius(a.mass);
            const rb = this.radius(b.mass);
            const ready = this.tick >= a.mergeAt && this.tick >= b.mergeAt;
            if (ready) {
              if (d < (ra + rb) * 1.05) {
                const big = a.mass >= b.mass ? a : b;
                const small = big === a ? b : a;
                const total = a.mass + b.mass;
                big.x = (a.x * a.mass + b.x * b.mass) / total;
                big.y = (a.y * a.mass + b.y * b.mass) / total;
                big.mass = total;
                this._removeCell(small);
                merged = true;
                break outer;
              }
            } else if (d < ra + rb) {
              const overlap = ra + rb - d;
              const ux = d > 1e-6 ? dx / d : 1;
              const uy = d > 1e-6 ? dy / d : 0;
              const sum = a.mass + b.mass;
              a.x = clamp(a.x - (ux * overlap * b.mass) / sum, ra, W - ra);
              a.y = clamp(a.y - (uy * overlap * b.mass) / sum, ra, H - ra);
              b.x = clamp(b.x + (ux * overlap * a.mass) / sum, rb, W - rb);
              b.y = clamp(b.y + (uy * overlap * a.mass) / sum, rb, H - rb);
            }
          }
        }
      }
    }
    this.gridDirty = true;
  }

  // ---- spatial queries -----------------------------------------------------------------------

  _ensureGrid() {
    if (!this.gridDirty) return;
    for (const bucket of this.grid) bucket.length = 0;
    let maxR = 0;
    for (const cell of this.cells.values()) {
      const gx = clamp(Math.floor(cell.x / GRID), 0, this.gridW - 1);
      const gy = clamp(Math.floor(cell.y / GRID), 0, this.gridH - 1);
      this.grid[gy * this.gridW + gx].push(cell);
      const r = this.radius(cell.mass);
      if (r > maxR) maxR = r;
    }
    this.maxRadius = maxR;
    this.gridDirty = false;
  }

  _forCellsNear(x, y, r, fn) {
    const gx0 = clamp(Math.floor((x - r) / GRID), 0, this.gridW - 1);
    const gx1 = clamp(Math.floor((x + r) / GRID), 0, this.gridW - 1);
    const gy0 = clamp(Math.floor((y - r) / GRID), 0, this.gridH - 1);
    const gy1 = clamp(Math.floor((y + r) / GRID), 0, this.gridH - 1);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        for (const cell of this.grid[gy * this.gridW + gx]) {
          if (!cell.dead) fn(cell);
        }
      }
    }
  }

  _forPelletsNear(x, y, r, fn) {
    const n = this.cfg.world.patches;
    const px0 = clamp(Math.floor((x - r) / this.patchW), 0, n - 1);
    const px1 = clamp(Math.floor((x + r) / this.patchW), 0, n - 1);
    const py0 = clamp(Math.floor((y - r) / this.patchH), 0, n - 1);
    const py1 = clamp(Math.floor((y + r) / this.patchH), 0, n - 1);
    const r2 = r * r;
    for (let py = py0; py <= py1; py++) {
      for (let px = px0; px <= px1; px++) {
        const patch = this.patches[py * n + px];
        if (patch.pellets.size === 0) continue;
        for (const p of patch.pellets.values()) {
          const dx = p.x - x;
          const dy = p.y - y;
          if (dx * dx + dy * dy <= r2) fn(p);
        }
      }
    }
  }

  // ---- eating --------------------------------------------------------------------------------

  _resolveEating() {
    this._ensureGrid();
    const ratio = this.cfg.eat.massRatio;
    const order = [...this.cells.values()].sort((a, b) => b.mass - a.mass || a.id - b.id);
    for (const a of order) {
      if (a.dead) continue;
      const pa = a.player;

      const absorbed = [];
      this._forPelletsNear(a.x, a.y, this.radius(a.mass), (p) => absorbed.push(p));
      for (const p of absorbed) {
        if (p.dead) continue;
        let gain = p.mass;
        if (p.owner === pa.id) {
          gain = this.cfg.eject.pelletMass; // taking your own pellet back returns less than the gift cost
        } else if (p.owner !== 0) {
          this._emit({ type: "absorbed", owner: p.owner, by: pa.id, x: p.x, y: p.y, mass: gain });
        }
        a.mass += gain;
        this._removePellet(p);
      }

      if (this.tick < pa.protectedUntil) continue; // protected blobs neither eat nor get eaten by blobs
      this._forCellsNear(a.x, a.y, this.radius(a.mass), (b) => {
        if (b === a || b.dead || b.player === pa) return;
        if (this.tick < b.player.protectedUntil) return;
        if (a.mass < b.mass * ratio) return;
        if (Math.hypot(b.x - a.x, b.y - a.y) >= this.radius(a.mass)) return;
        this._eatCell(a, b);
      });
    }

    // Eating and merging grow cells, and a bigger radius can push one past a wall.
    const { width: W, height: H } = this.cfg.world;
    for (const cell of this.cells.values()) {
      const r = this.radius(cell.mass);
      cell.x = clamp(cell.x, r, W - r);
      cell.y = clamp(cell.y, r, H - r);
    }
  }

  _eatCell(a, b) {
    const victim = b.player;
    a.mass += b.mass;
    this._emit({ type: "eaten", owner: victim.id, by: a.player.id, x: b.x, y: b.y });
    this._removeCell(b);
    if (victim.cells.length === 0) {
      a.player.kills++;
      this._kill(victim, "eaten", a.player.id);
    }
  }

  // ---- upkeep and bookkeeping ----------------------------------------------------------------

  _upkeep() {
    const { coefficient, exponent } = this.cfg.upkeep;
    const min = this.cfg.cell.minMass;
    for (const p of this.players.values()) {
      const M = this.mass(p);
      if (M <= 0) continue;
      const loss = coefficient * Math.pow(M, exponent) * this.dt;
      for (const cell of p.cells) {
        const next = cell.mass - (loss * cell.mass) / M;
        cell.mass = next < min ? Math.min(cell.mass, min) : next;
      }
    }
  }

  _distributeEvents() {
    if (this.tickEvents.length === 0) return;
    const max = this.cfg.record.maxEvents;
    const { base, perRadius } = this.cfg.vision;
    for (const p of this.players.values()) {
      for (const ev of this.tickEvents) {
        let visible = ev.owner === p.id || ev.by === p.id;
        if (!visible) {
          for (const cell of p.cells) {
            const v = base + perRadius * this.radius(cell.mass);
            const dx = ev.x - cell.x;
            const dy = ev.y - cell.y;
            if (dx * dx + dy * dy <= v * v) {
              visible = true;
              break;
            }
          }
        }
        if (visible) p.inbox.push(ev);
      }
      if (p.inbox.length > max) p.inbox.splice(0, p.inbox.length - max);
    }
    this.tickEvents = [];
  }

  _recordStats() {
    const rec = this.cfg.record;
    const every = Math.max(1, Math.round(rec.traceEverySeconds * this.cfg.tickRate));
    const maxTrace = Math.max(1, Math.round(rec.traceSeconds / rec.traceEverySeconds));
    for (const p of this.players.values()) {
      const m = this.mass(p);
      p.lastMass = m;
      if (m > p.peakMass) p.peakMass = m;
      const age = this.tick - p.spawnTick;
      if (age % every === 0) {
        const c = this.centroid(p);
        p.trace.push([r1(age * this.dt), Math.round(c.x), Math.round(c.y), r1(m)]);
        if (p.trace.length > maxTrace) p.trace.shift();
      }
    }
  }

  /** Advance the world by one tick. */
  step() {
    this._applyPending();
    this._moveCells();
    this._movePellets();
    this._separateAndMerge();
    this._resolveEating();
    this._regrowFood();
    this._upkeep();
    this._recordStats();
    this._distributeEvents();
    this.gridDirty = true; // masses changed, so views must see fresh radii
    this.tick++;
  }

  // ---- views for strategies ------------------------------------------------------------------

  /** The observation handed to a strategy. Draining: it empties the player's event inbox. */
  buildView(playerId) {
    const p = this.players.get(playerId);
    if (!p) return null;
    this._ensureGrid();
    const { vision } = this.cfg;
    const c = this.centroid(p);

    const seen = new Map();
    const pellets = new Map();
    for (const cell of p.cells) {
      const V = vision.base + vision.perRadius * this.radius(cell.mass);
      this._forCellsNear(cell.x, cell.y, V + this.maxRadius, (o) => {
        if (o.player === p || seen.has(o.id)) return;
        if (Math.hypot(o.x - cell.x, o.y - cell.y) - this.radius(o.mass) <= V) seen.set(o.id, o);
      });
      this._forPelletsNear(cell.x, cell.y, V, (pel) => {
        if (!pellets.has(pel.id)) pellets.set(pel.id, pel);
      });
    }

    const dist2 = (o) => (o.x - c.x) * (o.x - c.x) + (o.y - c.y) * (o.y - c.y);
    const blobs = [...seen.values()]
      .map((o) => ({ o, d: dist2(o) }))
      .sort((a, b) => a.d - b.d || a.o.id - b.o.id)
      .slice(0, vision.maxBlobs)
      .map(({ o }) => ({
        owner: this.publicId(o.player.id),
        x: r1(o.x),
        y: r1(o.y),
        mass: r1(o.mass),
        vx: r1(o.vx),
        vy: r1(o.vy),
      }));
    const food = [...pellets.values()]
      .map((o) => ({ o, d: dist2(o) }))
      .sort((a, b) => a.d - b.d || a.o.id - b.o.id)
      .slice(0, vision.maxFood)
      .map(({ o }) => ({ x: r1(o.x), y: r1(o.y), mass: o.mass }));

    const events = p.inbox.map((ev) => {
      const out = { type: ev.type, owner: this.publicId(ev.owner) };
      if (ev.by !== undefined) out.by = this.publicId(ev.by);
      out.x = r1(ev.x);
      out.y = r1(ev.y);
      if (ev.angle !== undefined) out.angle = r3(ev.angle);
      if (ev.mass !== undefined) out.mass = ev.mass;
      return out;
    });
    p.inbox = [];

    return {
      t: r1((this.tick - p.spawnTick) * this.dt),
      world: { width: this.cfg.world.width, height: this.cfg.world.height },
      me: {
        id: this.publicId(p.id),
        x: r1(c.x),
        y: r1(c.y),
        mass: r1(this.mass(p)),
        cells: p.cells.map((cell) => ({
          id: cell.id,
          x: r1(cell.x),
          y: r1(cell.y),
          mass: r1(cell.mass),
          vx: r1(cell.vx),
          vy: r1(cell.vy),
        })),
      },
      blobs,
      food,
      events,
    };
  }

  // ---- views for watchers --------------------------------------------------------------------

  /**
   * Live-field snapshot. `full` lists every static pellet; otherwise only the pellets added or
   * removed since the previous snapshot() call.
   */
  snapshot({ full = false } = {}) {
    const cells = [];
    for (const c of this.cells.values()) {
      cells.push([c.id, c.player.id, Math.round(c.x), Math.round(c.y), Math.round(c.mass)]);
    }
    const moving = [];
    for (const p of this.moving.values()) moving.push([Math.round(p.x), Math.round(p.y), p.mass]);

    let pAdd;
    let pDel;
    if (full) {
      pAdd = [];
      for (const patch of this.patches) {
        for (const p of patch.pellets.values()) {
          if (!p.moving) pAdd.push([p.id, Math.round(p.x), Math.round(p.y), p.mass]);
        }
      }
      pDel = [];
    } else {
      pAdd = [];
      for (const p of this.journal.added) {
        if (!p.dead && !p.moving) pAdd.push([p.id, Math.round(p.x), Math.round(p.y), p.mass]);
      }
      pDel = this.journal.removed;
    }
    this.journal = { added: [], removed: [] };
    return { tick: this.tick, full, cells, moving, pAdd, pDel };
  }

  leaderboard() {
    const rows = [];
    for (const p of this.players.values()) {
      rows.push({
        playerId: p.id,
        name: p.name,
        owner: p.owner,
        bot: p.bot,
        mass: this.mass(p),
        age: (this.tick - p.spawnTick) * this.dt,
        kills: p.kills,
      });
    }
    rows.sort((a, b) => b.mass - a.mass || a.playerId - b.playerId);
    rows.forEach((row, i) => {
      row.rank = i + 1;
    });
    return rows;
  }
}
