// Views are built for every player at every decision, so buildView() is written for speed. These tests hold
// it to what it is for: the same observation as the plain implementation below, which sorts everything
// in sight and keeps the first few. A view that differs by one pellet is a different game.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";
import { Nearest } from "../src/nearest.js";
import { merge, quiet } from "./helpers.js";

const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;

// The view as it was before it was optimised: collect, sort by distance then id, slice.
function referenceView(w, playerId) {
  const p = w.players.get(playerId);
  w._ensureGrid();
  const { vision } = w.cfg;
  const c = w.centroid(p);
  const seen = new Map();
  const pellets = new Map();
  for (const cell of p.cells) {
    const V = vision.base + vision.perRadius * w.radius(cell.mass);
    w._forCellsNear(cell.x, cell.y, V + w.maxRadius, (o) => {
      if (o.player === p || seen.has(o.id)) return;
      if (Math.hypot(o.x - cell.x, o.y - cell.y) - w.radius(o.mass) <= V) seen.set(o.id, o);
    });
    w._forPelletsNear(cell.x, cell.y, V, (pel) => {
      if (!pellets.has(pel.id)) pellets.set(pel.id, pel);
    });
  }
  const dist2 = (o) => (o.x - c.x) * (o.x - c.x) + (o.y - c.y) * (o.y - c.y);
  const blobs = [...seen.values()]
    .map((o) => ({ o, d: dist2(o) }))
    .sort((a, b) => a.d - b.d || a.o.id - b.o.id)
    .slice(0, vision.maxBlobs)
    .map(({ o }) => ({ owner: o.player.pub, x: r1(o.x), y: r1(o.y), mass: r1(o.mass), vx: r1(o.vx), vy: r1(o.vy) }));
  const food = [...pellets.values()]
    .map((o) => ({ o, d: dist2(o) }))
    .sort((a, b) => a.d - b.d || a.o.id - b.o.id)
    .slice(0, vision.maxFood)
    .map(({ o }) => ({ x: r1(o.x), y: r1(o.y), mass: o.mass }));
  const events = p.inbox.map((ev) => {
    const out = { type: ev.type, owner: ev.owner === p.id ? p.pub : ev.ownerPub };
    if (ev.by !== undefined) out.by = ev.by === p.id ? p.pub : ev.byPub;
    out.x = r1(ev.x);
    out.y = r1(ev.y);
    if (ev.angle !== undefined) out.angle = r3(ev.angle);
    if (ev.mass !== undefined) out.mass = ev.mass;
    return out;
  });
  return {
    t: r1((w.tick - p.spawnTick) * w.dt),
    world: { width: w.cfg.world.width, height: w.cfg.world.height },
    me: {
      id: p.pub,
      x: r1(c.x),
      y: r1(c.y),
      mass: r1(w.mass(p)),
      cells: p.cells.map((cell) => ({ id: cell.id, x: r1(cell.x), y: r1(cell.y), mass: r1(cell.mass), vx: r1(cell.vx), vy: r1(cell.vy) })),
    },
    blobs,
    food,
    events,
  };
}

// Both implementations on the same state: buildView drains the inbox, so it is put back for the reference.
function bothViews(w, id) {
  const p = w.players.get(id);
  const inbox = p.inbox;
  const fast = w.buildView(id);
  p.inbox = inbox;
  const reference = referenceView(w, id);
  p.inbox = [];
  return { fast, reference };
}

