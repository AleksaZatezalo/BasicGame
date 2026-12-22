import { mulberry32, hash32 } from "./rng.js";

const GRID = 300; // spatial hash bucket size for cell queries
const PATCH_SLACK = 1e-6; // distances to a patch are shortened by this much, so rounding can never hide a pellet in it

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
  if (!(cfg.killerGain >= 0 && cfg.killerGain <= 1)) bad("killerGain", `must be a number from 0 to 1, got ${cfg.killerGain}`);
  if (!(cfg.meanPartnershipSeconds > 0)) bad("meanPartnershipSeconds", `must be a number above 0, or Infinity for never, got ${cfg.meanPartnershipSeconds}`);
}

const PUB_SALT = 0x9e3779b9; // opaque ids are hashes of the seed and the player's id
const SEPARATION_SALT = 0x5e9a7a7e; // the separation clocks and destinations have streams of their own
const pubText = (n) => n.toString(36).padStart(7, "0");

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
    this.livePubs = new Set(); // the opaque ids in use, so that no two live players ever share one
    this.pubCounter = 0; // where fresh ids come from after a separation
    this.separating = Number.isFinite(config.meanPartnershipSeconds);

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

  /** The id strategies see for a player: its current one while it lives (it changes on separation), else its first. */
  publicId(playerId) {
    return this.players.get(playerId)?.pub ?? pubText(hash32(this.seed ^ PUB_SALT, playerId));
  }

  // An id is a hash of the seed and a number: the player's own id at first, a fresh number after a
  // separation. If it is taken (a one-in-four-billion chance per pair) the next fresh number is used.
  _newPub(key) {
    let pub = pubText(hash32(this.seed ^ PUB_SALT, key));
    while (this.livePubs.has(pub)) pub = pubText(hash32(this.seed ^ PUB_SALT, 0x80000000 + this.pubCounter++));
    return pub;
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

  _addPellet(x, y, mass, owner = 0, vx = 0, vy = 0, flight = 0, ownerPub = null) {
    const p = {
      id: this.nextPelletId++,
      x,
      y,
      mass,
      owner, // 0 = ordinary food, otherwise the player id that ejected it
      ownerPub, // and the id it had then: a gift is signed with the giver's id as the receiver knew it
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
    return this._freePoint(this.rng, null);
  }

  // The most open of a dozen random spots: the one furthest from the edge of the nearest cell, ignoring
  // the cells of `except` (a player that is moving house must not count itself).
  _freePoint(rng, except) {
    const { margin } = this.cfg.spawn;
    const { width, height } = this.cfg.world;
    let best = { x: width / 2, y: height / 2 };
    let bestScore = -Infinity;
    for (let i = 0; i < 12; i++) {
      const x = margin + rng() * (width - 2 * margin);
      const y = margin + rng() * (height - 2 * margin);
      let score = Infinity;
      for (const c of this.cells.values()) {
        if (c.player === except) continue;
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
      pub: this._newPub(id), // the id other players know it by
      spare: null, // owner ids it will not eat, a standing order (see applyAction)
      sepRng: null,
      separateAt: Infinity, // the tick of its next separation
      cells: [],
      move: null,
      moveCos: 0,
      moveSin: 0,
      pendingSplit: null,
      pendingEject: null,
      spawnTick: this.tick,
      protectedUntil: this.tick + this.ticks(cfg.spawn.protectionSeconds),
      kills: 0,
      income: { food: 0, gift: 0, own: 0, kill: 0 }, // mass gained, by where it came from (not counting what upkeep took)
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
    this.livePubs.add(player.pub);
    if (this.separating) {
      player.sepRng = mulberry32(hash32(this.seed ^ SEPARATION_SALT, id));
      this._scheduleSeparation(player);
    }
    this.lifecycle.push({ type: "spawned", playerId: id, tick: this.tick, pub: player.pub });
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
    this.livePubs.delete(player.pub);
    this.lifecycle.push({
      type: "died",
      playerId: player.id,
      pub: player.pub,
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
   * action: { move?: angle, split?: angle, eject?: angle, spare?: [owner id, ...] }. A missing `move` means
   * stop, and a missing `spare` means spare nobody; both stay in effect until the next call. `spare` names
   * players by the ids they have in the views (only the first vision.maxBlobs count): this player's cells
   * will not eat a cell of any of them. Pass null/undefined to leave the last move and spare list as they were.
   */
  applyAction(playerId, action) {
    const p = this.players.get(playerId);
    if (!p || action == null || typeof action !== "object") return;
    p.spare = this._spareSet(action.spare);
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

  _spareSet(list) {
    if (!Array.isArray(list)) return null;
    let set = null;
    const n = Math.min(list.length, this.cfg.vision.maxBlobs);
    for (let i = 0; i < n; i++) if (typeof list[i] === "string") (set ??= new Set()).add(list[i]);
    return set;
  }

  // Events are stamped with the ids that the players involved have now: a later separation must not
  // let anyone link the old id to the new one by reading an old event.
  _emit(ev) {
    if (ev.ownerPub === undefined) ev.ownerPub = this.publicId(ev.owner);
    if (ev.by !== undefined && ev.byPub === undefined) ev.byPub = this.publicId(ev.by);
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
        p.pub,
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
          pa.income.own += gain;
        } else if (p.owner !== 0) {
          this._emit({ type: "absorbed", owner: p.owner, ownerPub: p.ownerPub, by: pa.id, x: p.x, y: p.y, mass: gain });
          pa.income.gift += gain;
        } else {
          pa.income.food += gain;
        }
        a.mass += gain;
        this._removePellet(p);
      }

      if (this.tick < pa.protectedUntil) continue; // protected blobs neither eat nor get eaten by blobs
      const spare = pa.spare;
      this._forCellsNear(a.x, a.y, this.radius(a.mass), (b) => {
        if (b === a || b.dead || b.player === pa) return;
        if (this.tick < b.player.protectedUntil) return;
        if (a.mass < b.mass * ratio) return;
        if (Math.hypot(b.x - a.x, b.y - a.y) >= this.radius(a.mass)) return;
        if (spare !== null && spare.has(b.player.pub)) return;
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

  // The eaten cell is always gone. The eater gets killerGain of its mass; the rest vanishes. (Merging a
  // player's own cells is not eating, and always keeps all of the mass.)
  _eatCell(a, b) {
    const victim = b.player;
    const gain = b.mass * this.cfg.killerGain;
    a.mass += gain;
    a.player.income.kill += gain;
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

  // ---- separation ----------------------------------------------------------------------------

  _scheduleSeparation(p) {
    const wait = -this.cfg.meanPartnershipSeconds * Math.log(1 - p.sepRng()); // exponential, so the chance of
    p.separateAt = this.tick + Math.max(1, Math.round(wait * this.cfg.tickRate)); // parting never depends on the past
  }

  // Partnerships end by chance. Each player separates after an exponentially distributed wait with mean
  // meanPartnershipSeconds: it moves to a free spot and gets a new opaque id, and keeps its mass. Whoever
  // knew it now sees a stranger, and it is somewhere else. Each player's clock and destinations come from a
  // stream of its own, so one player's schedule never depends on what the others do.
  _separate() {
    for (const p of this.players.values()) {
      if (this.tick < p.separateAt) continue;
      const from = this.centroid(p);
      const to = this._freePoint(p.sepRng, p);
      const { width: W, height: H } = this.cfg.world;
      for (const cell of p.cells) {
        const r = this.radius(cell.mass);
        cell.x = clamp(cell.x + to.x - from.x, r, W - r);
        cell.y = clamp(cell.y + to.y - from.y, r, H - r);
      }
      const was = p.pub;
      p.pub = this._newPub(0x80000000 + this.pubCounter++); // while the old one is still taken, so the two differ
      this.livePubs.delete(was);
      this.livePubs.add(p.pub);
      this.gridDirty = true;
      this.lifecycle.push({ type: "separated", playerId: p.id, tick: this.tick, was, pub: p.pub, from, to: this.centroid(p) });
      this._scheduleSeparation(p);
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
    if (this.separating) this._separate();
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
    const { blobs, food } = p.cells.length === 1 ? this._observeOne(p, c) : this._observeMany(p, c);

    const events = p.inbox.map((ev) => {
      // Events that involve the viewer name it by its id now, which is the only one it knows.
      const out = { type: ev.type, owner: ev.owner === p.id ? p.pub : ev.ownerPub };
      if (ev.by !== undefined) out.by = ev.by === p.id ? p.pub : ev.byPub;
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
        id: p.pub,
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

  // What a player sees: the cells and pellets within the vision of any of its cells, the nearest first
  // (nearest to the centre of mass, the lower id first among equals), at most maxBlobs and maxFood of them.
  // _observeMany is the definition. _observeOne gives exactly the same answer for a player with one cell, much
  // faster, which matters to anything that builds thousands of views a second; a test holds them to it.
  _observeMany(p, c) {
    const { vision } = this.cfg;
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
        owner: o.player.pub,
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
    return { blobs, food };
  }

  _observeOne(p, c) {
    const { vision } = this.cfg;
    const cell = p.cells[0];
    const V = vision.base + vision.perRadius * this.radius(cell.mass);

    const near = [];
    this._forCellsNear(cell.x, cell.y, V + this.maxRadius, (o) => {
      if (o.player === p) return; // a cell is in one bucket only, so nothing is seen twice
      if (Math.hypot(o.x - cell.x, o.y - cell.y) - this.radius(o.mass) <= V) near.push(o);
    });
    const dist2 = (o) => (o.x - c.x) * (o.x - c.x) + (o.y - c.y) * (o.y - c.y);
    const blobs = near
      .map((o) => ({ o, d: dist2(o) }))
      .sort((a, b) => a.d - b.d || a.o.id - b.o.id)
      .slice(0, vision.maxBlobs)
      .map(({ o }) => ({
        owner: o.player.pub,
        x: r1(o.x),
        y: r1(o.y),
        mass: r1(o.mass),
        vx: r1(o.vx),
        vy: r1(o.vy),
      }));

    // The nearest maxFood pellets, kept in order as they are found, so that nothing is collected, sorted and
    // thrown away. The patches that could hold any are taken nearest first, and once the list is full a patch
    // that cannot hold anything nearer than its last entry ends the search: everything after it is further still.
    const K = vision.maxFood;
    const keys = (this._foodKeys ??= new Float64Array(K));
    const ids = (this._foodIds ??= new Float64Array(K));
    const refs = (this._foodRefs ??= new Array(K));
    const n = this.cfg.world.patches;
    const window = (this._window ??= new Int32Array(n * n));
    const bound = (this._windowBound ??= new Float64Array(n * n));
    const pw = this.patchW;
    const ph = this.patchH;
    const V2 = V * V;
    const px0 = clamp(Math.floor((cell.x - V) / pw), 0, n - 1);
    const px1 = clamp(Math.floor((cell.x + V) / pw), 0, n - 1);
    const py0 = clamp(Math.floor((cell.y - V) / ph), 0, n - 1);
    const py1 = clamp(Math.floor((cell.y + V) / ph), 0, n - 1);
    let patchesFound = 0;
    for (let py = py0; py <= py1; py++) {
      const y0 = py * ph;
      const dy = Math.max(0, y0 - cell.y, cell.y - (y0 + ph)) - PATCH_SLACK;
      for (let px = px0; px <= px1; px++) {
        const patch = this.patches[py * n + px];
        if (patch.pellets.size === 0) continue;
        const x0 = px * pw;
        const dx = Math.max(0, x0 - cell.x, cell.x - (x0 + pw)) - PATCH_SLACK;
        const lower = (dx > 0 ? dx * dx : 0) + (dy > 0 ? dy * dy : 0); // nothing in this patch is nearer than this
        if (lower > V2) continue;
        let i = patchesFound++;
        while (i > 0 && bound[i - 1] > lower) {
          bound[i] = bound[i - 1];
          window[i] = window[i - 1];
          i--;
        }
        bound[i] = lower;
        window[i] = py * n + px;
      }
    }
    let count = 0;
    for (let w = 0; w < patchesFound; w++) {
      if (count === K && bound[w] > keys[K - 1]) break;
      for (const q of this.patches[window[w]].pellets.values()) {
        const dx = q.x - cell.x;
        const dy = q.y - cell.y;
        if (dx * dx + dy * dy > V2) continue;
        const d = (q.x - c.x) * (q.x - c.x) + (q.y - c.y) * (q.y - c.y);
        if (count === K && (d > keys[K - 1] || (d === keys[K - 1] && q.id > ids[K - 1]))) continue;
        let i = count < K ? count : K - 1;
        while (i > 0 && (keys[i - 1] > d || (keys[i - 1] === d && ids[i - 1] > q.id))) {
          keys[i] = keys[i - 1];
          ids[i] = ids[i - 1];
          refs[i] = refs[i - 1];
          i--;
        }
        keys[i] = d;
        ids[i] = q.id;
        refs[i] = q;
        if (count < K) count++;
      }
    }
    const food = new Array(count);
    for (let i = 0; i < count; i++) {
      const q = refs[i];
      food[i] = { x: r1(q.x), y: r1(q.y), mass: q.mass };
      refs[i] = null;
    }
    return { blobs, food };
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
