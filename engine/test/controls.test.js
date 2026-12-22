// The experimental controls: killerGain, meanPartnershipSeconds and the `spare` action. Each is
// tested on its own, and the defaults are tested against the engine as it was before they existed.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CONFIG } from "@arena/shared";
import { World, mulberry32 } from "../src/index.js";
import { duel, near, quiet, run } from "./helpers.js";

const TICKS_PER_SECOND = CONFIG.tickRate;

// A small arena in which everyone is always inside everyone else's vision.
const SMALL = { world: { width: 600, height: 600 } };

// ---- defaults ------------------------------------------------------------------------------------

test("the controls default to the plain game", () => {
  assert.equal(CONFIG.killerGain, 1);
  assert.equal(CONFIG.meanPartnershipSeconds, Infinity);
});

// Everything a strategy or a spectator could see, hashed, for a busy game that uses splits, gifts,
// chases and kills. The two fingerprints below were recorded from the engine of commit aaec7af,
// which had neither control. If a rule is changed on purpose, this is the test that says so:
// regenerate the fingerprints then, and say why.
function fingerprint(seed, players, ticks) {
  const w = new World(CONFIG, { seed });
  const hash = createHash("sha256");
  const feed = (x) => hash.update(JSON.stringify(x) + "\n");
  w.onEvent = (ev) => feed(["ev", ev.type, ev.owner, ev.by ?? null, Math.round(ev.x * 100), Math.round(ev.y * 100), ev.mass ?? null, ev.angle ?? null]);
  const ids = [];
  for (let i = 0; i < players; i++) ids.push(w.addPlayer({ name: `p${i}` }).id);
  let s = seed * 7919 + 13;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let t = 1; t <= ticks; t++) {
    if (t % 4 === 0) {
      for (const id of ids) {
        if (!w.players.has(id)) continue;
        const view = w.buildView(id);
        feed(["view", t, view]);
        const f = view.food[0];
        const b = view.blobs[0];
        const move = b && rand() < 0.5 ? Math.atan2(b.y - view.me.y, b.x - view.me.x) : f ? Math.atan2(f.y - view.me.y, f.x - view.me.x) : rand() * 6.28;
        w.applyAction(id, {
          move,
          split: rand() < 0.04 ? rand() * 6.28 : undefined,
          eject: rand() < 0.12 ? (b ? Math.atan2(b.y - view.me.y, b.x - view.me.x) : rand() * 6.28) : undefined,
        });
      }
    }
    w.step();
    if (t % 100 === 0) feed(["snap", w.snapshot({ full: true })]);
  }
  for (const p of w.players.values()) feed(["end", p.id, p.kills, p.cells.map((c) => [c.x, c.y, c.mass])]);
  feed(["life", w.drainLifecycle().map((r) => [r.type, r.playerId, r.cause ?? null, r.killerId ?? null, r.tick])]);
  return hash.digest("hex").slice(0, 16);
}

test("at their defaults the controls leave the game exactly as the engine made it before they existed", () => {
  assert.equal(fingerprint(2, 40, 1200), "0670ead543292924");
  assert.equal(fingerprint(4, 100, 1200), "5ed4520849d93b74");
});

test("a config that went through JSON (Infinity became null) or lacks the controls is the plain game", () => {
  const stripped = { ...CONFIG };
  delete stripped.killerGain;
  delete stripped.meanPartnershipSeconds;
  const viaJson = { ...CONFIG, meanPartnershipSeconds: JSON.parse(JSON.stringify({ x: Infinity })).x };
  for (const cfg of [stripped, viaJson]) {
    const w = new World(cfg, { seed: 1 });
    assert.equal(w.killerGain, 1);
    assert.equal(w.separation, false);
  }
});

test("a control outside its range is refused", () => {
  for (const bad of [-0.1, 1.1, Number.NaN, "half"]) {
    assert.throws(() => new World(quiet({ killerGain: bad })), RangeError, `killerGain ${bad}`);
  }
  for (const bad of [0, -5, Number.NaN, "soon"]) {
    assert.throws(() => new World(quiet({ meanPartnershipSeconds: bad })), RangeError, `meanPartnershipSeconds ${bad}`);
  }
  for (const ok of [0, 0.25, 1]) new World(quiet({ killerGain: ok }));
  for (const ok of [0.05, 15, Infinity]) new World(quiet({ meanPartnershipSeconds: ok }));
});

// ---- killerGain ----------------------------------------------------------------------------------

