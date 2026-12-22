import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "@arena/engine";
import { SandboxPool, strategyKey } from "../src/sandbox/pool.js";
import { callLate, merge, retryLate } from "./helpers.js";

// The experiment controls through the whole pipeline a real strategy takes: a Python `tick` is
// handed a view built by the engine, and what it returns is applied to the engine.
const config = merge(CONFIG, { food: { patchCapacity: 0 }, spawn: { protectionSeconds: 0 }, upkeep: { coefficient: 0 } });

let pool;
before(async () => {
  pool = new SandboxPool({ size: 1, config });
  await pool.start();
});
after(() => pool.close());

const SPARER = 'NAME = "Sparer"\n\ndef tick(view, mem, rng):\n    return {"spare": [b.owner for b in view.blobs]}\n';
const GLUTTON = 'NAME = "Glutton"\n\ndef tick(view, mem, rng):\n    return {}\n';

// A sits on top of B and is told what to do by `source`, once per decision, as in a real game.
async function play(source, seconds = 2, over = {}) {
  const world = new World(merge(config, over), { seed: 1 });
  const a = world.addPlayer({ name: "A", x: 1500, y: 1500, mass: 300 });
  const b = world.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  let mem = "{}";
  for (let t = 0; t < seconds * config.tickRate; t++) {
    if (t % config.decisionEvery === 0 && !a.dead) {
      const call = { key: strategyKey(source), source, view: world.buildView(a.id), mem, seed: t };
      const [r] = await retryLate(() => pool.run([call]), (rs) => callLate(rs[0]));
      assert.equal(r.ok, true, JSON.stringify(r));
      mem = r.mem;
      world.applyAction(a.id, r.action);
    }
    world.step();
  }
  return { world, a, b };
}

test("a Python strategy that returns `spare` keeps the players it names alive, and one that doesn't eats them", async () => {
  const eaten = await play(GLUTTON);
  assert.equal(eaten.b.dead, true);
  assert.equal(eaten.a.kills, 1);

  const spared = await play(SPARER);
  assert.equal(spared.b.dead, false, "B is in view.blobs, so Sparer named it");
  assert.equal(spared.a.kills, 0);
});
