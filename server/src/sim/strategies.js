// What the host knows about each running strategy, and what to do with the results of its calls.
// The live simulation (worker.js) and the headless runner (scripts/simulate.js) both use this,
// so a blob behaves the same way in either.

export class Runtimes {
  constructor(config) {
    this.cfg = config;
    this.map = new Map(); // playerId -> runtime
  }

  get size() {
    return this.map.size;
  }

  get(playerId) {
    return this.map.get(playerId);
  }

  values() {
    return this.map.values();
  }

  delete(playerId) {
    return this.map.delete(playerId);
  }

  add(playerId, { strategy, name, owner = null, bot = false }) {
    const rt = {
      playerId,
      key: strategy.key,
      source: strategy.source,
      strategyId: strategy.id ?? null,
      version: strategy.version ?? null,
      name,
      owner,
      bot,
      memJson: "{}",
      prints: [],
      faults: 0,
      calls: 0,
      lastError: null,
      stats: { ok: 0, failed: 0, skipped: 0, ms: 0, worstMs: 0 },
    };
    this.map.set(playerId, rt);
    return rt;
  }

  /** One call per living strategy. `targets[i]` is the runtime that `calls[i]` belongs to. */
  buildCalls(world) {
    const calls = [];
    const targets = [];
    for (const rt of this.map.values()) {
      const view = world.buildView(rt.playerId);
      if (!view) continue;
      calls.push({ key: rt.key, source: rt.source, view, mem: rt.memJson, seed: world.callSeed(rt.playerId, rt.calls++) });
      targets.push(rt);
    }
    return { calls, targets };
  }

  _print(rt, seconds, lines) {
    const { maxPrintLines } = this.cfg.strategy;
    for (const line of lines) rt.prints.push(`${seconds.toFixed(1)}s  ${line}`);
    if (rt.prints.length > maxPrintLines) rt.prints.splice(0, rt.prints.length - maxPrintLines);
  }

  /**
   * Apply the results of a round of calls: actions, memory, prints, faults. A blob that keeps
   * failing, or whose sandbox had to be restarted, is removed from the world.
   */
  apply(world, targets, results) {
    const { maxFaults } = this.cfg.strategy;
    for (let i = 0; i < targets.length; i++) {
      const rt = targets[i];
      const player = world.players.get(rt.playerId);
      if (!player) continue; // died while the call was running
      const r = results[i];
      const seconds = (world.tick - player.spawnTick) * world.dt;
      if (r.ok) {
        rt.faults = 0;
        rt.memJson = r.mem;
        rt.stats.ok++;
        rt.stats.ms += r.ms ?? 0;
        rt.stats.worstMs = Math.max(rt.stats.worstMs, r.ms ?? 0);
        if (r.action) world.applyAction(rt.playerId, r.action);
        if (r.prints.length > 0) this._print(rt, seconds, r.prints);
        continue;
      }
      if (r.kind === "skipped") {
        rt.stats.skipped++;
        continue;
      }
      rt.faults++;
      rt.stats.failed++;
      // What the strategy printed before it failed is the best clue to why.
      if (r.prints?.length > 0) this._print(rt, seconds, r.prints);
      const message = `${r.error ?? r.kind}`;
      if (message !== rt.lastError) {
        rt.lastError = message;
        this._print(rt, seconds, [`[error] ${message}`]);
      }
      if (r.fatal || rt.faults >= maxFaults) {
        this._print(rt, seconds, [
          r.fatal ? "[removed] the sandbox had to be restarted to stop this strategy" : `[removed] ${maxFaults} failed calls in a row`,
        ]);
        world.removePlayer(rt.playerId, "fault");
      }
    }
  }
}