function lcg(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// A crowded game of random players that split, give and eat, so cells overlap, vision overlaps, and
// more is in sight than a view can hold.
function crowd({ seed, players, size, ticks, over = {} }) {
  const config = merge(CONFIG, { world: { width: size, height: size }, ...over });
  const w = new World(config, { seed });
  const ids = [];
  for (let i = 0; i < players; i++) ids.push(w.addPlayer({ name: `p${i}` }).id);
  const rand = lcg(seed * 7919 + 13);
  const checked = { views: 0, fullBlobs: 0, fullFood: 0, multi: 0 };
  for (let t = 1; t <= ticks; t++) {
    if (t % 4 === 0) {
      for (const id of ids) {
        if (!w.players.has(id)) continue;
        const { fast, reference } = bothViews(w, id);
        assert.deepEqual(fast, reference, `tick ${t}, player ${id}`);
        checked.views++;
        if (fast.blobs.length === config.vision.maxBlobs) checked.fullBlobs++;
        if (fast.food.length === config.vision.maxFood) checked.fullFood++;
        if (fast.me.cells.length > 1) checked.multi++;
        const f = fast.food[0];
        const b = fast.blobs[0];
        w.applyAction(id, {
          move: b && rand() < 0.5 ? Math.atan2(b.y - fast.me.y, b.x - fast.me.x) : f ? Math.atan2(f.y - fast.me.y, f.x - fast.me.x) : rand() * 6.28,
          split: rand() < 0.08 ? rand() * 6.28 : undefined,
          eject: rand() < 0.15 ? (b ? Math.atan2(b.y - fast.me.y, b.x - fast.me.x) : rand() * 6.28) : undefined,
        });
      }
    }
    w.step();
  }
  return checked;
}

test("a view is the same as the plain implementation's, in a crowd that fills it to the brim", () => {
  const checked = crowd({ seed: 3, players: 130, size: 900, ticks: 240 });
  assert.ok(checked.fullBlobs > 100, `only ${checked.fullBlobs} views had the maximum number of blobs`);
  assert.ok(checked.fullFood > 100, `only ${checked.fullFood} views had the maximum number of pellets`);
  assert.ok(checked.multi > 20, `only ${checked.multi} views were of a player with several cells`);
});

test("a view is the same as the plain implementation's in the open, where a player sees few others", () => {
  const checked = crowd({ seed: 8, players: 40, size: 3000, ticks: 400 });
  assert.ok(checked.views > 1000);
});

test("a view is the same with separation and a sparse world", () => {
  crowd({ seed: 5, players: 60, size: 1500, ticks: 300, over: { meanPartnershipSeconds: 4, killerGain: 0.5, food: { patchCapacity: 6 } } });
});

test("a view is the same when a player sees fewer pellets than it may, and when it may see none", () => {
  const w = new World(quiet({ vision: { maxBlobs: 3, maxFood: 5 } }), { seed: 2 });
  const me = w.addPlayer({ name: "me", x: 1000, y: 1000, mass: 100 });
  for (let i = 0; i < 6; i++) w.addPlayer({ name: `o${i}`, x: 1000 + 40 * i, y: 1100 });
  for (let i = 0; i < 12; i++) w._addPellet(1000 + 10 * i, 900, 1);
  w.step();
  const { fast, reference } = bothViews(w, me.id);
  assert.deepEqual(fast, reference);
  assert.equal(fast.blobs.length, 3);
  assert.equal(fast.food.length, 5);

  const empty = new World(quiet({ vision: { maxBlobs: 0, maxFood: 0 } }), { seed: 2 });
  const lone = empty.addPlayer({ name: "lone", x: 500, y: 500 });
  empty.addPlayer({ name: "other", x: 520, y: 500 });
  empty._addPellet(510, 510, 1);
  empty.step();
  const both = bothViews(empty, lone.id);
  assert.deepEqual(both.fast, both.reference);
  assert.deepEqual([both.fast.blobs, both.fast.food], [[], []]);
});

test("a pellet exactly at the edge of vision is seen, one a hair beyond it is not", () => {
  const w = new World(quiet(), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1000, y: 1000, mass: 100 });
  const V = CONFIG.vision.base + CONFIG.vision.perRadius * CONFIG.cell.radiusFactor * Math.sqrt(100); // 500
  w._addPellet(1000 + V, 1000, 1);
  w._addPellet(1000, 1000 + V + 0.001, 1);
  const { fast, reference } = bothViews(w, me.id);
  assert.deepEqual(fast, reference);
  assert.equal(fast.food.length, 1);
  assert.equal(fast.food[0].x, 1000 + V);
});

test("two views in a row are independent: nothing of the first is left in the second", () => {
  const w = new World(CONFIG, { seed: 4 });
  const ids = [];
  for (let i = 0; i < 30; i++) ids.push(w.addPlayer({ name: `p${i}`, x: 1400 + 15 * i, y: 1500 }).id);
  w.step();
  const first = w.buildView(ids[0]);
  const snapshot = JSON.stringify(first);
  for (const id of ids) w.buildView(id); // others reuse the scratch space
  assert.equal(JSON.stringify(first), snapshot, "a view that was handed out is not changed by later ones");
});

// ---- Nearest -------------------------------------------------------------------------------------

test("Nearest keeps the first k of a sort by key and then id", () => {
  const rand = lcg(99);
  // Many ties (few distinct keys), a spread of keys, all keys equal, one far outlier, and keys that are all ~0.
  const shapes = {
    ties: () => Math.floor(rand() * 12),
    spread: () => rand() * 250000,
    equal: () => 42,
    outlier: (i) => (i === 3 ? 1e9 : rand() * 100),
    tiny: () => rand() * 1e-9,
    zeros: () => 0,
    squares: () => Math.floor(rand() * 50) ** 2,
  };
  for (const [shape, keyOf] of Object.entries(shapes)) {
    for (const k of [0, 1, 2, 7, 60, 100]) {
      const near = new Nearest(k, 4); // a small start, so growing is exercised too
      for (let round = 0; round < 30; round++) {
        near.reset();
        const n = [0, 1, 2, 15, 16, 17, 60, 61, 200, 400][Math.floor(rand() * 10)];
        const items = [];
        for (let i = 0; i < n; i++) items.push({ id: 1 + i, key: keyOf(i) });
        for (let i = items.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [items[i], items[j]] = [items[j], items[i]];
        }
        for (const it of items) near.add(it.key, it.id, it);
        near.finish();
        const expected = [...items].sort((a, b) => a.key - b.key || a.id - b.id).slice(0, k);
        const got = Array.from({ length: near.count }, (_, i) => near.items[near.order[i]]);
        assert.deepEqual(got, expected, `${shape} k=${k} n=${n}`);
      }
    }
  }
});