test("killerGain: the prey is always removed and the killer receives that share of its mass", () => {
  for (const g of [0, 0.25, 0.5, 0.75, 1]) {
    const { w, a, b } = duel(121, 100, 10, { killerGain: g });
    run(w, 1);
    assert.equal(w.players.has(b.id), false, `prey removed at ${g}`);
    assert.equal(a.kills, 1, `still counts as a kill at ${g}`);
    near(w.mass(a), 121 + 100 * g, 0.5, `killer at ${g}`);
  }
});

test("killerGain: whatever the killer does not receive disappears from the world", () => {
  const total = (w) => [...w.cells.values()].reduce((m, c) => m + c.mass, 0);
  for (const g of [0, 0.25, 0.5, 1]) {
    const { w } = duel(121, 100, 10, { killerGain: g, upkeep: { coefficient: 0 } });
    const before = total(w);
    run(w, 1);
    near(before - total(w), 100 * (1 - g), 1e-9, `mass lost at ${g}`);
  }
});

test("killerGain applies to each cell that is eaten, and only the last one is a kill", () => {
  const w = new World(quiet({ killerGain: 0.5, upkeep: { coefficient: 0 } }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 600 });
  const b = w.addPlayer({ name: "B", x: 2000, y: 2000, mass: 200 });
  w.applyAction(b.id, { split: 0 });
  run(w, 1);
  const eaten = [];
  w.onEvent = (ev) => {
    if (ev.type === "eaten") eaten.push(ev);
  };
  for (const cell of [...b.cells]) {
    a.cells[0].x = cell.x;
    a.cells[0].y = cell.y;
    run(w, 1);
  }
  assert.equal(b.cells.length, 0);
  assert.deepEqual(eaten.map((e) => [e.victimMass, e.gain, e.kill]), [[100, 50, false], [100, 50, true]]);
  near(w.mass(a), 700, 1e-9, "600 plus half of 200");
  assert.equal(a.kills, 1);
});

test("killerGain does not touch merging your own cells", () => {
  const w = new World(quiet({ killerGain: 0, upkeep: { coefficient: 0 } }), { seed: 1 });
  const p = w.addPlayer({ name: "P", x: 1500, y: 1500, mass: 400 });
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  assert.equal(p.cells.length, 2);
  run(w, 25 * TICKS_PER_SECOND);
  assert.equal(p.cells.length, 1, "recombined");
  near(w.mass(p), 400, 1e-9, "nothing lost in the merge");
});

