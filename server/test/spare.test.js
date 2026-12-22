// The `spare` action end to end: a Python strategy returns it, the sandbox checks it, the engine honours it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "@arena/engine";
import { SandboxPool, strategyKey } from "../src/sandbox/pool.js";
import { Runtimes } from "../src/sim/strategies.js";
import { callLate, merge } from "./helpers.js";

let pool;
before(async () => {
  pool = new SandboxPool({ size: 1, config: CONFIG });
  await pool.start();
});
after(() => pool.close());

// Chase the nearest blob. `spare` is whatever the caller puts in the action.
const chaser = (name, spare) => `import math

NAME = "${name}"

def tick(view, mem, rng):
    me = view.me
    if not view.blobs:
        return None
    prey = view.blobs[0]
    action = {"move": math.atan2(prey.y - me.y, prey.x - me.x)}
${spare}
    return action
`;

async function play(strategies, players, seconds) {
  const cfg = merge(CONFIG, { food: { patchCapacity: 0 }, spawn: { protectionSeconds: 0 } });
  const world = new World(cfg, { seed: 3 });
  const runtimes = new Runtimes(cfg);
  const made = players.map((p) => {
    const player = world.addPlayer({ name: p.name, x: p.x, y: p.y, mass: p.mass });
    if (p.strategy) runtimes.add(player.id, { strategy: { source: strategies[p.strategy], key: strategyKey(strategies[p.strategy]) }, name: p.name });
    return player;
  });
  for (let tick = 0; tick < seconds * cfg.tickRate; tick += cfg.decisionEvery) {
    const { calls, targets } = runtimes.buildCalls(world);
    if (calls.length > 0) {
      let results = await pool.run(calls);
      if (results.some(callLate)) results = await pool.run(calls); // a busy machine ran a call past its 10 ms
      runtimes.apply(world, targets, results);
    }
    for (let i = 0; i < cfg.decisionEvery; i++) world.step();
  }
  return { world, made, runtimes };
}

test("a strategy that spares the ids it sees keeps its word, and one that does not eats", async () => {
  const strategies = {
    keeper: chaser("Keeper", '    action["spare"] = [b.owner for b in view.blobs]'),
    hunter: chaser("Hunter", ""),
  };
  const { world, made, runtimes } = await play(
    strategies,
    [
      { name: "keeper", strategy: "keeper", x: 1000, y: 1000, mass: 200 },
      { name: "kept", x: 1100, y: 1000, mass: 100 },
      { name: "hunter", strategy: "hunter", x: 2000, y: 2000, mass: 200 },
      { name: "prey", x: 2100, y: 2000, mass: 100 },
    ],
    20,
  );
  const [keeper, kept, hunter, prey] = made;
  for (const rt of runtimes.values()) assert.equal(rt.stats.failed, 0, rt.lastError ?? "no call should have failed");
  assert.equal(world.players.has(kept.id), true, "the spared blob lives, with the keeper sitting on it");
  assert.equal(keeper.kills, 0);
  assert.equal(world.players.has(prey.id), false, "the hunter ate its prey");
  assert.equal(hunter.kills, 1);
});

test("a spare list the sandbox refuses is a fault, not a crash", async () => {
  const bad = chaser("Bad", '    action["spare"] = "everyone"');
  const checked = await pool.check(bad);
  assert.equal(checked.ok, false);
  assert.match(checked.run.error, /spare must be a list of owner ids/);

  const good = await pool.check(chaser("Good", '    action["spare"] = [b.owner for b in view.blobs]'));
  assert.equal(good.ok, true, JSON.stringify(good));
});
