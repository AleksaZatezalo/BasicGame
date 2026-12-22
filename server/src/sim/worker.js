// The simulation, in a worker thread so HTTP and WebSocket traffic never wait on it.
//
// It owns the World and the sandbox pool. Every 4th tick it builds a view per blob, hands them to
// the pool without waiting, and applies each action when its result arrives (always between two
// ticks). Late results are dropped: the blob keeps its last move.
import { parentPort, workerData } from "node:worker_threads";
import { World } from "@arena/engine";
import { SandboxPool } from "../sandbox/pool.js";
import { Runtimes } from "./strategies.js";

const { config: cfg, seed, poolSize } = workerData;
const post = (message) => parentPort.postMessage(message);
const log = (level, msg) => post({ type: "log", level, msg });

const world = new World(cfg, { seed });
const pool = new SandboxPool({ size: poolSize, config: cfg, log });
const runtimes = new Runtimes(cfg);

const dtMs = 1000 / cfg.tickRate;
const snapshotEvery = Math.max(1, Math.round(cfg.tickRate / cfg.snapshotHz));
const r1 = (v) => Math.round(v * 10) / 10;

let running = true;
let wantFull = true;
let inflight = false;
let dropped = 0;
let lagged = 0;
let tickMs = 0;
let failures = 0;

function spawn(msg) {
  if (world.players.size >= cfg.capacity) {
    post({ type: "spawnFailed", requestId: msg.requestId, reason: "full" });
    return;
  }
  const player = world.addPlayer({ name: msg.name, owner: msg.owner, bot: msg.bot });
  runtimes.add(player.id, { strategy: msg.strategy, name: msg.name, owner: msg.owner, bot: msg.bot }).statKey = msg.key ?? null; // the host's name for the strategy, handed back with each kill
  post({ type: "spawned", requestId: msg.requestId, playerId: player.id, name: msg.name, owner: msg.owner, bot: msg.bot, tick: world.tick });
}

function decide() {
  if (!pool.ready) return;
  if (inflight) {
    dropped++;
    return;
  }
  const { calls, targets } = runtimes.buildCalls(world);
  if (calls.length === 0) return;
  inflight = true;
  pool
    .run(calls, { timeoutMs: 3 * dtMs })
    .then((results) => runtimes.apply(world, targets, results))
    .catch((e) => log("error", `applying strategy results failed: ${e?.stack ?? e}`))
    .finally(() => {
      inflight = false;
    });
}

function handleDeath(rec) {
  const rt = runtimes.get(rec.playerId);
  runtimes.delete(rec.playerId);
  let killer = null;
  let killerKey = null; // for the dashboard's figures; not part of the post-mortem
  if (rec.killerId) {
    const k = runtimes.get(rec.killerId);
    killer = k
      ? { name: k.name, owner: k.owner, bot: k.bot, strategyId: k.bot ? null : k.strategyId, version: k.bot ? null : k.version }
      : { name: "unknown", owner: null, bot: false, strategyId: null, version: null };
    killerKey = k?.statKey ?? null;
  }
  post({
    type: "died",
    playerId: rec.playerId,
    cause: rec.cause,
    killer,
    killerKey,
    stats: rec.stats,
    mem: rt?.memJson ?? "{}",
    prints: rt?.prints ?? [],
    tick: rec.tick,
  });
}

function postLeaderboard() {
  const rows = world.leaderboard().map((row) => ({
    rank: row.rank,
    playerId: row.playerId,
    name: row.name,
    owner: row.owner,
    bot: row.bot,
    mass: r1(row.mass),
    age: r1(row.age),
    kills: row.kills,
    peak: r1(world.players.get(row.playerId).peakMass),
  }));
  post({ type: "leaderboard", rows });
}

function tickOnce() {
  if (world.tick % cfg.decisionEvery === 0 && runtimes.size > 0) decide();
  world.step();
  for (const rec of world.drainLifecycle()) if (rec.type === "died") handleDeath(rec);
  if (world.tick % snapshotEvery === 0) {
    const snapshot = world.snapshot({ full: wantFull });
    wantFull = false;
    post({ type: "snapshot", ...snapshot });
  }
  if (world.tick % cfg.tickRate === 0) postLeaderboard();
  if (world.tick % (cfg.tickRate * 5) === 0) {
    post({ type: "stats", tick: world.tick, live: world.players.size, tickMs: Math.round(tickMs * 100) / 100, lagged, dropped, sandbox: pool.stats() });
  }
}

let next = performance.now();
function loop() {
  if (!running) return;
  const started = performance.now();
  try {
    tickOnce();
    failures = 0;
  } catch (e) {
    log("error", `tick ${world.tick} failed: ${e?.stack ?? e}`);
    if (++failures > 50) {
      log("error", "the simulation keeps failing; stopping it");
      running = false;
      return;
    }
  }
  const ended = performance.now();
  tickMs = tickMs * 0.95 + (ended - started) * 0.05;
  next += dtMs;
  if (next < ended - 5 * dtMs) {
    lagged += Math.round((ended - next) / dtMs);
    next = ended; // far behind: skip ahead instead of racing to catch up
  }
  setTimeout(loop, Math.max(0, next - performance.now()));
}

parentPort.on("message", (msg) => {
  if (msg.type === "spawn") spawn(msg);
  else if (msg.type === "kill") world.removePlayer(msg.playerId, msg.cause ?? "removed");
  else if (msg.type === "shutdown") {
    running = false;
    pool.close();
    parentPort.close();
  }
});

await pool.start();
post({ type: "ready" });
next = performance.now();
loop();
