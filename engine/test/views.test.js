import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";
import { lcg, merge, quiet, run } from "./helpers.js";
import { playScenario } from "./scenario.js";

// buildView has two ways of finding what a player sees: _observeMany, which is the definition and
// works for any number of cells, and _observeOne, a faster one for a player with a single cell. They must
// give the same answer, down to the order of the pellets and the last digit of every number.
function same(w, label = "") {
  w._ensureGrid();
  let checked = 0;
  for (const p of w.players.values()) {
    if (p.cells.length !== 1) continue;
    const c = w.centroid(p);
    assert.deepStrictEqual(w._observeOne(p, c), w._observeMany(p, c), `${label} player ${p.id} at tick ${w.tick}`);
    checked++;
  }
  return checked;
}

test("the fast view equals the definition in busy games, with every kind of player in them", () => {
  let checked = 0;
  for (const [seed, fill] of [
    [3, 0.5],
    [4, 1],
  ]) {
    const config = merge(CONFIG, { food: { initialFill: fill } });
    playScenario({
      config,
      seed,
      players: 60,
      seconds: 40,
      extra: (w, t) => {
        if (t % 10 === 0) checked += same(w, `seed ${seed}`);
      },
    });
  }
  assert.ok(checked > 5000, `a good many views were compared (${checked})`);
});

test("the fast view equals the definition when the caps are small, so that ties and cut-offs are everywhere", () => {
  let checked = 0;
  for (const [maxBlobs, maxFood] of [
    [1, 1],
    [3, 7],
    [100, 2],
  ]) {
    const config = merge(CONFIG, { vision: { maxBlobs, maxFood }, food: { initialFill: 1 } });
    playScenario({
      config,
      seed: 9,
      players: 40,
      seconds: 15,
      extra: (w, t) => {
        if (t % 10 === 0) checked += same(w, `caps ${maxBlobs}/${maxFood}`);
      },
    });
  }
  assert.ok(checked > 1000);
});

test("pellets at the same distance, or on the very same spot, are ordered by id, and the limit cuts through them", () => {
  const w = new World(quiet({ vision: { maxFood: 10 } }), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1500, y: 1500, mass: 100 });
  for (let i = 0; i < 6; i++) w._addPellet(1600, 1500, 1); // six on one spot
  for (let i = 0; i < 6; i++) w._addPellet(1400, 1500, 1); // six more, the same distance the other way
  w._addPellet(1500, 1620, 1);
  w._addPellet(1500, 1380, 1);
  assert.equal(same(w), 1);
  const food = w.buildView(me.id).food;
  assert.deepEqual(
    food.map((f) => f.x),
    [1600, 1600, 1600, 1600, 1600, 1600, 1400, 1400, 1400, 1400],
    "the twelve pellets 100 away fill ten places, lowest id first; the two 120 away are left out",
  );
});

test("a pellet exactly at the edge of vision is seen, and one a hair beyond is not", () => {
  const w = new World(quiet(), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1500, y: 1500, mass: 100 });
  const V = CONFIG.vision.base + CONFIG.vision.perRadius * w.radius(100); // 500
  w._addPellet(1500 + V, 1500, 1);
  w._addPellet(1500, 1500 - V, 1);
  w._addPellet(1500 - V - 1e-9, 1500, 1);
  w._addPellet(1500 + 0.6 * V, 1500 + 0.8 * V + 1e-9, 1);
  assert.equal(same(w), 1);
  assert.equal(w.buildView(me.id).food.length, 2);
});

test("with no pellets and no neighbours the view is empty, and with fewer than the limit all of them are listed", () => {
  const w = new World(quiet(), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1500, y: 1500, mass: 100 });
  same(w);
  assert.deepEqual(w.buildView(me.id).food, []);
  assert.deepEqual(w.buildView(me.id).blobs, []);
  for (let i = 0; i < 5; i++) w._addPellet(1500 + 10 * i, 1500, 1);
  same(w);
  assert.equal(w.buildView(me.id).food.length, 5);
});

test("pellets in flight are seen, and pellets are listed by distance from the centre of mass", () => {
  const w = new World(quiet(), { seed: 2 });
  const rand = lcg(5);
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 150 });
  const b = w.addPlayer({ name: "B", x: 1620, y: 1500, mass: 100 });
  w.applyAction(a.id, { eject: 0.5 });
  w.applyAction(b.id, { eject: 2.5 });
  run(w, 2);
  for (let i = 0; i < 200; i++) w._addPellet(1500 + (rand() - 0.5) * 900, 1500 + (rand() - 0.5) * 900, 1);
  assert.ok(w.moving.size >= 1, "something is still in the air");
  same(w);
  const food = w.buildView(a.id).food;
  const d = (f) => Math.hypot(f.x - 1500, f.y - 1500);
  for (let i = 1; i < food.length; i++) assert.ok(d(food[i - 1]) <= d(food[i]) + 0.15, "nearest first");
  assert.ok(food.some((f) => f.mass === CONFIG.giftBenefit), "a gift in the air is in the list");
});

test("the fast view is faster, which is what it is for", () => {
  const config = merge(CONFIG, { food: { initialFill: 1 } });
  const w = new World(config, { seed: 5 });
  const rand = lcg(9);
  for (let i = 0; i < 100; i++) w.addPlayer({ name: `p${i}`, x: 300 + rand() * 2400, y: 300 + rand() * 2400, mass: 100 });
  run(w, 5);
  w._ensureGrid();
  const players = [...w.players.values()];
  const time = (fn) => {
    const start = process.hrtime.bigint();
    for (let rep = 0; rep < 20; rep++) for (const p of players) fn(p, w.centroid(p));
    return Number(process.hrtime.bigint() - start) / 1e6;
  };
  time((p, c) => w._observeOne(p, c)); // warm up
  time((p, c) => w._observeMany(p, c));
  const fast = Math.min(time((p, c) => w._observeOne(p, c)), time((p, c) => w._observeOne(p, c)));
  const slow = Math.min(time((p, c) => w._observeMany(p, c)), time((p, c) => w._observeMany(p, c)));
  assert.ok(fast < slow / 1.5, `fast ${fast.toFixed(0)} ms, definition ${slow.toFixed(0)} ms`);
});