test("killerGain does not touch food or gifts", () => {
  const w = new World(quiet({ killerGain: 0, upkeep: { coefficient: 0 } }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  w._addPellet(1100, 1005, CONFIG.food.pelletMass); // a bite of ordinary food under B
  w.applyAction(a.id, { eject: 0 });
  run(w, 60);
  assert.equal(b.foodMass, CONFIG.food.pelletMass);
  near(w.mass(b), 100 + CONFIG.food.pelletMass + CONFIG.eject.giftBenefit, 1e-9, "food and a gift are worth what they always were");
});

test("what a kill gave, and what the prey held, reach tools but not strategies", () => {
  const { w, a, b } = duel(121, 100, 10, { killerGain: 0.5 });
  const seen = [];
  w.onEvent = (ev) => seen.push(ev);
  run(w, 1);
  const eaten = seen.find((e) => e.type === "eaten");
  assert.equal(eaten.victimMass, 100);
  assert.equal(eaten.gain, 50);
  assert.equal(eaten.kill, true);
  const view = w.buildView(a.id);
  const event = view.events.find((e) => e.type === "eaten");
  assert.deepEqual(Object.keys(event).sort(), ["by", "owner", "type", "x", "y"], "views carry only what they always did");
  assert.equal(b.dead, true);
});

// ---- meanPartnershipSeconds ----------------------------------------------------------------------

test("meanPartnershipSeconds: at Infinity nobody is ever separated and ids never change", () => {
  const w = new World(quiet(), { seed: 3 });
  const seen = [];
  w.onEvent = (ev) => seen.push(ev.type);
  for (let i = 0; i < 20; i++) w.addPlayer({ name: `p${i}` });
  const ids = [...w.players.values()].map((p) => p.pub);
  run(w, 300 * TICKS_PER_SECOND);
  assert.deepEqual([...w.players.values()].map((p) => p.pub), ids);
  assert.equal(seen.includes("separated"), false);
  assert.equal(w.usedPub.size, 0, "nothing to remember when ids are never reissued");
});

test("meanPartnershipSeconds: the waits between separations are exponential with that mean", () => {
  const mean = 5;
  const w = new World(quiet({ meanPartnershipSeconds: mean, upkeep: { coefficient: 0 } }), { seed: 3 });
  const last = new Map();
  const waits = [];
  w.onEvent = (ev) => {
    if (ev.type !== "separated") return;
    const now = ev.tick + 1;
    waits.push((now - (last.get(ev.owner) ?? 0)) / TICKS_PER_SECOND);
    last.set(ev.owner, now);
  };
  for (let i = 0; i < 50; i++) w.addPlayer({ name: `p${i}` });
  run(w, 600 * TICKS_PER_SECOND);

  const n = waits.length;
  assert.ok(n > 5000, `${n} waits`);
  const avg = waits.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(waits.reduce((s, x) => s + (x - avg) ** 2, 0) / (n - 1));
  const above = (k) => waits.filter((x) => x > k * mean).length / n;
  near(avg, mean, 0.3, "mean wait");
  near(sd / avg, 1, 0.06, "an exponential's standard deviation equals its mean");
  near(above(1), Math.exp(-1), 0.03, "share of waits longer than the mean");
  near(above(3), Math.exp(-3), 0.015, "share of waits longer than three means");
  assert.ok(Math.min(...waits) >= 1 / TICKS_PER_SECOND, "never sooner than one tick");
});

test("separation moves a player to a free random place under a new id and keeps its mass", () => {
  const w = new World(quiet({ meanPartnershipSeconds: 8, upkeep: { coefficient: 0 } }), { seed: 4 });
  const players = [];
  for (let i = 0; i < 40; i++) players.push(w.addPlayer({ name: `p${i}` }));
  const issued = new Set(players.map((p) => p.pub));
  const events = [];
  const quadrants = new Set();
  const { margin } = CONFIG.spawn;
  w.onEvent = (ev) => {
    if (ev.type !== "separated") return;
    const p = w.players.get(ev.owner);
    events.push(ev);
    assert.notEqual(ev.newPub, ev.ownerPub, "a new id");
    assert.equal(p.pub, ev.newPub);
    assert.equal(issued.has(ev.newPub), false, "an id is never used twice");
    issued.add(ev.newPub);
    assert.equal(p.cells.length, 1);
    near(p.cells[0].x, ev.x, 1e-9);
    near(p.cells[0].y, ev.y, 1e-9);
    assert.ok(Math.hypot(ev.x - ev.fromX, ev.y - ev.fromY) > 0, "it moved");
    assert.ok(ev.x >= margin && ev.x <= CONFIG.world.width - margin && ev.y >= margin && ev.y <= CONFIG.world.height - margin);
    const r = w.radius(ev.mass);
    for (const c of w.cells.values()) {
      if (c.player === p) continue;
      assert.ok(Math.hypot(c.x - ev.x, c.y - ev.y) > r + w.radius(c.mass), "free: touching nobody");
    }
    quadrants.add(`${ev.x < 1500}${ev.y < 1500}`);
  };
  run(w, 240 * TICKS_PER_SECOND);
  assert.ok(events.length > 800, `${events.length} separations`);
  assert.equal(quadrants.size, 4, "all over the arena");
  for (const p of players) near(w.mass(p), 100, 1e-9, "mass kept: nothing but separations happened");
  assert.equal(w.usedPub.size, issued.size);
  for (const p of players) {
    const view = w.buildView(p.id);
    assert.equal(view.me.id, p.pub);
    assert.equal(view.events.some((e) => e.type === "separated"), false, "strategies are never told");
  }
});

test("after a separation the others see the same blob under a new id, and never the old one", () => {
  const w = new World(quiet({ ...SMALL, meanPartnershipSeconds: 1e6, upkeep: { coefficient: 0 } }), { seed: 5 });
  const o = w.addPlayer({ name: "O", x: 300, y: 300, mass: 100 });
  const t = w.addPlayer({ name: "T", x: 330, y: 300, mass: 150 });
  run(w, 1);
  const before = w.buildView(o.id).blobs;
  assert.equal(before.length, 1);
  const oldId = before[0].owner;
  assert.equal(oldId, t.pub);

  w.applyAction(t.id, { eject: 0 });
  t.separateAt = w.tick + 1; // due at the end of the very step in which it throws a pellet
  run(w, 1);
  assert.notEqual(t.pub, oldId);

  const view = w.buildView(o.id);
  assert.equal(view.blobs.length, 1);
  assert.equal(view.blobs[0].owner, t.pub);
  assert.equal(view.blobs[0].mass, 150 - CONFIG.eject.giftCost, "same mass: only the pellet it threw came off");
  assert.ok(Math.hypot(view.blobs[0].x - before[0].x, view.blobs[0].y - before[0].y) > 1, "somewhere else");
  assert.notEqual(view.blobs[0].owner, oldId);
  const thrown = view.events.find((e) => e.type === "eject");
  assert.equal(thrown.owner, oldId, "an event keeps the id it happened under");

  const own = w.buildView(t.id);
  assert.equal(own.me.id, t.pub);
  assert.equal(own.events.find((e) => e.type === "eject").owner, t.pub, "you always appear as yourself");
});

test("a separation can't launder a gift: the pellet is still its giver's, whoever it is now called", () => {
  const w = new World(quiet({ ...SMALL, meanPartnershipSeconds: 1e6, upkeep: { coefficient: 0 } }), { seed: 5 });
  const g = w.addPlayer({ name: "G", x: 250, y: 300, mass: 100 });
  const r = w.addPlayer({ name: "R", x: 350, y: 300, mass: 100 });
  const thenG = g.pub;
  w.applyAction(g.id, { eject: 0 });
  run(w, 2);
  g.separateAt = w.tick + 1;
  run(w, 1);
  assert.notEqual(g.pub, thenG);
  g.cells[0].x = 550; // out of the pellet's way, wherever the separation put it
  g.cells[0].y = 550;
  run(w, 40);

  near(w.mass(r), 124, 1e-6, "a different player still gains giftBenefit");
  near(w.mass(g), 88, 1e-6);
  const got = w.buildView(r.id).events.find((e) => e.type === "absorbed");
  assert.equal(got.owner, thenG, "the receiver saw the gift come from the id that threw it");
  assert.equal(got.by, r.pub);
  const sent = w.buildView(g.id).events.find((e) => e.type === "absorbed");
  assert.equal(sent.owner, g.pub, "and the giver sees it as its own");
  assert.equal(sent.by, r.pub);

  // The same giver coming back for its own pellet gets only pelletMass, under any id.
  const lone = new World(quiet({ ...SMALL, meanPartnershipSeconds: 1e6, upkeep: { coefficient: 0 } }), { seed: 5 });
  const x = lone.addPlayer({ name: "X", x: 250, y: 300, mass: 100 });
  lone.applyAction(x.id, { eject: 0 });
  run(lone, 2);
  x.separateAt = lone.tick + 1;
  run(lone, 1);
  x.cells[0].x = 550;
  x.cells[0].y = 550;
  run(lone, 40);
  const pellet = lone.patches.flatMap((patch) => [...patch.pellets.values()])[0];
  assert.equal(pellet.owner, x.id);
  x.cells[0].x = pellet.x;
  x.cells[0].y = pellet.y;
  run(lone, 1);
  near(lone.mass(x), 98, 1e-6, "88 plus the pellet's own 10, not 24");
  assert.equal(lone.buildView(x.id).events.some((e) => e.type === "absorbed"), false, "no gift event for feeding yourself");
});

test("separation draws from its own random stream", () => {
  const seed = 7;
  const w = new World(quiet({ meanPartnershipSeconds: 3 }), { seed });
  for (let i = 0; i < 5; i++) w.addPlayer({ name: `p${i}`, x: 400 + i * 500, y: 1500 });
  let separations = 0;
  w.onEvent = (ev) => {
    if (ev.type === "separated") separations++;
  };
  run(w, 60 * TICKS_PER_SECOND);
  assert.ok(separations > 50, `${separations} separations`);
  assert.equal(w.rng(), mulberry32(seed)(), "the stream that grows food and spawns players has not been touched");
});

test("the same seed gives the same separations, and another seed gives different ones", () => {
  const trace = (seed) => {
    const w = new World({ ...CONFIG, meanPartnershipSeconds: 6, killerGain: 0.5 }, { seed });
    const log = [];
    w.onEvent = (ev) => {
      if (ev.type === "separated") log.push([ev.tick, ev.owner, ev.newPub, ev.x, ev.y]);
    };
    const ids = [];
    for (let i = 0; i < 20; i++) ids.push(w.addPlayer({ name: `p${i}` }).id);
    for (let t = 1; t <= 600; t++) {
      if (t % 4 === 0) {
        for (const id of ids) {
          if (!w.players.has(id)) continue;
          const view = w.buildView(id);
          const f = view.food[0];
          w.applyAction(id, { move: f ? Math.atan2(f.y - view.me.y, f.x - view.me.x) : 1, spare: view.blobs.slice(0, 3).map((b) => b.owner) });
        }
      }
      w.step();
    }
    return JSON.stringify([log, w.snapshot({ full: true })]);
  };
  assert.equal(trace(5), trace(5));
  assert.notEqual(trace(5), trace(6));
});

// ---- spare ---------------------------------------------------------------------------------------

test("spare: a cell won't eat an id it has promised to spare, and still eats everyone else", () => {
  const w = new World(quiet(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 200 });
  const b = w.addPlayer({ name: "B", x: 1010, y: 1000, mass: 100 });
  const c = w.addPlayer({ name: "C", x: 2000, y: 2000, mass: 200 });
  const d = w.addPlayer({ name: "D", x: 2010, y: 2000, mass: 100 });
  w.applyAction(a.id, { spare: [b.pub] });
  w.applyAction(c.id, { spare: [b.pub] }); // an id that isn't in reach changes nothing
  run(w, 20);
  assert.equal(w.players.has(b.id), true, "A keeps its promise");
  assert.equal(w.players.has(d.id), false, "C has made no promise about D");
  assert.equal(c.kills, 1);
  assert.equal(a.kills, 0);
});

test("spare is a promise by the one who makes it, not a shield", () => {
  const w = new World(quiet(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 200 });
  const b = w.addPlayer({ name: "B", x: 1020, y: 1000, mass: 100 });
  const d = w.addPlayer({ name: "D", x: 1046, y: 1000, mass: 200 }); // reaches B, and even grown by the meal, not A
  w.applyAction(a.id, { spare: [b.pub] });
  run(w, 3);
  assert.equal(w.players.has(b.id), false, "D hasn't promised anything");
  assert.equal(d.kills, 1);
  assert.equal(a.kills, 0);
});

test("spare is a standing order: it holds until the next action, and a missing list clears it", () => {
  const { w, a, b } = duel(200, 100, 10);
  w.applyAction(a.id, { spare: [b.pub] });
  run(w, 10);
  assert.equal(w.players.has(b.id), true);
  w.applyAction(a.id, null);
  run(w, 10);
  assert.equal(w.players.has(b.id), true, "a call that returns nothing leaves the promise in force");
  w.applyAction(a.id, { spare: [b.pub] });
  run(w, 10);
  assert.equal(w.players.has(b.id), true, "and so does one that repeats it");
  w.applyAction(a.id, {});
  run(w, 1);
  assert.equal(w.players.has(b.id), false, "an action without a list spares no one");
});

test("spare ignores what is not a list of ids, and cuts a list at what a view can show", () => {
  for (const junk of ["nope", 5, {}, [], [null, 3, {}], null]) {
    const { w, a, b } = duel(200, 100, 10);
    w.applyAction(a.id, { spare: junk });
    run(w, 2);
    assert.equal(w.players.has(b.id), false, `${JSON.stringify(junk)} spares no one`);
  }
  const { w, a, b } = duel(200, 100, 10);
  w.applyAction(a.id, { spare: [7, null, b.pub, {}] });
  run(w, 5);
  assert.equal(w.players.has(b.id), true, "a list with junk in it still works for the ids in it");

  const { w: w2, a: a2, b: b2 } = duel(200, 100, 10);
  const room = CONFIG.vision.maxBlobs;
  w2.applyAction(a2.id, { spare: [...Array(room).fill("nobody"), b2.pub] });
  run(w2, 2);
  assert.equal(w2.players.has(b2.id), false, `only the first ${room} ids count`);
  const { w: w3, a: a3, b: b3 } = duel(200, 100, 10);
  w3.applyAction(a3.id, { spare: [...Array(room - 1).fill("nobody"), b3.pub] });
  run(w3, 5);
  assert.equal(w3.players.has(b3.id), true, `the ${room}th still counts`);
});

test("spare holds for an id, so it stops holding when its owner separates", () => {
  const w = new World(quiet({ ...SMALL, meanPartnershipSeconds: 1e6, upkeep: { coefficient: 0 } }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 300, y: 300, mass: 200 });
  const b = w.addPlayer({ name: "B", x: 310, y: 300, mass: 100 });
  const oldId = b.pub;
  w.applyAction(a.id, { spare: [oldId] });
  run(w, 10);
  assert.equal(w.players.has(b.id), true);
  b.separateAt = w.tick + 1;
  run(w, 1);
  assert.notEqual(b.pub, oldId);
  b.cells[0].x = a.cells[0].x + 5;
  b.cells[0].y = a.cells[0].y;
  run(w, 1);
  assert.equal(w.players.has(b.id), false, "A promised not to eat the old id, and this is a new one");
});
