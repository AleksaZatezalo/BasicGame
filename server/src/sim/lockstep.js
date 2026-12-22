// Runs strategies against each other in lockstep: every decision finishes before the world moves
// on, so a run is deterministic and much faster than real time. No server, no database. Used by
// scripts/simulate.js (tuning) and by the tests that check the examples play sensibly.
import { World } from "@arena/engine";
import { Runtimes } from "./strategies.js";

const emptyStat = () => ({
  lives: 0,
  lifeSeconds: 0,
  longest: 0,
  peaks: [],
  kills: 0,
  causes: {},
  eatenBy: {},
  massSum: 0,
  massN: 0,
  calls: 0,
  callMs: 0,
  worstMs: 0,
  failed: 0,
  errors: new Set(),
  prints: [],
});

/**
 * strategies: [{ slug, name, source, key }]. Each one gets `copies` blobs; a blob that dies
 * respawns after the usual delay. Resolves with per-strategy statistics.
 *
 * onProgress(world, wallSeconds) is called about once per simulated minute.
 */
export async function runLockstep({ strategies, copies = 2, seconds = 300, seed = 1, config, pool, onProgress = null }) {
  const cfg = config;
  const world = new World(cfg, { seed });
  const runtimes = new Runtimes(cfg);
  const stats = {};
  const stat = (slug) => (stats[slug] ??= emptyStat());

  // Who did what to whom, by strategy: pellets gifted (mass), pellets ejected, splits, cells eaten.
  const ledger = { gifts: {}, ejects: {}, splits: {}, eats: {} };
  const bump = (table, a, b, n) => {
    const row = (table[a] ??= {});
    row[b] = (row[b] ?? 0) + n;
  };
  world.onEvent = (ev) => {
    const slug = (id) => runtimes.get(id)?.slug ?? "?";
    if (ev.type === "absorbed") bump(ledger.gifts, slug(ev.owner), slug(ev.by), ev.mass);
    else if (ev.type === "eject") ledger.ejects[slug(ev.owner)] = (ledger.ejects[slug(ev.owner)] ?? 0) + 1;
    else if (ev.type === "split") ledger.splits[slug(ev.owner)] = (ledger.splits[slug(ev.owner)] ?? 0) + 1;
    else if (ev.type === "eaten") bump(ledger.eats, slug(ev.by), slug(ev.owner), 1);
  };

  const slots = [];
  for (const strategy of strategies) for (let i = 0; i < copies; i++) slots.push({ strategy, playerId: null, respawnAt: 0 });

  function spawn(slot) {
    const { strategy } = slot;
    const player = world.addPlayer({ name: strategy.name, owner: null, bot: true });
    runtimes.add(player.id, { strategy, name: strategy.name, bot: true }).slug = strategy.slug;
    slot.playerId = player.id;
  }

  function noteCalls(rt) {
    const st = stat(rt.slug);
    st.calls += rt.stats.ok + rt.stats.failed;
    st.callMs += rt.stats.ms;
    st.worstMs = Math.max(st.worstMs, rt.stats.worstMs);
    st.failed += rt.stats.failed;
    if (rt.lastError) st.errors.add(rt.lastError);
  }

  function died(rec) {
    const rt = runtimes.get(rec.playerId);
    runtimes.delete(rec.playerId);
    const slot = slots.find((s) => s.playerId === rec.playerId);
    if (slot) {
      slot.playerId = null;
      slot.respawnAt = world.tick + Math.round(cfg.spawn.respawnSeconds * cfg.tickRate);
    }
    const st = stat(rt.slug);
    st.lives++;
    st.lifeSeconds += rec.stats.ageSeconds;
    st.longest = Math.max(st.longest, rec.stats.ageSeconds);
    st.peaks.push(rec.stats.peakMass);
    st.kills += rec.stats.kills;
    st.causes[rec.cause] = (st.causes[rec.cause] ?? 0) + 1;
    noteCalls(rt);
    if (rec.cause === "eaten" && rec.killerId) {
      const killer = runtimes.get(rec.killerId)?.slug ?? "?";
      st.eatenBy[killer] = (st.eatenBy[killer] ?? 0) + 1;
    }
    if (rec.cause === "fault" && st.prints.length < 5) st.prints.push(...rt.prints.slice(-3));
  }

  const started = performance.now();
  const wallSeconds = () => (performance.now() - started) / 1000;
  const totalTicks = Math.round(seconds * cfg.tickRate);
  const minute = 60 * cfg.tickRate;
  let nextReport = minute;

  while (world.tick < totalTicks) {
    for (const slot of slots) if (slot.playerId === null && world.tick >= slot.respawnAt) spawn(slot);

    const { calls, targets } = runtimes.buildCalls(world);
    if (calls.length > 0) runtimes.apply(world, targets, await pool.run(calls));

    for (let i = 0; i < cfg.decisionEvery; i++) {
      world.step();
      for (const rec of world.drainLifecycle()) if (rec.type === "died") died(rec);
      if (world.tick % cfg.tickRate === 0) {
        for (const p of world.players.values()) {
          const rt = runtimes.get(p.id);
          if (!rt) continue;
          const st = stat(rt.slug);
          st.massSum += world.mass(p);
          st.massN++;
        }
      }
    }
    if (onProgress && world.tick >= nextReport) {
      nextReport += minute;
      onProgress(world, wallSeconds());
    }
  }

  // Blobs still alive at the end are unfinished lives.
  const alive = {};
  for (const p of world.players.values()) {
    const rt = runtimes.get(p.id);
    if (!rt) continue;
    (alive[rt.slug] ??= []).push({ mass: world.mass(p), peak: p.peakMass, age: (world.tick - p.spawnTick) * world.dt, kills: p.kills });
    noteCalls(rt);
  }

  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const rows = strategies.map((s) => {
    const st = stat(s.slug);
    const live = alive[s.slug] ?? [];
    const peaks = [...st.peaks, ...live.map((l) => l.peak)];
    return {
      slug: s.slug,
      name: s.name,
      died: st.lives,
      alive: live.length,
      avgLife: st.lives ? st.lifeSeconds / st.lives : null,
      longest: Math.max(st.longest, ...live.map((l) => l.age)),
      avgPeak: avg(peaks),
      bestPeak: Math.max(0, ...peaks),
      kills: st.kills + live.reduce((a, l) => a + l.kills, 0),
      eaten: st.causes.eaten ?? 0,
      meanMass: st.massN ? st.massSum / st.massN : 0,
      msPerCall: st.calls ? st.callMs / st.calls : 0,
      worstMs: st.worstMs,
      failed: st.failed,
      removedForFaults: st.causes.fault ?? 0,
      causes: st.causes,
      eatenBy: st.eatenBy,
      prints: st.prints,
      errors: [...st.errors],
    };
  });
  return { world, rows, ledger, blobs: slots.length, seconds, wallSeconds: wallSeconds() };
}
