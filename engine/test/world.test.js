import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";

function merge(base, over) {
  if (over === undefined) return base;
  if (base === null || typeof base !== "object" || Array.isArray(base)) return over;
  const out = {};
  for (const k of Object.keys(base)) out[k] = merge(base[k], over[k]);
  return out;
}

// No food and no spawn protection, so one rule can be tested at a time.
const quiet = (over = {}) =>
  merge(merge(CONFIG, { food: { patchCapacity: 0 }, spawn: { protectionSeconds: 0 } }), over);

const run = (world, ticks) => {
  for (let i = 0; i < ticks; i++) world.step();
};

const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ${expected} ± ${tolerance}, got ${actual}`);

function duel(massA, massB, gap, over) {
  const w = new World(quiet(over), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: massA });
  const b = w.addPlayer({ name: "B", x: 1000 + gap, y: 1000, mass: massB });
  return { w, a, b };
}

test("the same seed and inputs give the same world", () => {
  const play = (seed) => {
    const w = new World(CONFIG, { seed });
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(w.addPlayer({ name: `p${i}` }).id);
    for (let t = 0; t < 200; t++) {
      if (t % 4 === 0) {
        for (const id of ids) {
          w.applyAction(id, {
            move: (id * 1.3 + t * 0.1) % 6.28,
            split: t % 40 === 0 ? 1 : undefined,
            eject: t % 24 === 0 ? 2 : undefined,
          });
        }
      }
      w.step();
    }
    return JSON.stringify(w.snapshot({ full: true }));
  };
  assert.equal(play(5), play(5));
  assert.notEqual(play(5), play(6));
});

test("a cell eats another that is 1.2x lighter when the centre is inside", () => {
  const { w, a, b } = duel(121, 100, 10);
  run(w, 1);
  assert.equal(w.players.has(b.id), false);
  assert.equal(a.kills, 1);
  near(w.mass(a), 221, 0.5, "eater takes all the prey's mass");
});

test("a cell does not eat below the 1.2x ratio", () => {
  const { w, b } = duel(119, 100, 10);
  run(w, 10);
  assert.equal(w.players.has(b.id), true);
});

test("the prey's centre must be inside the eater", () => {
  const { w, b } = duel(130, 100, 30); // radius of a 130 cell is about 22.8
  run(w, 1);
  assert.equal(w.players.has(b.id), true);
});

test("protected blobs can't be eaten until protection ends", () => {
  const { w, b } = duel(200, 100, 10, { spawn: { protectionSeconds: 3 } });
  run(w, 59);
  assert.equal(w.players.has(b.id), true, "still protected");
  run(w, 3);
  assert.equal(w.players.has(b.id), false, "eaten once protection is over");
});

test("upkeep is 0.00005 * M^1.5 per second on total mass", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 1000 });
  run(w, 20);
  near(1000 - w.mass(p), 0.00005 * 1000 ** 1.5, 0.01);
});

test("two players holding 500 each pay about 29% less upkeep than one holding 1000", () => {
  const loss = (mass) => {
    const w = new World(quiet(), { seed: 1 });
    const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass });
    run(w, 20);
    return mass - w.mass(p);
  };
  const saving = 1 - (2 * loss(500)) / loss(1000);
  near(saving, 0.293, 0.005);
});

test("splitting yourself does not reduce upkeep", () => {
  const total = (split) => {
    const w = new World(quiet(), { seed: 1 });
    const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 1000 });
    if (split) w.applyAction(p.id, { split: 0 });
    run(w, 20);
    assert.equal(p.cells.length, split ? 2 : 1);
    return w.mass(p);
  };
  near(total(true), total(false), 1e-6);
});

test("upkeep never shrinks a cell below the minimum mass", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 20 });
  run(w, 200);
  assert.equal(w.mass(p), 20);
});

test("split halves every cell of at least 60 and shoots the new half toward the angle", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  assert.equal(p.cells.length, 2);
  near(w.mass(p), 200, 0.1);
  const [parent, child] = p.cells;
  near(parent.mass, child.mass, 0.1);
  assert.ok(child.x > parent.x && child.vx > parent.vx, "child is ahead and faster");
  run(w, 10);
  assert.ok(child.x - parent.x > w.radius(parent.mass), "the pair has pulled apart");
});

test("split has a cooldown and a minimum mass", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  w.applyAction(p.id, { split: 0 });
  run(w, 5);
  assert.equal(p.cells.length, 2, "second split inside the cooldown is ignored");
  run(w, 20);
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  assert.equal(p.cells.length, 4, "cooldown over");
  run(w, 25);
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  assert.equal(p.cells.length, 4, "cells of 50 are below the minimum of 60");

  const small = new World(quiet(), { seed: 1 }).addPlayer({ name: "S", x: 500, y: 500, mass: 59 });
  assert.equal(small.cells.length, 1);
});

test("a player never has more than 8 cells", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 800 });
  for (let i = 0; i < 5; i++) {
    w.applyAction(p.id, { split: i });
    run(w, 25);
  }
  assert.equal(p.cells.length, 8);
});

test("split cells push apart, then drift together and merge after the recombine timer", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  w.applyAction(p.id, { split: 0 });
  run(w, 19 * 20);
  assert.equal(p.cells.length, 2, "still apart at 19 s");
  const [a, b] = p.cells;
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= w.radius(a.mass) + w.radius(b.mass) - 1e-6, "no overlap");
  run(w, 6 * 20);
  assert.equal(p.cells.length, 1, "recombined by 25 s");
  near(w.mass(p), 200, 5);
});

test("eject pays 12 and the pellet carries 10", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  near(w.mass(p), 88, 0.05);
  assert.equal(w.moving.size, 1);
  const pellet = [...w.moving.values()][0];
  assert.equal(pellet.mass, 10);
  assert.equal(pellet.owner, p.id);
});

// giftCooldown (5 s) is now the binding wait between ejects. These are the original assertions about
// the 0.2 s floor, which still holds on its own when giftCooldown is switched off.
test("eject has a cooldown and needs 40 mass", () => {
  const w = new World(quiet({ eject: { giftCooldown: 0 } }), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  w.applyAction(p.id, { eject: 0 });
  run(w, 2);
  assert.equal(w.moving.size, 1, "second eject inside 0.2 s is ignored");
  run(w, 3);
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  assert.equal(w.moving.size, 2, "after the cooldown it fires again");

  const low = new World(quiet(), { seed: 1 });
  const q = low.addPlayer({ name: "Q", x: 1500, y: 1500, mass: 39 });
  low.applyAction(q.id, { eject: 0 });
  run(low, 1);
  assert.equal(low.moving.size, 0);
  near(low.mass(q), 39, 0.01);
});

test("an ejected pellet travels about 150 units and then rests", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w.applyAction(p.id, { eject: 0 });
  run(w, 25);
  assert.equal(w.moving.size, 0);
  const rested = [...w.patches.flatMap((patch) => [...patch.pellets.values()])];
  assert.equal(rested.length, 1);
  const travelled = rested[0].x - (1500 + w.radius(88) + 4);
  assert.ok(travelled > 140 && travelled < 175, `travelled ${travelled}`);
  assert.equal(rested[0].y, 1500);
});

test("whoever touches an ejected pellet absorbs it, and both sides see an absorbed event", () => {
  const w = new World(quiet(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  w.applyAction(a.id, { eject: 0 });
  run(w, 12);
  near(w.mass(b), 124, 0.1); // a different player gains giftBenefit (24), not the pellet's own 10
  near(w.mass(a), 88, 0.1);
  const seen = w.buildView(b.id).events.filter((e) => e.type === "absorbed");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].owner, w.publicId(a.id));
  assert.equal(seen[0].by, w.publicId(b.id));
  assert.equal(seen[0].mass, 24, "the event reports what the absorber gained");
  assert.equal(w.buildView(a.id).events.filter((e) => e.type === "absorbed").length, 1);
});

// ---- gifts: a prisoner's dilemma, and no way to farm yourself -------------------------------------

// Two blobs 100 apart, no food and no upkeep, so only the pellets move any mass. Each one that gives
// ejects straight at the other. Returns the change in mass of [A, B].
function exchange(aGives, bGives, over = {}) {
  const w = new World(quiet({ upkeep: { coefficient: 0 }, ...over }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  if (aGives) w.applyAction(a.id, { eject: 0 });
  if (bGives) w.applyAction(b.id, { eject: Math.PI });
  run(w, 60);
  return [w.mass(a) - 100, w.mass(b) - 100];
}

test("giving is a prisoner's dilemma: temptation 24 > reward 12 > punishment 0 > sucker -12, and 2R > T + S", () => {
  const [bothA, bothB] = exchange(true, true);
  const [suckerA, temptedB] = exchange(true, false);
  const [temptedA, suckerB] = exchange(false, true);
  const [neitherA, neitherB] = exchange(false, false);
  const T = temptedB;
  const R = bothA;
  const P = neitherA;
  const S = suckerA;
  near(T, 24, 0.001, "T");
  near(R, 12, 0.001, "R");
  near(P, 0, 0.001, "P");
  near(S, -12, 0.001, "S");
  assert.ok(T > R && R > P && P > S, `T ${T} > R ${R} > P ${P} > S ${S}`);
  assert.ok(2 * R > T + S, "mutual giving beats taking turns at being exploited");
  near(bothB, R, 0.001);
  near(neitherB, P, 0.001);
  near(temptedA, T, 0.001);
  near(suckerB, S, 0.001);
});

test("the payoffs follow giftCost and giftBenefit in the config", () => {
  const [sucker, tempted] = exchange(true, false, { eject: { giftCost: 20, giftBenefit: 31 } });
  near(sucker, -20, 0.001);
  near(tempted, 31, 0.001);
});

test("self-feeding never gains mass: re-absorbing your own pellet returns less than it cost", () => {
  const w = new World(quiet({ upkeep: { coefficient: 0 } }), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w.applyAction(p.id, { eject: 0 });
  run(w, 30);
  const pellet = [...w.patches.flatMap((patch) => [...patch.pellets.values()])].find((q) => q.owner === p.id);
  assert.ok(pellet, "the pellet is on the ground");
  assert.equal(pellet.mass, CONFIG.eject.pelletMass);
  p.cells[0].x = pellet.x;
  p.cells[0].y = pellet.y;
  w.drainLifecycle();
  run(w, 1);
  near(w.mass(p), 100 - CONFIG.eject.giftCost + CONFIG.eject.pelletMass, 1e-9, "gets back 10, not 24");
  assert.ok(w.mass(p) < 100);
  assert.equal(w.buildView(p.id).events.filter((e) => e.type === "absorbed").length, 0, "no event for your own pellet");
});

test("self-feeding between your own cells is still self-feeding", () => {
  const w = new World(quiet({ upkeep: { coefficient: 0 } }), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 110 });
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  assert.equal(p.cells.length, 2);
  const before = w.mass(p);
  w.applyAction(p.id, { eject: 0 }); // both cells are over the minimum, so both eject
  run(w, 30);
  const own = () => [...w.patches.flatMap((patch) => [...patch.pellets.values()])].filter((q) => q.owner === p.id);
  while (own().length > 0) {
    const q = own()[0];
    p.cells[0].x = q.x;
    p.cells[0].y = q.y;
    run(w, 1); // whichever of the player's own cells covers it absorbs it
  }
  assert.ok(w.mass(p) < before, `${w.mass(p)} should be below ${before}`);
  near(w.mass(p), before - 2 * (CONFIG.eject.giftCost - CONFIG.eject.pelletMass), 1e-6, "two pellets, each 2 short of its cost");
});

test("a player can eject again only once giftCooldown has passed", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  const ejected = () => [...w.patches.flatMap((patch) => [...patch.pellets.values()])].filter((q) => q.owner === p.id).length;
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  assert.equal(ejected(), 1);
  const ticks = CONFIG.eject.giftCooldown * CONFIG.tickRate;
  run(w, ticks - 2); // the eject happened on tick 0; this is tick 99
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  assert.equal(ejected(), 1, "still inside the 5 s");
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  assert.equal(ejected(), 2, "5 s after the first one it fires");
});

test("the cooldown is per player: one player's eject does not delay another's", () => {
  const w = new World(quiet(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 2000, y: 2000, mass: 100 });
  w.applyAction(a.id, { eject: 0 });
  run(w, 3);
  w.applyAction(b.id, { eject: 0 });
  run(w, 1);
  near(w.mass(b), 88, 0.05);
});

test("a cell absorbs food inside its radius", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w._addPellet(1510, 1500, 1);
  w._addPellet(1600, 1500, 1);
  run(w, 1);
  near(w.mass(p), 101, 0.05);
});

test("patches regrow logistically: an empty patch slowly, a half-full one fastest, never past capacity", () => {
  const w = new World(CONFIG, { seed: 2 });
  const strip = (patch, keep) => {
    const all = [...patch.pellets.values()];
    for (const pellet of all.slice(keep)) w._removePellet(pellet);
  };
  strip(w.patches[0], 0);
  strip(w.patches[1], 15);
  assert.equal(w.patches[0].food, 0);
  assert.equal(w.patches[1].food, 15);
  run(w, 100);
  const emptyGrowth = w.patches[0].food;
  const halfGrowth = w.patches[1].food - 15;
  assert.ok(halfGrowth > 3 * Math.max(emptyGrowth, 1), `half-full ${halfGrowth} vs empty ${emptyGrowth}`);
  run(w, 400);
  assert.ok(w.patches[0].food > 0, "the seed rate revives an emptied patch");
  run(w, 2000);
  for (const patch of w.patches) assert.ok(patch.food <= CONFIG.food.patchCapacity);
  assert.equal(w.patches[0].food, CONFIG.food.patchCapacity);
});

test("a blob only sees cells whose edge is within its vision, nearest first", () => {
  const w = new World(quiet(), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1000, y: 1000, mass: 100 }); // vision 400 + 5 * 20 = 500
  const far = w.addPlayer({ name: "far", x: 1700, y: 1000, mass: 100 });
  const edge = w.addPlayer({ name: "edge", x: 1515, y: 1000, mass: 100 }); // 515 away, edge at 495
  const close = w.addPlayer({ name: "close", x: 1450, y: 1000, mass: 100 });
  const view = w.buildView(me.id);
  assert.deepEqual(
    view.blobs.map((b) => b.owner),
    [w.publicId(close.id), w.publicId(edge.id)],
  );
  assert.ok(!view.blobs.some((b) => b.owner === w.publicId(far.id)));
  assert.equal(view.me.id, w.publicId(me.id));
  assert.equal(view.me.cells.length, 1);
  assert.equal(view.world.width, CONFIG.world.width);
});

test("views cap the number of blobs and food items and keep the nearest", () => {
  const w = new World(quiet({ vision: { maxBlobs: 3, maxFood: 4 } }), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1000, y: 1000, mass: 100 });
  const others = [];
  for (let i = 1; i <= 6; i++) others.push(w.addPlayer({ name: `o${i}`, x: 1000 + i * 50, y: 1000, mass: 100 }));
  for (let i = 1; i <= 9; i++) w._addPellet(1000, 1000 + i * 30, 1);
  const view = w.buildView(me.id);
  assert.deepEqual(
    view.blobs.map((b) => b.owner),
    others.slice(0, 3).map((o) => w.publicId(o.id)),
  );
  assert.deepEqual(
    view.food.map((f) => f.y),
    [1030, 1060, 1090, 1120],
  );
});

test("owner ids are opaque, stable for a life and new after respawn", () => {
  const w = new World(quiet(), { seed: 9 });
  const me = w.addPlayer({ name: "me", x: 1000, y: 1000, mass: 100 });
  const other = w.addPlayer({ name: "o", x: 1100, y: 1000, mass: 100 });
  const first = w.buildView(me.id).blobs[0].owner;
  run(w, 5);
  assert.equal(w.buildView(me.id).blobs[0].owner, first);
  assert.notEqual(first, String(other.id));
  w.removePlayer(other.id);
  const again = w.addPlayer({ name: "o", x: 1100, y: 1000, mass: 100 });
  const second = w.buildView(me.id).blobs[0].owner;
  assert.notEqual(second, first);
  assert.equal(second, w.publicId(again.id));
});

test("events are visible only inside vision (or when they involve you) and are drained by a view", () => {
  const w = new World(quiet(), { seed: 1 });
  const me = w.addPlayer({ name: "me", x: 1000, y: 1000, mass: 100 });
  const near1 = w.addPlayer({ name: "near", x: 1300, y: 1000, mass: 100 });
  const far1 = w.addPlayer({ name: "far", x: 2500, y: 2500, mass: 100 });
  w.applyAction(near1.id, { eject: 0 });
  w.applyAction(far1.id, { eject: 0 });
  w.applyAction(me.id, { split: 0 });
  run(w, 1);
  const events = w.buildView(me.id).events;
  const owners = events.map((e) => `${e.type}:${e.owner}`).sort();
  assert.deepEqual(owners, [`eject:${w.publicId(near1.id)}`, `split:${w.publicId(me.id)}`].sort());
  assert.ok(events.every((e) => typeof e.x === "number" && typeof e.angle === "number"));
  assert.equal(w.buildView(me.id).events.length, 0, "drained");
});

test("a kill is eating a player's last cell, and the death record names the killer", () => {
  const w = new World(quiet(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 600 });
  const b = w.addPlayer({ name: "B", x: 2000, y: 2000, mass: 200 });
  w.applyAction(b.id, { split: 0 });
  run(w, 1);
  assert.equal(b.cells.length, 2);
  w.drainLifecycle();

  const [first, second] = b.cells;
  a.cells[0].x = first.x;
  a.cells[0].y = first.y;
  run(w, 1);
  assert.equal(b.cells.length, 1);
  assert.equal(a.kills, 0, "one of two cells is not a kill");
  assert.equal(w.players.has(b.id), true);

  a.cells[0].x = second.x;
  a.cells[0].y = second.y;
  run(w, 1);
  assert.equal(a.kills, 1);
  assert.equal(w.players.has(b.id), false);
  const died = w.drainLifecycle().find((r) => r.type === "died");
  assert.equal(died.playerId, b.id);
  assert.equal(died.cause, "eaten");
  assert.equal(died.killerId, a.id);
  assert.ok(died.stats.peakMass >= 200);
  assert.ok(Array.isArray(died.stats.trace));
});

test("removePlayer records the cause, and stats track peak mass and a 30 s trace", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w._addPellet(1500, 1500, 50);
  run(w, 100);
  assert.equal(p.trace.length, 10);
  assert.equal(p.trace[0].length, 4);
  assert.ok(p.peakMass >= 149);
  run(w, 700);
  assert.equal(p.trace.length, 60, "only the last 30 s are kept");
  w.drainLifecycle();
  w.removePlayer(p.id, "fault");
  const died = w.drainLifecycle()[0];
  assert.equal(died.cause, "fault");
  assert.equal(died.stats.trace.length, 60);
  assert.ok(died.stats.ageSeconds > 39);
});

test("snapshot deltas reproduce the static pellet field", () => {
  const w = new World(CONFIG, { seed: 3 });
  for (let i = 0; i < 20; i++) w.addPlayer({ name: `p${i}` });
  const client = new Map();
  const apply = (s) => {
    if (s.full) client.clear();
    for (const [id, x, y, m] of s.pAdd) client.set(id, [x, y, m]);
    for (const id of s.pDel) client.delete(id);
  };
  apply(w.snapshot({ full: true }));
  for (let t = 1; t <= 400; t++) {
    if (t % 4 === 0) {
      for (const p of w.players.values()) {
        w.applyAction(p.id, { move: (p.id * 0.7 + t * 0.05) % 6.28, eject: t % 40 === 0 ? 1 : undefined });
      }
    }
    w.step();
    if (t % 2 === 0) apply(w.snapshot());
  }
  apply(w.snapshot());
  const truth = [];
  for (const patch of w.patches) for (const p of patch.pellets.values()) if (!p.moving) truth.push(p.id);
  assert.deepEqual([...client.keys()].sort((x, y) => x - y), truth.sort((x, y) => x - y));
  const snap = w.snapshot({ full: true });
  assert.equal(snap.pAdd.length, truth.length);
  assert.equal(snap.cells.length, w.cells.size);
});

test("cells stay inside the walls", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 2900, y: 100, mass: 100 });
  w.applyAction(p.id, { move: -Math.PI / 4 }); // up and to the right
  run(w, 400);
  const c = p.cells[0];
  const r = w.radius(c.mass);
  assert.ok(c.x <= CONFIG.world.width - r + 1e-9 && c.y >= r - 1e-9);
});

test("a call that returns nothing keeps the last move; an action without move stops", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  w.applyAction(p.id, { move: 0 });
  run(w, 4);
  const x1 = p.cells[0].x;
  w.applyAction(p.id, null);
  run(w, 4);
  assert.ok(p.cells[0].x > x1, "kept moving");
  w.applyAction(p.id, { eject: 1 });
  run(w, 1);
  const x2 = p.cells[0].x;
  run(w, 4);
  near(p.cells[0].x, x2, 1e-9, "no move means stop");
});

test("soak: 150 players acting randomly keep every invariant", (t) => {
  const w = new World(CONFIG, { seed: 11 });
  for (let i = 0; i < 150; i++) w.addPlayer({ name: `p${i}` });
  let seed = 123;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let viewMs = 0;
  const started = performance.now();
  for (let tick = 1; tick <= 400; tick++) {
    if (tick % 4 === 0) {
      const t0 = performance.now();
      for (const p of [...w.players.values()]) {
        const view = w.buildView(p.id);
        assert.ok(view.blobs.length <= CONFIG.vision.maxBlobs && view.food.length <= CONFIG.vision.maxFood);
        const f = view.food[0];
        const move = f ? Math.atan2(f.y - view.me.y, f.x - view.me.x) : rand() * 6.28;
        w.applyAction(p.id, {
          move,
          split: rand() < 0.03 ? rand() * 6.28 : undefined,
          eject: rand() < 0.05 ? rand() * 6.28 : undefined,
        });
      }
      viewMs += performance.now() - t0;
    }
    w.step();
    if (tick % 50 === 0) {
      let cells = 0;
      for (const p of w.players.values()) {
        assert.ok(p.cells.length >= 1 && p.cells.length <= CONFIG.cell.maxCells);
        for (const c of p.cells) {
          cells++;
          assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.mass));
          assert.ok(c.mass >= CONFIG.cell.minMass - 1e-9, `mass ${c.mass}`);
          const r = w.radius(c.mass);
          assert.ok(c.x >= r - 1e-6 && c.x <= CONFIG.world.width - r + 1e-6);
          assert.ok(c.y >= r - 1e-6 && c.y <= CONFIG.world.height - r + 1e-6);
        }
      }
      assert.equal(cells, w.cells.size);
      for (const patch of w.patches) assert.ok(patch.food <= CONFIG.food.patchCapacity);
    }
  }
  const total = performance.now() - started;
  t.diagnostic(`400 ticks, 150 players: ${(total / 400).toFixed(2)} ms/tick overall, ${(viewMs / 100).toFixed(1)} ms per round of views`);
});
