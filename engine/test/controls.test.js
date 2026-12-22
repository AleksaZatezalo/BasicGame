import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";
import { exchange, merge, near, pellets, quiet, run } from "./helpers.js";
import { playScenario } from "./scenario.js";

// Each control is tested on its own, with the others at their defaults, in a world with no food and
// (unless the test is about mass) no upkeep, so that every change in mass has one cause.
const still = (over = {}) => quiet({ upkeep: { coefficient: 0 }, ...over });

// ---- killerGain ------------------------------------------------------------------------------------

// A (200) sits on top of B (100), so A eats B on the first step.
function meal(killerGain) {
  const w = new World(still({ killerGain }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  const b = w.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  const before = w.mass(a) + w.mass(b);
  run(w, 1);
  return { w, a, b, before };
}

for (const g of [1, 0.75, 0.5, 0.25, 0]) {
  test(`killerGain ${g}: the prey is always removed, and the killer gets ${g} of its mass`, () => {
    const { w, a, b, before } = meal(g);
    assert.equal(b.dead, true, "eaten");
    assert.equal(b.cells.length, 0);
    assert.equal(w.players.has(b.id), false);
    near(w.mass(a), 200 + 100 * g, 1e-9, "the eater's mass");
    assert.equal(a.kills, 1, "it is still a kill");
    const died = w.drainLifecycle().find((r) => r.type === "died");
    assert.equal(died.cause, "eaten");
    assert.equal(died.killerId, a.id);
    near(before - w.mass(a), 100 * (1 - g), 1e-9, "what is not gained vanishes");
  });
}

test("killerGain leaves the eaten event as it was: it carries no mass for a strategy to learn the setting from", () => {
  const w = new World(still({ killerGain: 0.5 }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  w.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  run(w, 1);
  const eaten = w.buildView(a.id).events.find((e) => e.type === "eaten");
  assert.deepEqual(Object.keys(eaten).sort(), ["by", "owner", "type", "x", "y"]);
});

test("killerGain does not touch a player's own cells: they merge with all of their mass", () => {
  const w = new World(still({ killerGain: 0 }), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  w.applyAction(p.id, { split: 0 });
  run(w, 1);
  assert.equal(p.cells.length, 2);
  run(w, 25 * 20);
  assert.equal(p.cells.length, 1, "recombined");
  near(w.mass(p), 200, 1e-9, "nothing was lost in the merge");
});

test("killerGain does not touch pellets: the four payoffs of giving are the same at 0 as at 1", () => {
  const at = (g) => [exchange(true, true, { killerGain: g }), exchange(true, false, { killerGain: g }), exchange(false, false, { killerGain: g })];
  assert.deepEqual(at(0), at(1));
  assert.deepEqual(at(0.3)[1], [-12, 24]);
});

test("killerGain applies to every cell eaten, one after the other", () => {
  const w = new World(still({ killerGain: 0.5 }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 300 });
  w.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  w.addPlayer({ name: "C", x: 1500, y: 1500, mass: 60 });
  run(w, 1);
  near(w.mass(a), 300 + 50 + 30, 1e-9);
  assert.equal(a.kills, 2);
});

test("killerGain is checked: a number from 0 to 1", () => {
  const refused = (v) => assert.throws(() => new World(quiet({ killerGain: v })), /config\.killerGain must be a number from 0 to 1/);
  for (const v of [-0.01, 1.01, Number.NaN, Infinity]) refused(v);
  for (const v of [0, 0.5, 1]) new World(quiet({ killerGain: v }));
});

// ---- separation ------------------------------------------------------------------------------------

const separations = (w) => w.drainLifecycle().filter((r) => r.type === "separated");
const hundred = (n) => Array.from({ length: n }, (_, i) => ({ x: 150 + (i % 20) * 140, y: 150 + Math.floor(i / 20) * 140 }));

function crowd(n, over, seed = 11) {
  const w = new World(still(over), { seed });
  const ids = hundred(n).map((spot, i) => w.addPlayer({ name: `p${i}`, ...spot, mass: 100 }).id);
  return { w, ids };
}

test("with the default (never) nothing separates, and ids and places stay as they were", () => {
  const { w, ids } = crowd(6, {});
  const start = new Map(ids.map((id) => [id, { pub: w.publicId(id), x: w.players.get(id).cells[0].x }]));
  run(w, 600 * 20);
  assert.deepEqual(separations(w), []);
  for (const id of ids) {
    assert.equal(w.publicId(id), start.get(id).pub);
    assert.equal(w.players.get(id).cells[0].x, start.get(id).x, "nobody was moved");
  }
});

test("a separation moves the player to a free spot, keeps its mass and gives it a new opaque id", () => {
  const w = new World(still({ meanPartnershipSeconds: 5 }), { seed: 3 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 123 });
  const first = w.publicId(p.id);
  let rec;
  for (let t = 0; t < 200 * 20 && !rec; t++) {
    w.step();
    rec = separations(w)[0];
  }
  assert.ok(rec, "it separated within 200 s");
  assert.equal(rec.playerId, p.id);
  assert.equal(rec.was, first);
  assert.notEqual(rec.pub, first);
  assert.equal(w.publicId(p.id), rec.pub);
  assert.equal(w.buildView(p.id).me.id, rec.pub, "the view uses the new id");
  assert.equal(w.mass(p), 123, "its mass is kept");
  const c = w.centroid(p);
  assert.ok(Math.hypot(rec.to.x - rec.from.x, rec.to.y - rec.from.y) > 1, "it moved");
  assert.deepEqual({ x: rec.to.x, y: rec.to.y }, { x: c.x, y: c.y }, "the record says where");
  const margin = CONFIG.spawn.margin;
  assert.ok(c.x >= margin && c.x <= CONFIG.world.width - margin && c.y >= margin && c.y <= CONFIG.world.height - margin, "inside the spawn margin");
});

test("a player's own cells move together and keep their shape and mass", () => {
  const w = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 4 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 400 });
  w.applyAction(p.id, { split: 0 });
  run(w, 8);
  assert.equal(p.cells.length, 2);
  const offset = () => [p.cells[1].x - p.cells[0].x, p.cells[1].y - p.cells[0].y];
  const [dx, dy] = offset();
  const before = w.mass(p);
  p.separateAt = w.tick;
  w._separate(); // on its own, so that no other movement comes between the two measurements
  const rec = separations(w)[0];
  assert.ok(rec, "it separated");
  const [ex, ey] = offset();
  near(ex, dx, 1e-9, "same offset in x");
  near(ey, dy, 1e-9, "same offset in y");
  assert.equal(w.mass(p), before);
  assert.ok(Math.hypot(rec.to.x - rec.from.x, rec.to.y - rec.from.y) > 1, "and it is somewhere else");
});

test("separation times are exponential: right mean, no memory, the same again after each one", () => {
  const M = 20;
  const T = 200;
  const n = 300;
  const { w, ids } = crowd(n, { meanPartnershipSeconds: M });
  run(w, T * 20);
  const records = separations(w);
  const first = new Map();
  for (const r of records) if (!first.has(r.playerId)) first.set(r.playerId, r.tick / CONFIG.tickRate);
  assert.equal(first.size, n, "everybody separated at least once in ten mean waits");

  // the rate: events per player-second, with the part of the last wait that was cut off counted as time
  const meanHat = (n * T) / records.length;
  assert.ok(Math.abs(meanHat / M - 1) < 0.08, `mean wait ${meanHat.toFixed(2)} s, expected ${M} s (${records.length} separations)`);

  const waits = [...first.values()];
  const mean = waits.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(waits.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  assert.ok(Math.abs(mean / M - 1) < 0.15, `first waits average ${mean.toFixed(1)} s`);
  assert.ok(sd / mean > 0.8 && sd / mean < 1.2, `an exponential has a coefficient of variation of 1, got ${(sd / mean).toFixed(2)}`);
  const beyond = (x) => waits.filter((t) => t > x).length / n;
  assert.ok(Math.abs(beyond(M) - Math.exp(-1)) < 0.09, `P(wait > mean) = ${beyond(M).toFixed(3)}, expected ${Math.exp(-1).toFixed(3)}`);
  assert.ok(Math.abs(beyond(2 * M) - Math.exp(-2)) < 0.06, `P(wait > 2 mean) = ${beyond(2 * M).toFixed(3)}, expected ${Math.exp(-2).toFixed(3)}`);

  // no memory: those that have already waited a whole mean still have a mean to go
  const rest = waits.filter((t) => t > M).map((t) => t - M);
  const restMean = rest.reduce((a, b) => a + b, 0) / rest.length;
  assert.ok(Math.abs(restMean / M - 1) < 0.3, `after waiting ${M} s the rest of the wait averages ${restMean.toFixed(1)} s`);

  // and the next wait is drawn afresh: second waits look like first waits (rate = events / time at risk)
  const times = new Map(ids.map((id) => [id, []]));
  for (const r of records) times.get(r.playerId).push(r.tick / CONFIG.tickRate);
  let atRisk = 0;
  let again = 0;
  for (const [t1, t2] of times.values()) {
    atRisk += (t2 ?? T) - t1;
    if (t2 !== undefined) again++;
  }
  assert.ok(again > 250, `most players separated a second time (${again})`);
  assert.ok(Math.abs(atRisk / again / M - 1) < 0.2, `second waits average ${(atRisk / again).toFixed(1)} s, expected ${M} s`);
});

test("every player has its own clock: its schedule does not depend on who else is in the world", () => {
  const schedule = (n) => {
    const { w } = crowd(n, { meanPartnershipSeconds: 15 }, 21);
    const ticks = [];
    for (let t = 0; t < 120 * 20; t++) {
      w.step();
      for (const r of separations(w)) if (r.playerId === 1) ticks.push(r.tick);
    }
    return ticks;
  };
  const alone = schedule(1);
  assert.ok(alone.length >= 3, "it separates several times");
  assert.deepEqual(schedule(40), alone);
  assert.deepEqual(schedule(150), alone);
});

test("the same seed gives the same separations, another seed gives others", () => {
  const play = (seed) => {
    const { w } = crowd(40, { meanPartnershipSeconds: 20 }, seed);
    run(w, 100 * 20);
    return JSON.stringify([separations(w), w.snapshot({ full: true })]);
  };
  assert.equal(play(5), play(5));
  assert.notEqual(play(5), play(6));
});

test("whoever knew the player now sees a stranger, and the old id never comes back", () => {
  const w = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 5 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  const oldId = w.buildView(a.id).blobs[0].owner;
  assert.equal(oldId, w.publicId(b.id));
  b.separateAt = w.tick;
  run(w, 1);
  const rec = separations(w)[0];
  assert.equal(rec.was, oldId);
  assert.notEqual(rec.pub, oldId);
  for (let t = 0; t < 400; t++) {
    w.step();
    if (t % 4 === 0) {
      for (const o of w.buildView(a.id).blobs) assert.notEqual(o.owner, oldId, "the old id was seen again");
      assert.equal(w.buildView(b.id).me.id, rec.pub);
    }
  }
});

test("an old event keeps the id the other side knew, and shows the player its own current id", () => {
  const w = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 5 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  const oldB = w.publicId(b.id);
  w.applyAction(b.id, { eject: Math.PI }); // a gift for A, which is still in flight when B moves away
  run(w, 1);
  b.separateAt = w.tick;
  run(w, 1);
  const newB = w.publicId(b.id);
  assert.notEqual(newB, oldB);
  run(w, 40);

  const seenByA = w.buildView(a.id).events;
  const gift = seenByA.find((e) => e.type === "absorbed");
  assert.ok(gift, "A absorbed the gift");
  assert.equal(gift.owner, oldB, "A got it from the player it knew");
  assert.equal(gift.by, w.publicId(a.id));
  assert.equal(seenByA.find((e) => e.type === "eject").owner, oldB, "and saw it thrown by that player");

  const seenByB = w.buildView(b.id).events;
  assert.equal(seenByB.find((e) => e.type === "absorbed").owner, newB, "B is told the gift was its own, by its id now");
  assert.equal(seenByB.find((e) => e.type === "eject").owner, newB);
  assert.equal(seenByB.find((e) => e.type === "absorbed").by, w.publicId(a.id));
});

test("a gift is delivered in full to the player it reaches, whoever has moved house in the meantime", () => {
  const w = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 5 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  w.applyAction(b.id, { eject: Math.PI });
  run(w, 1);
  b.separateAt = w.tick;
  run(w, 40);
  near(w.mass(a), 124, 1e-9);
  near(w.mass(b), 88, 1e-9);
  assert.equal(pellets(w).length, 0);
});

test("the place a player moves to is free: it overlaps no other cell", () => {
  const { w } = crowd(30, { meanPartnershipSeconds: 10 }, 8);
  let moves = 0;
  for (let t = 0; t < 120 * 20; t++) {
    w.step();
    for (const rec of separations(w)) {
      moves++;
      const p = w.players.get(rec.playerId);
      for (const c of p.cells) {
        for (const o of w.cells.values()) {
          if (o.player === p) continue;
          const gap = Math.hypot(c.x - o.x, c.y - o.y) - w.radius(c.mass) - w.radius(o.mass);
          assert.ok(gap > 0, `landed on top of another cell (${gap.toFixed(1)})`);
        }
      }
    }
  }
  assert.ok(moves > 100, `plenty of separations were checked (${moves})`);
});

test("no two live players ever share an id, through separations and through a clash at spawn", () => {
  const { w } = crowd(60, { meanPartnershipSeconds: 3 }, 2);
  for (let t = 0; t < 100 * 20; t++) {
    w.step();
    if (t % 50 === 0) {
      const pubs = [...w.players.values()].map((p) => p.pub);
      assert.equal(new Set(pubs).size, pubs.length);
      assert.equal(w.livePubs.size, pubs.length, "the set of ids in use is exactly the live players'");
    }
  }
  const x = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 3 });
  x.addPlayer({ name: "A", x: 500, y: 500, mass: 100 });
  const wouldBe = x.publicId(2); // what player 2 is called if nothing else has that id
  x.livePubs.add(wouldBe);
  const second = x.addPlayer({ name: "B", x: 900, y: 900, mass: 100 });
  assert.notEqual(second.pub, wouldBe, "a new player never takes an id that is in use");
  assert.equal(x.publicId(second.id), second.pub);
});

test("a dead or removed player never separates, and frees its id", () => {
  const { w, ids } = crowd(10, { meanPartnershipSeconds: 8 }, 6);
  run(w, 10 * 20);
  w.drainLifecycle();
  const [gone, ...rest] = ids;
  const pub = w.publicId(gone);
  w.removePlayer(gone);
  assert.equal(w.livePubs.has(pub), false);
  w.drainLifecycle();
  run(w, 200 * 20);
  const after = separations(w);
  assert.ok(after.length > 20);
  assert.ok(after.every((r) => r.playerId !== gone), "nothing happens to a player that is gone");
  assert.equal(w.players.size, rest.length);
});

test("meanPartnershipSeconds is checked: above 0, or Infinity", () => {
  const refused = (v) => assert.throws(() => new World(quiet({ meanPartnershipSeconds: v })), /config\.meanPartnershipSeconds must be a number above 0/);
  for (const v of [0, -5, Number.NaN]) refused(v);
  for (const v of [0.001, 30, Infinity]) new World(quiet({ meanPartnershipSeconds: v }));
});

// ---- spare -----------------------------------------------------------------------------------------

// A (200) sits on top of the others, who are lighter, so A eats whoever it is not told to spare.
function table(...masses) {
  const w = new World(still(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 300 });
  const others = masses.map((m, i) => w.addPlayer({ name: `o${i}`, x: 1500, y: 1500, mass: m }));
  return { w, a, others };
}

test("spare: a cell will not eat a player it is told to spare, and eats the rest", () => {
  const { w, a, others } = table(100, 100);
  const [b, c] = others;
  w.applyAction(a.id, { spare: [w.publicId(b.id)] });
  run(w, 1);
  assert.equal(b.dead, false, "B was spared");
  assert.equal(c.dead, true, "C was not on the list");
  near(w.mass(a), 400, 1e-9);
});

test("spare is a standing order: it holds until the next call, and an action without it spares nobody", () => {
  const { w, a, others } = table(100);
  const [b] = others;
  w.applyAction(a.id, { spare: [w.publicId(b.id)] });
  run(w, 40);
  assert.equal(b.dead, false, "spared for as long as the call stands");
  w.applyAction(a.id, null);
  run(w, 5);
  assert.equal(b.dead, false, "a null action changes nothing");
  w.applyAction(a.id, {});
  run(w, 1);
  assert.equal(b.dead, true, "the next call left it out, so nobody is spared");
});

test("spare works on its own: without it the same cell is eaten at once, and nothing else about the game changes", () => {
  const { w, a, others } = table(100);
  run(w, 1);
  assert.equal(others[0].dead, true);
  assert.equal(a.spare, null, "nothing is spared by default");
});

test("sparing someone does not protect them from anybody else", () => {
  const w = new World(still(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 200 });
  const b = w.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  const d = w.addPlayer({ name: "D", x: 1525, y: 1500, mass: 200 }); // as heavy as A: neither can eat the other
  w.applyAction(a.id, { spare: [w.publicId(b.id)] });
  run(w, 1);
  assert.equal(b.dead, true, "D, who was never asked to spare B, ate it");
  assert.equal(d.kills, 1);
  assert.equal(a.kills, 0);
  near(w.mass(a), 200, 1e-9);
  near(w.mass(d), 300, 1e-9);
});

test("a spared player's pellets are still absorbed: sparing is about cells only", () => {
  const w = new World(still(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  w.applyAction(a.id, { spare: [w.publicId(b.id)] });
  w.applyAction(b.id, { eject: Math.PI });
  run(w, 40);
  near(w.mass(a), 124, 1e-9);
});

test("spare names are ids as strategies see them: unknown ids, numbers and junk are ignored, only the first maxBlobs count", () => {
  const { w, a, others } = table(100, 100, 100);
  const [b, c, d] = others;
  w.applyAction(a.id, { spare: ["nobody", 7, null, { x: 1 }, w.publicId(b.id)] });
  run(w, 1);
  assert.deepEqual([b.dead, c.dead, d.dead], [false, true, true]);

  const t = table(100, 100);
  const filler = Array.from({ length: CONFIG.vision.maxBlobs }, (_, i) => `x${i}`);
  t.w.applyAction(t.a.id, { spare: [...filler, t.w.publicId(t.others[0].id)] });
  run(t.w, 1);
  assert.equal(t.others[0].dead, true, "an id beyond the first maxBlobs does not count");

  const u = table(100);
  u.w.applyAction(u.a.id, { spare: [...filler.slice(1), u.w.publicId(u.others[0].id)] });
  run(u.w, 1);
  assert.equal(u.others[0].dead, false, "the last one inside the cap does");

  const v = table(100);
  v.w.applyAction(v.a.id, { spare: "not a list" });
  run(v.w, 1);
  assert.equal(v.others[0].dead, true, "anything but a list spares nobody");
});

test("a spared player that separates is a stranger again, and is eaten if it is touched under its new id", () => {
  const w = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 300 });
  const b = w.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  const oldB = w.publicId(b.id);
  w.applyAction(a.id, { spare: [oldB] });
  run(w, 5);
  assert.equal(b.dead, false);
  b.separateAt = w.tick;
  run(w, 1);
  assert.notEqual(w.publicId(b.id), oldB);
  b.cells[0].x = a.cells[0].x; // it wanders back into A
  b.cells[0].y = a.cells[0].y;
  w.applyAction(a.id, { spare: [oldB] }); // A still goes by the id it knew
  run(w, 1);
  assert.equal(b.dead, true, "A's order named a player that no longer exists under that id");

  const w2 = new World(still({ meanPartnershipSeconds: 1e9 }), { seed: 1 });
  const a2 = w2.addPlayer({ name: "A", x: 1500, y: 1500, mass: 300 });
  const b2 = w2.addPlayer({ name: "B", x: 1500, y: 1500, mass: 100 });
  w2.applyAction(a2.id, { spare: [w2.publicId(b2.id)] }); // so that it is still there when it moves house
  b2.separateAt = w2.tick;
  run(w2, 1);
  b2.cells[0].x = a2.cells[0].x;
  b2.cells[0].y = a2.cells[0].y;
  w2.applyAction(a2.id, { spare: [w2.publicId(b2.id)] });
  run(w2, 1);
  assert.equal(b2.dead, false, "naming its new id spares it");
});

test("spare applies to every cell of the player that gives the order", () => {
  const w = new World(still(), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 400 });
  w.applyAction(a.id, { split: 0 });
  run(w, 4);
  assert.equal(a.cells.length, 2);
  const b = w.addPlayer({ name: "B", x: a.cells[1].x, y: a.cells[1].y, mass: 100 });
  const c = w.addPlayer({ name: "C", x: a.cells[0].x, y: a.cells[0].y, mass: 100 });
  w.applyAction(a.id, { spare: [w.publicId(b.id), w.publicId(c.id)] });
  run(w, 1);
  assert.deepEqual([b.dead, c.dead], [false, false]);
});

// ---- together ---------------------------------------------------------------------------------------

test("all three controls together are deterministic, and the game is no longer the default game", () => {
  const cfg = merge(CONFIG, { killerGain: 0.5, meanPartnershipSeconds: 20 });
  const one = playScenario({ config: cfg, seconds: 60 });
  const two = playScenario({ config: cfg, seconds: 60 });
  const plain = playScenario({ seconds: 60 });
  assert.equal(one.digest, two.digest);
  assert.notEqual(one.digest, plain.digest);
  assert.ok(one.records.filter((r) => r.type === "separated").length > 20, "players separated");
  assert.ok(one.counts.eaten > 5, "and eating went on");
});

test("the separation clocks and destinations never draw from the world's own random stream", () => {
  // Without food the world's stream is used only to place players that are given no spot, so after the
  // same start the next number it gives is the same whether or not anyone separated in between.
  const after = (over) => {
    const w = new World(still(over), { seed: 17 });
    for (let i = 0; i < 5; i++) w.addPlayer({ name: `p${i}`, mass: 100 });
    run(w, 60 * 20);
    return { next: w.rng(), separations: separations(w).length };
  };
  const plain = after({});
  const moved = after({ meanPartnershipSeconds: 4 });
  assert.equal(plain.separations, 0);
  assert.ok(moved.separations > 20, `players separated (${moved.separations})`);
  assert.equal(moved.next, plain.next);
});
