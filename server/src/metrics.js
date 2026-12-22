// How each strategy is doing, for the dashboard. Fed once a second with every living blob and once
// per death, and kept as 10-second buckets for an hour, so any window up to that is a sum of buckets.
// Nothing here is saved: it describes the current run, and the leaderboards hold the history.
//
// A strategy is a string key chosen by the caller ("bot:hunter", "s:42"). The headline number is
// the average mass: the mass of a strategy's blobs, averaged over every blob-second in the window.
// It rewards growing and surviving at once, because a blob that dies starts again from the spawn
// mass and drags the average down.

const emptyEntry = () => ({
  massSeconds: 0, // sum of mass x seconds over the strategy's blobs
  blobSeconds: 0, // sum of seconds over the strategy's blobs
  maxMass: 0,
  deaths: 0, // eaten, or removed after repeated faults
  lifeSeconds: 0, // age at death, summed over those deaths
  faults: 0,
  kills: 0,
  eatenBy: {}, // killer key -> times
});

// Deaths that say something about the strategy. A blob that was terminated, removed by the admin
// or ended by a restart was cut short for a reason that isn't its own.
const COUNTED = new Set(["eaten", "fault"]);

export class StrategyMetrics {
  constructor({ bucketMs = 10_000, keepMs = 3_600_000 } = {}) {
    this.bucketMs = bucketMs;
    this.keepMs = keepMs;
    this.buckets = []; // oldest first: { id, entries: Map<key, entry> }
    this.live = new Map(); // key -> { alive, massSum, best }, as of the last sample
    this.lastSample = null;
    this.since = null; // when the first sample came in
  }

  _entry(now, key) {
    const id = Math.floor(now / this.bucketMs);
    let bucket = this.buckets[this.buckets.length - 1];
    if (!bucket || bucket.id < id) {
      bucket = { id, entries: new Map() };
      this.buckets.push(bucket);
      const oldest = now - this.keepMs;
      while (this.buckets.length > 1 && (this.buckets[0].id + 1) * this.bucketMs <= oldest) this.buckets.shift();
    }
    let entry = bucket.entries.get(key);
    if (!entry) bucket.entries.set(key, (entry = emptyEntry()));
    return entry;
  }

  /** Every living blob, once a second: [{ key, mass }]. */
  sample(now, blobs) {
    this.since ??= now;
    // The time since the last sample, so a stall doesn't count as a long stretch of one reading.
    const dt = this.lastSample === null ? 1 : Math.min(5, Math.max(0, (now - this.lastSample) / 1000));
    this.lastSample = now;
    const live = new Map();
    for (const { key, mass } of blobs) {
      const entry = this._entry(now, key);
      entry.massSeconds += mass * dt;
      entry.blobSeconds += dt;
      if (mass > entry.maxMass) entry.maxMass = mass;
      let l = live.get(key);
      if (!l) live.set(key, (l = { alive: 0, massSum: 0, best: 0 }));
      l.alive++;
      l.massSum += mass;
      if (mass > l.best) l.best = mass;
    }
    this.live = live;
  }

  /** A blob died. `killerKey` is the strategy that ate it, if one did. */
  death(now, { key, cause, age = 0, killerKey = null }) {
    if (!COUNTED.has(cause)) return;
    const entry = this._entry(now, key);
    entry.deaths++;
    entry.lifeSeconds += age;
    if (cause === "fault") entry.faults++;
    if (cause === "eaten" && killerKey) {
      entry.eatenBy[killerKey] = (entry.eatenBy[killerKey] ?? 0) + 1;
      this._entry(now, killerKey).kills++;
    }
  }

  /** The world was lost (a restart): nobody is alive any more. The history stays. */
  clearLive() {
    this.live = new Map();
    this.lastSample = null;
  }

  /**
   * What happened in the last `windowMs`, per strategy: Map<key, row>. Strategies that are alive
   * right now are included even if the window has nothing else to say about them.
   */
  report(now, windowMs) {
    const from = now - windowMs;
    const sums = new Map();
    for (const bucket of this.buckets) {
      if ((bucket.id + 1) * this.bucketMs <= from) continue;
      for (const [key, e] of bucket.entries) {
        let s = sums.get(key);
        if (!s) sums.set(key, (s = emptyEntry()));
        s.massSeconds += e.massSeconds;
        s.blobSeconds += e.blobSeconds;
        s.maxMass = Math.max(s.maxMass, e.maxMass);
        s.deaths += e.deaths;
        s.lifeSeconds += e.lifeSeconds;
        s.faults += e.faults;
        s.kills += e.kills;
        for (const [k, n] of Object.entries(e.eatenBy)) s.eatenBy[k] = (s.eatenBy[k] ?? 0) + n;
      }
    }
    for (const key of this.live.keys()) if (!sums.has(key)) sums.set(key, emptyEntry());

    const rows = new Map();
    for (const [key, s] of sums) {
      const l = this.live.get(key);
      const top = Object.entries(s.eatenBy).sort((a, b) => b[1] - a[1])[0];
      rows.set(key, {
        key,
        blobSeconds: s.blobSeconds,
        avgMass: s.blobSeconds > 0 ? s.massSeconds / s.blobSeconds : null,
        peak: s.maxMass,
        deaths: s.deaths,
        avgLife: s.deaths > 0 ? s.lifeSeconds / s.deaths : null,
        kills: s.kills,
        faults: s.faults,
        eatenBy: top ? { key: top[0], count: top[1] } : null,
        alive: l?.alive ?? 0,
        massNow: l ? l.massSum / l.alive : null,
        bestNow: l?.best ?? null,
      });
    }
    // How much of the window there is data for: a minute into a run, a 15-minute window is 4 minutes of data.
    const coverage = this.since === null ? 0 : Math.min(windowMs, Math.max(0, now - this.since));
    return { rows, coverageSeconds: coverage / 1000 };
  }
}
