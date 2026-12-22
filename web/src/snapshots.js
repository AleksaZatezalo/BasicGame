// Snapshot buffer for the live field.
//
// Snapshots arrive at ~10 Hz. We keep the last few, place them on a server-time line built from
// their tick numbers, and render ~100 ms behind real time, interpolating between the two
// snapshots that bracket the render time. Cells are matched by cellId. If the next snapshot is
// late we extrapolate a little instead of freezing.
//
// The offset between server time and local time is smoothed, so network jitter does not make
// motion jitter; the render delay grows by itself when the connection is jittery.

const MAX_SNAPSHOTS = 8;
const BASE_DELAY_MS = 100;
const MAX_DELAY_MS = 250;
const MAX_ALPHA = 1.5; // 1 = newest snapshot; up to +50% of one interval of extrapolation
const RESYNC_MS = 400; // a clock jump this big restarts the offset estimate
const MOVING_MATCH_DIST2 = 90 * 90;
const MOVING_MATCH_BUDGET = 40000;

// In-flight pellets have no ids: pair each one with the nearest unused pellet of the previous
// snapshot so it can be interpolated like a cell.
function matchMoving(previous, current) {
  if (!previous.length || !current.length || previous.length * current.length > MOVING_MATCH_BUDGET) return null;
  const used = new Uint8Array(previous.length);
  const result = new Array(current.length);
  for (let i = 0; i < current.length; i++) {
    const c = current[i];
    let best = -1;
    let bestDist = MOVING_MATCH_DIST2;
    for (let j = 0; j < previous.length; j++) {
      if (used[j]) continue;
      const dx = c[0] - previous[j][0];
      const dy = c[1] - previous[j][1];
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = j;
      }
    }
    if (best >= 0) used[best] = 1;
    result[i] = best;
  }
  return result;
}

export class SnapshotBuffer {
  constructor(tickMs = 50) {
    this.tickMs = tickMs; // server milliseconds per tick; refined from arrival times
    this.reset();
  }

  reset() {
    this.snaps = [];
    this.offset = null; // local time minus server time (ms)
    this.jitter = 0;
    if (!this.interval) this.interval = 100;
  }

  setTickRate(ticksPerSecond) {
    if (ticksPerSecond > 0 && !this.snaps.length) this.tickMs = 1000 / ticksPerSecond;
  }

  setSnapshotRate(snapshotsPerSecond) {
    if (snapshotsPerSecond > 0 && !this.snaps.length) this.interval = 1000 / snapshotsPerSecond;
  }

  latest() {
    return this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
  }

  delay() {
    return Math.min(MAX_DELAY_MS, Math.max(BASE_DELAY_MS, this.interval + 2.5 * this.jitter));
  }

  push(tick, cells, moving, now) {
    const snaps = this.snaps;
    let prev = snaps.length ? snaps[snaps.length - 1] : null;
    if (!Number.isFinite(tick)) {
      // no usable tick number: assume the usual spacing so the picture keeps moving
      tick = prev ? prev.tick + Math.max(1, Math.round(this.interval / this.tickMs)) : 0;
    }
    if (prev && tick < prev.tick) {
      this.reset();
      prev = null;
    }

    let t = 0;
    if (prev) {
      const dTick = tick - prev.tick;
      if (dTick === 0) return;
      const perTick = (now - prev.recv) / dTick;
      if (perTick > 5 && perTick < 500) this.tickMs += (perTick - this.tickMs) * 0.05;
      t = prev.t + dTick * this.tickMs;
      this.interval += (dTick * this.tickMs - this.interval) * 0.1;
    }

    const observed = now - t;
    if (this.offset === null || Math.abs(observed - this.offset) > RESYNC_MS) {
      this.offset = observed;
      this.jitter = 0;
    } else {
      const deviation = observed - this.offset;
      this.jitter += (Math.abs(deviation) - this.jitter) * 0.1;
      this.offset += deviation * 0.1;
    }

    const byId = new Map();
    for (const cell of cells) byId.set(cell[0], cell);
    snaps.push({
      tick,
      t,
      recv: now,
      cells,
      byId,
      moving,
      movingPrev: prev ? matchMoving(prev.moving, moving) : null,
    });
    if (snaps.length > MAX_SNAPSHOTS) snaps.shift();
  }

  // Interpolated field at local time `now`: { cells: [{id, pid, x, y, mass, a}], moving: [[x, y, mass]] }
  sample(now) {
    const snaps = this.snaps;
    const n = snaps.length;
    if (!n) return null;

    if (n === 1) {
      const only = snaps[0];
      return {
        cells: only.cells.map((c) => ({ id: c[0], pid: c[1], x: c[2], y: c[3], mass: c[4], a: 1 })),
        moving: only.moving,
      };
    }

    const renderTime = now - this.offset - this.delay();
    let bi = n - 1;
    while (bi > 1 && snaps[bi - 1].t > renderTime) bi--;
    const a = snaps[bi - 1];
    const b = snaps[bi];
    let alpha = (renderTime - a.t) / (b.t - a.t);
    if (alpha < 0) alpha = 0;
    else if (alpha > MAX_ALPHA) alpha = MAX_ALPHA;
    const grow = Math.min(alpha, 1);

    const cells = [];
    for (const c of b.cells) {
      const p = a.byId.get(c[0]);
      if (p) {
        cells.push({
          id: c[0],
          pid: c[1],
          x: p[2] + (c[2] - p[2]) * alpha,
          y: p[3] + (c[3] - p[3]) * alpha,
          mass: p[4] + (c[4] - p[4]) * grow,
          a: 1,
        });
      } else {
        cells.push({ id: c[0], pid: c[1], x: c[2], y: c[3], mass: c[4], a: 1 });
      }
    }
    if (alpha < 1) {
      for (const p of a.cells) {
        if (!b.byId.has(p[0])) cells.push({ id: p[0], pid: p[1], x: p[2], y: p[3], mass: p[4], a: 1 - alpha });
      }
    }

    const moving = [];
    const matches = b.movingPrev;
    for (let i = 0; i < b.moving.length; i++) {
      const c = b.moving[i];
      const j = matches ? matches[i] : -1;
      if (j >= 0) {
        const p = a.moving[j];
        moving.push([p[0] + (c[0] - p[0]) * alpha, p[1] + (c[1] - p[1]) * alpha, c[2]]);
      } else {
        moving.push(c);
      }
    }

    return { cells, moving };
  }
}
