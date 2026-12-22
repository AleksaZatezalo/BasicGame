import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";
import { lcg, near, pellets, quiet, run } from "./helpers.js";

// Two blobs 100 apart, no food and no upkeep, so only the pellets move any mass. A blob that gives
// ejects straight at the other one. Returns the change in mass of [A, B].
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
  near(T, 24, 1e-9, "T");
  near(R, 12, 1e-9, "R");
  near(P, 0, 1e-9, "P");
  near(S, -12, 1e-9, "S");
  assert.ok(T > R && R > P && P > S, `T ${T} > R ${R} > P ${P} > S ${S}`);
  assert.ok(2 * R > T + S, "mutual giving beats taking turns at being exploited");
  // and the game is symmetric
  near(bothB, R, 1e-9);
  near(neitherB, P, 1e-9);
  near(temptedA, T, 1e-9);
  near(suckerB, S, 1e-9);
});

test("the payoffs are the config's: R is giftBenefit - giftCost, T is giftBenefit and S is -giftCost", () => {
  assert.equal(CONFIG.giftCost, 12);
  assert.equal(CONFIG.giftBenefit, 24);
  const [sucker, tempted] = exchange(true, false, { giftCost: 20, giftBenefit: 31 });
  near(sucker, -20, 1e-9);
  near(tempted, 31, 1e-9);
  const [bothA] = exchange(true, true, { giftCost: 20, giftBenefit: 31 });
  near(bothA, 11, 1e-9);
});

test("a gift reaches a blob that is still protected from being eaten", () => {
  const w = new World(quiet({ upkeep: { coefficient: 0 }, spawn: { protectionSeconds: 3 } }), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
  const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
  w.applyAction(a.id, { eject: 0 });
  run(w, 30);
  near(w.mass(b), 124, 1e-9);
});

test("self-feeding never gains mass: taking your own pellet back returns 10 of the 12 it cost", () => {
  const w = new World(quiet({ upkeep: { coefficient: 0 } }), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  w.applyAction(p.id, { eject: 0 });
  run(w, 30);
  const pellet = pellets(w).find((q) => q.owner === p.id);
  assert.ok(pellet, "the pellet is on the ground");
  assert.equal(pellet.mass, CONFIG.giftBenefit, "it is worth 24, but not to its owner");
  p.cells[0].x = pellet.x;
  p.cells[0].y = pellet.y;
  run(w, 1);
  near(w.mass(p), 100 - CONFIG.giftCost + CONFIG.eject.pelletMass, 1e-9, "gets back 10, not 24");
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
  // Some of the two pellets may already have run into the other cell; collect whatever is left.
  for (const q of pellets(w).filter((o) => o.owner === p.id)) {
    p.cells[0].x = q.x;
    p.cells[0].y = q.y;
    run(w, 1); // whichever of its own cells absorbs it
  }
  assert.equal(pellets(w).filter((q) => q.owner === p.id).length, 0, "every pellet was taken back by its own giver");
  near(w.mass(p), before - 2 * (CONFIG.giftCost - CONFIG.eject.pelletMass), 1e-6, "two pellets paid 12 each and returned 10 each");
});

test("a blob that only ever feeds itself can never rise above the mass it started with", () => {
  const rand = lcg(42);
  const w = new World(quiet({ upkeep: { coefficient: 0 }, giftCooldown: 0 }), { seed: 3 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 300 });
  const start = w.mass(p);
  for (let t = 0; t < 3000; t++) {
    if (t % 4 === 0) {
      // wander, and throw pellets in every direction, so it keeps running into its own
      w.applyAction(p.id, { move: rand() * 6.28, eject: rand() < 0.6 ? rand() * 6.28 : undefined, split: rand() < 0.03 ? rand() * 6.28 : undefined });
    }
    w.step();
    assert.ok(w.mass(p) <= start + 1e-9, `tick ${t}: ${w.mass(p)} is above ${start}`);
  }
  assert.ok(w.mass(p) < start, "and it has lost something");
});

test("a player can eject again only once giftCooldown has passed", () => {
  const w = new World(quiet(), { seed: 1 });
  const p = w.addPlayer({ name: "A", x: 1500, y: 1500, mass: 100 });
  const mine = () => pellets(w).filter((q) => q.owner === p.id).length;
  w.applyAction(p.id, { eject: 0 });
  run(w, 1); // the eject happens on tick 0
  assert.equal(mine(), 1);
  const wait = CONFIG.giftCooldown * CONFIG.tickRate; // 100 ticks
  run(w, wait - 2); // now at tick 99
  w.applyAction(p.id, { eject: 0 });
  run(w, 1);
  assert.equal(mine(), 1, "still inside the 5 s");
  w.applyAction(p.id, { eject: 0 });
  run(w, 1); // tick 100
  assert.equal(mine(), 2, "5 s after the first one it fires");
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

test("two players handing each other gifts as fast as allowed gain at most (b - c) per giftCooldown each", () => {
  const pingPong = (over) => {
    const w = new World(quiet({ upkeep: { coefficient: 0 }, ...over }), { seed: 1 });
    const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: 100 });
    const b = w.addPlayer({ name: "B", x: 1100, y: 1000, mass: 100 });
    for (let t = 0; t < 1200; t++) {
      if (t % 4 === 0) {
        w.applyAction(a.id, { eject: 0 });
        w.applyAction(b.id, { eject: Math.PI });
      }
      w.step();
    }
    return [w.mass(a) - 100, w.mass(b) - 100];
  };
  const seconds = 1200 / CONFIG.tickRate;
  const mostEach = (CONFIG.giftBenefit - CONFIG.giftCost) * (Math.floor(seconds / CONFIG.giftCooldown) + 1);
  const [a, b] = pingPong({});
  assert.ok(a > 0 && b > 0, "reciprocity pays");
  assert.ok(a <= mostEach + 1e-9 && b <= mostEach + 1e-9, `${a} and ${b} should be at most ${mostEach}`);
  const [free] = pingPong({ giftCooldown: 0 });
  assert.ok(free > 10 * mostEach, `without the cooldown the same pair mints ${free}, which is the problem it solves`);
});

test("rules that would let a blob mint mass, or that make no sense, are refused with the culprit's name", () => {
  new World(quiet());
  const refused = (over, pattern) => assert.throws(() => new World(quiet(over)), pattern);
  refused({ giftCost: -1 }, /config\.giftCost must be a number of at least 0/);
  refused({ giftBenefit: Number.NaN }, /config\.giftBenefit/);
  refused({ giftCooldown: -5 }, /config\.giftCooldown/);
  refused({ eject: { pelletMass: 13 } }, /config\.eject\.pelletMass must not exceed giftCost \(12\)/);
  refused({ giftCost: 5 }, /config\.eject\.pelletMass must not exceed giftCost \(5\)/);
  new World(quiet({ eject: { pelletMass: 12 } })); // equal is allowed: feeding yourself is then merely pointless
});
