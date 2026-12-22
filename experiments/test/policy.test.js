// The four strategies' routine, tested two ways: on hand-made views, where one rule can be checked
// at a time, and in the real engine, where gifts have to land and ejects have to happen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { World } from "@arena/engine";
import { createAgent, policyConstants } from "../src/index.js";

const K = policyConstants(CONFIG, EXPERIMENT);
const agent = (name, constants = K) => createAgent(EXPERIMENT.strategies[name], constants);
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ${expected} ± ${tolerance}, got ${actual}`);

// ---- hand-made views -----------------------------------------------------------------------------

const ME = { x: 1500, y: 1500 };
const radius = (mass) => CONFIG.cell.radiusFactor * Math.sqrt(mass);

function view({ t = 0, id = "me", mass = 200, blobs = [], food = [], events = [], x = ME.x, y = ME.y } = {}) {
  return {
    t,
    world: { width: CONFIG.world.width, height: CONFIG.world.height },
    me: { id, x, y, mass, cells: [{ id: 1, x, y, mass, vx: 0, vy: 0 }] },
    blobs,
    food,
    events,
  };
}

// A cell whose edge is `edge` units from the edge of ours, in the given direction.
function blobAt(owner, edge, { angle = 0, mass = 100, myMass = 200, from = ME } = {}) {
  const d = edge + radius(myMass) + radius(mass);
  return { owner, x: from.x + d * Math.cos(angle), y: from.y + d * Math.sin(angle), mass, vx: 0, vy: 0 };
}

const gave = (to, me = "me") => ({ type: "absorbed", owner: me, by: to, x: ME.x, y: ME.y, mass: CONFIG.eject.giftBenefit });
const got = (from, me = "me") => ({ type: "absorbed", owner: from, by: me, x: ME.x, y: ME.y, mass: CONFIG.eject.giftBenefit });

const IN_REACH = K.standoff; // an edge-to-edge gap at which a giver holds still and throws
const heading = (action) => (action.move === undefined ? null : action.move);

// Two gifts, one each way, make a partner: it is a partner for `timeout` seconds from the second.
function befriend(a, owner, t) {
  a.decide(view({ t: t - 1 })); // an agent's first call only learns who it is: events that come with it are not counted
  a.decide(view({ t, blobs: [blobAt(owner, 400)], events: [got(owner)] }));
  a.decide(view({ t: t + 0.2, blobs: [blobAt(owner, 400)], events: [gave(owner)] }));
  return t + 0.2;
}

test("ALLD gives nothing, whoever is close, and promises to eat no one it can see", () => {
  const a = agent("ALLD");
  for (let i = 0; i < 100; i++) {
    const action = a.decide(view({ t: 10 + i * 0.2, blobs: [blobAt("x", IN_REACH), blobAt("y", 150, { angle: 2 })], food: [{ x: 1600, y: 1600, mass: 1 }] }));
    assert.equal(action.eject, undefined);
    assert.deepEqual(action.spare, ["x", "y"]);
  }
});

test("ALLC throws a gift at the nearest player in reach, aimed at it, and not again within the cooldown", () => {
  const a = agent("ALLC");
  const target = blobAt("x", IN_REACH, { angle: 0.5 });
  const first = a.decide(view({ t: 10, blobs: [target, blobAt("y", IN_REACH, { angle: 2 })] }));
  near(first.eject, 0.5, 1e-9, "aimed at the nearest");
  assert.equal(a.decide(view({ t: 10.2, blobs: [target] })).eject, undefined);
  assert.equal(a.decide(view({ t: 10 + CONFIG.eject.giftCooldown, blobs: [target] })).eject, undefined, "exactly the cooldown is not yet past it");
  near(a.decide(view({ t: 10.2 + CONFIG.eject.giftCooldown, blobs: [target] })).eject, 0.5, 1e-9);
});

test("ALLC does not feed a player that is out of reach, and does not give while light", () => {
  const far = agent("ALLC").decide(view({ t: 10, blobs: [blobAt("x", K.near + 50)] }));
  assert.equal(far.eject, undefined);
  const light = agent("ALLC").decide(view({ t: 10, mass: K.minGiveMass - 1, blobs: [blobAt("x", IN_REACH, { myMass: K.minGiveMass - 1 })] }));
  assert.equal(light.eject, undefined);
  const heavy = agent("ALLC").decide(view({ t: 10, mass: K.minGiveMass, blobs: [blobAt("x", IN_REACH, { myMass: K.minGiveMass, mass: 50 })] }));
  assert.equal(typeof heavy.eject, "number");
});

test("a gift is never thrown at a player the thrower has not caught up with", () => {
  // Too far to reach: it walks up to it and waits for the throw.
  const a = agent("ALLC");
  const target = blobAt("x", K.reach + 100, { angle: 1 });
  const action = a.decide(view({ t: 10, blobs: [target] }));
  assert.equal(action.eject, undefined);
  near(action.move, 1, 1e-9, "heads for the player it will feed");
});

test("TFT opens with a gift to a stranger, once, and then waits to be answered", () => {
  const a = agent("TFT");
  const x = blobAt("x", IN_REACH);
  assert.equal(typeof a.decide(view({ t: 10, blobs: [x] })).eject, "number", "opening gift");
  // The gift arrives. The stranger is now someone we have given to, who has given nothing back.
  const arrived = view({ t: 10.4, blobs: [x], events: [gave("x")] });
  assert.equal(a.decide(arrived).eject, undefined);
  for (let t = 20; t < 200; t += 0.2) {
    assert.equal(a.decide(view({ t, blobs: [x] })).eject, undefined, `no second gift to a player that did not answer (t=${t.toFixed(1)})`);
  }
});

test("TFT tries an opening gift again if the first did not arrive, but only maxShots times", () => {
  const a = agent("TFT");
  const x = blobAt("x", IN_REACH);
  let thrown = 0;
  for (let t = 10; t < 300; t += 0.2) if (typeof a.decide(view({ t, blobs: [x] })).eject === "number") thrown++;
  assert.equal(thrown, K.maxShots);
});

test("TFT repays a gift it receives, once, and not before it is received", () => {
  const a = agent("TFT");
  const x = blobAt("x", IN_REACH);
  // x gave first, so there is a debt (and TFT never opened).
  a.decide(view({ t: 1, blobs: [blobAt("x", 400)], events: [] }));
  assert.equal(typeof a.decide(view({ t: 50, blobs: [x], events: [got("x")] })).eject, "number", "repays");
  a.decide(view({ t: 50.4, blobs: [x], events: [gave("x")] }));
  for (let t = 60; t < 120; t += 0.2) assert.equal(a.decide(view({ t, blobs: [x] })).eject, undefined, "the debt is paid");
});

test("TFT pursues a gift it owes, beyond the distance at which it would open", () => {
  const a = agent("TFT");
  a.decide(view({ t: 1, blobs: [blobAt("x", 600)] }));
  const action = a.decide(view({ t: 50, blobs: [blobAt("x", K.near + 120, { angle: 1.3 })], events: [got("x")] }));
  near(action.move, 1.3, 1e-9);
  assert.equal(action.eject, undefined, "not yet in reach");
});

test("TFT forgets a debt it could not deliver after patienceSeconds", () => {
  const owing = () => {
    const a = agent("TFT");
    a.decide(view({ t: 1 }));
    a.decide(view({ t: 100, blobs: [blobAt("x", 600)], events: [got("x")] }));
    return a;
  };
  const x = blobAt("x", IN_REACH);
  assert.equal(typeof owing().decide(view({ t: 100 + K.patienceSeconds - 1, blobs: [x] })).eject, "number", "still owed");
  assert.equal(owing().decide(view({ t: 100 + K.patienceSeconds + 1, blobs: [x] })).eject, undefined, "no longer owed");
});

test("TFT repays at most maxOwed gifts however many it has been given", () => {
  const a = agent("TFT");
  a.decide(view({ t: 1 }));
  const x = blobAt("x", IN_REACH);
  a.decide(view({ t: 50, blobs: [x], events: Array.from({ length: 6 }, () => got("x")) }));
  let delivered = 0;
  for (let step = 0; step < 6; step++) {
    const t = 50.2 + step * (CONFIG.eject.giftCooldown + 0.4);
    const action = a.decide(view({ t, blobs: [x] }));
    if (typeof action.eject === "number") {
      delivered++;
      a.decide(view({ t: t + 0.4, blobs: [x], events: [gave("x")] }));
    }
  }
  assert.equal(delivered, K.maxOwed);
});

test("a gift thrown by one player and caught by another still counts as given to the one who caught it", () => {
  const a = agent("TFT");
  const x = blobAt("x", IN_REACH);
  const y = blobAt("y", IN_REACH + 30, { angle: 1 });
  assert.equal(typeof a.decide(view({ t: 10, blobs: [x, y] })).eject, "number");
  a.decide(view({ t: 10.4, blobs: [x, y], events: [gave("y")] })); // the pellet reached y
  // y is now someone we have given to, so it is not a stranger again; x was never given anything.
  const later = a.decide(view({ t: 30, blobs: [y, x] })); // y is the nearer of the two now
  assert.equal(typeof later.eject, "number");
  near(later.eject, 0, 1e-9, "the next opening gift goes to x");
});

test("a partner is a player with a gift each way within the timeout, and only then", () => {
  const x = blobAt("x", IN_REACH, { mass: 100 });

  // One gift, in one direction: not a partner. It is a debt, and a debt is repaid, not collected.
  const indebted = agent("BETRAYER");
  const repay = indebted.decide(view({ t: 10, blobs: [x], events: [got("x")] }));
  assert.equal(typeof repay.eject, "number");
  assert.deepEqual(repay.spare, ["x"]);

  // A gift each way: a partner, and for a BETRAYER that is prey.
  const partners = agent("BETRAYER");
  befriend(partners, "x", 100);
  const hunted = partners.decide(view({ t: 105, blobs: [x] }));
  assert.equal(hunted.eject, undefined);
  assert.ok(hunted.move !== undefined);
  assert.deepEqual(hunted.spare, [], "x is the one it is hunting, and the only one in sight");

  // The same, but the exchange is older than the timeout: x is just a player again.
  const stale = agent("BETRAYER");
  befriend(stale, "x", 100);
  assert.deepEqual(stale.decide(view({ t: 100.2 + K.timeout - 1, blobs: [x] })).spare, [], "just inside the timeout");
  assert.deepEqual(stale.decide(view({ t: 100.2 + K.timeout + 1, blobs: [x] })).spare, ["x"], "just outside it");
});

test("two gifts the same way are not an exchange", () => {
  const a = agent("BETRAYER");
  const x = blobAt("x", 300, { mass: 100 });
  a.decide(view({ t: 10, blobs: [x], events: [got("x"), got("x")] }));
  a.decide(view({ t: 12, blobs: [x] }));
  assert.deepEqual(a.decide(view({ t: 14, blobs: [x] })).spare, ["x"], "x gave twice and received nothing: not a partner");
  // A gift in each direction, but the first is older than the timeout when the second arrives: whichever came first.
  for (const [first, second, what] of [
    [got("x"), gave("x"), "x gave, and we answered too late"],
    [gave("x"), got("x"), "we gave, and x answered too late"],
  ]) {
    const slow = agent("BETRAYER");
    slow.decide(view({ t: 9 }));
    slow.decide(view({ t: 10, blobs: [x], events: [first] }));
    slow.decide(view({ t: 10 + K.timeout + 5, blobs: [x], events: [second] }));
    assert.deepEqual(slow.decide(view({ t: 10 + K.timeout + 6, blobs: [x] })).spare, ["x"], what);
    // ... and the same pair a little sooner is an exchange.
    const quick = agent("BETRAYER");
    quick.decide(view({ t: 9 }));
    quick.decide(view({ t: 10, blobs: [x], events: [first] }));
    quick.decide(view({ t: 10 + K.timeout - 5, blobs: [x], events: [second] }));
    assert.deepEqual(quick.decide(view({ t: 10 + K.timeout - 4, blobs: [x] })).spare, [], what);
  }
});

test("a gift that never arrives is thrown at most maxShots times, owed or not", () => {
  const a = agent("TFT");
  a.decide(view({ t: 1 }));
  const x = blobAt("x", IN_REACH);
  let thrown = typeof a.decide(view({ t: 50, blobs: [x], events: [got("x")] })).eject === "number" ? 1 : 0;
  for (let i = 1; i < (K.patienceSeconds - 1) * 5; i++) if (typeof a.decide(view({ t: 50 + i * 0.2, blobs: [x] })).eject === "number") thrown++;
  assert.equal(thrown, K.maxShots);
});

test("BETRAYER eats a partner only when it is heavy enough, never a stranger, and spares everyone else", () => {
  const eat = CONFIG.eat.massRatio;
  const prey = blobAt("x", IN_REACH, { mass: 200 / eat - 1 });
  const stranger = blobAt("z", IN_REACH, { angle: 3, mass: 50 });
  const heavyEnough = agent("BETRAYER");
  befriend(heavyEnough, "x", 100);
  const hunt = heavyEnough.decide(view({ t: 110, blobs: [prey, stranger] }));
  assert.equal(hunt.eject, undefined);
  near(hunt.move, 0, 1e-9, "straight at the partner");
  assert.deepEqual(hunt.spare, ["z"], "the stranger is promised safe, the partner is not");

  const tooLight = agent("BETRAYER");
  befriend(tooLight, "x", 100);
  const safe = tooLight.decide(view({ t: 110, blobs: [blobAt("x", IN_REACH, { mass: 200 / eat + 1 }), stranger] }));
  assert.deepEqual(safe.spare, ["x", "z"], "a partner that is too heavy to eat is spared");

  const nobody = agent("BETRAYER").decide(view({ t: 110, blobs: [blobAt("z", IN_REACH, { mass: 20 })] }));
  assert.deepEqual(nobody.spare, ["z"], "a stranger is never prey, however small");
});

test("only BETRAYER ever leaves a player unspared: the others promise not to eat anyone", () => {
  for (const name of ["ALLC", "ALLD", "TFT"]) {
    const a = agent(name);
    befriend(a, "x", 100);
    const action = a.decide(view({ t: 105, blobs: [blobAt("x", IN_REACH, { mass: 50 }), blobAt("y", 300, { mass: 20, angle: 2 })] }));
    assert.deepEqual(action.spare, ["x", "y"], name);
  }
});

test("everyone flees a cell that can eat it, and not one that cannot", () => {
  const eat = CONFIG.eat.massRatio;
  for (const name of Object.keys(EXPERIMENT.strategies)) {
    const threat = blobAt("big", 40, { mass: 100 * eat + 1, myMass: 100 });
    const action = agent(name).decide(view({ t: 10, mass: 100, blobs: [threat] }));
    assert.equal(action.eject, undefined, `${name} gives nothing while running`);
    assert.ok(Math.cos(action.move) < -0.9, `${name} runs away from a threat on its right, heading ${action.move}`);
  }
  // A cell too light to eat us, right next to us, with food beyond it: ALLD (which has no business with it) forages.
  const harmless = blobAt("small", 40, { mass: 100 / eat - 1, myMass: 100 });
  const forage = agent("ALLD").decide(view({ t: 10, mass: 100, blobs: [harmless], food: [{ x: ME.x + 300, y: ME.y, mass: 1 }] }));
  near(forage.move, 0, 1e-9, "carries on to the food");
  // A cell heavy enough to eat us but not yet close is not yet a reason to run.
  const far = agent("ALLD").decide(view({ t: 10, mass: 100, blobs: [blobAt("big", K.dangerDistance + 100, { mass: 300, myMass: 100 })], food: [{ x: ME.x + 100, y: ME.y, mass: 1 }] }));
  near(far.move, 0, 1e-9, "carries on foraging");
});

test("flight is away from the threat and never into a wall", () => {
  const open = agent("ALLD").decide(view({ t: 10, mass: 100, blobs: [blobAt("big", 40, { mass: 400, myMass: 100, angle: Math.PI })] }));
  assert.ok(Math.cos(open.move) > 0.9, "threat on the left: run right");

  // 60 from the right wall, with the threat on the left: straight away is into the wall.
  const x = CONFIG.world.width - 60;
  const gap = 40 + radius(100) + radius(400);
  const cornered = agent("ALLD").decide(view({ t: 10, mass: 100, x, y: 1500, blobs: [{ owner: "big", x: x - gap, y: 1500, mass: 400, vx: 0, vy: 0 }] }));
  const reach = (K.fleeLookaheadSeconds * CONFIG.cell.speedFactor) / Math.sqrt(100);
  const margin = radius(100) + K.fleeWallPad;
  assert.ok(x + reach * Math.cos(cornered.move) < CONFIG.world.width - margin, `heading ${cornered.move} still ends in the wall`);
  assert.ok(Math.abs(Math.cos(cornered.move)) < 0.2, "it runs along the wall");
});

test("a partner in good standing is not a threat, until the partnership lapses", () => {
  for (const name of ["TFT", "BETRAYER", "ALLC"]) {
    const a = agent(name);
    befriend(a, "p", 100);
    const heavy = blobAt("p", 30, { mass: 100 * CONFIG.eat.massRatio + 40, myMass: 100 });
    const calm = a.decide(view({ t: 105, mass: 100, blobs: [heavy], food: [{ x: ME.x, y: ME.y + 150, mass: 1 }] }));
    assert.ok(Math.cos(calm.move ?? 0) > -0.9 || calm.eject !== undefined, `${name} does not run from a partner (heading ${calm.move})`);
    const lapsed = a.decide(view({ t: 100.2 + K.timeout + 2, mass: 100, blobs: [heavy] }));
    assert.ok(Math.cos(lapsed.move) < -0.9, `${name} runs once the partnership has lapsed`);
  }
});

test("a new public id means a new life: the book is closed and the events of that call are not counted", () => {
  const a = agent("BETRAYER");
  befriend(a, "x", 100);
  const x = blobAt("x", IN_REACH, { mass: 100 });
  assert.deepEqual(a.decide(view({ t: 105, blobs: [x] })).spare, [], "before: x is prey");
  const after = a.decide(view({ t: 106, id: "me2", blobs: [x] }));
  assert.deepEqual(after.spare, ["x"], "x lost us when we were separated");

  // A gift reported in the call that carries the new id belongs to the life before: no debt comes of it. A debt would
  // be pursued, far away as x is; a stranger that far away is not.
  const away = blobAt("x", K.near + 150, { angle: 1 });
  const food = { x: ME.x + 200, y: ME.y - 200, mass: 1 };
  const b = agent("TFT");
  b.decide(view({ t: 10, blobs: [away], food: [food] }));
  const skipped = b.decide(view({ t: 12, id: "me2", blobs: [away], food: [food], events: [got("x", "me2")] }));
  assert.ok(Math.abs(skipped.move - 1) > 0.1, "no debt, so it does not go after x");
  const counted = b.decide(view({ t: 14, id: "me2", blobs: [away], food: [food], events: [got("x", "me2")] }));
  near(counted.move, 1, 1e-9, "the next gift does count");
});

test("ejects are never asked for early: the gap between two requests is more than the cooldown", () => {
  for (const name of ["ALLC", "TFT", "BETRAYER"]) {
    const a = agent(name);
    const asked = [];
    let events = [];
    for (let i = 0; i < 2000; i++) {
      const t = i * 0.2;
      const action = a.decide(view({ t, blobs: [blobAt("x", IN_REACH, { mass: 190 })], events }));
      events = [];
      if (typeof action.eject === "number") {
        asked.push(t);
        events = [gave("x"), got("x")]; // it arrived, and was answered
      }
    }
    assert.ok(asked.length > 5, `${name} asked ${asked.length} times`);
    for (let i = 1; i < asked.length; i++) assert.ok(asked[i] - asked[i - 1] > CONFIG.eject.giftCooldown, `${name}: ${asked[i - 1]} then ${asked[i]}`);
  }
});

// ---- the routine is shared -----------------------------------------------------------------------

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test("where no one is close enough to give to or eat, all four strategies forage and flee identically", () => {
  const rand = lcg(7);
  const agents = Object.keys(EXPERIMENT.strategies).map((n) => agent(n));
  let fled = 0;
  let foraged = 0;
  for (let i = 0; i < 400; i++) {
    const mass = 60 + rand() * 300;
    const from = { x: 300 + rand() * 2400, y: 300 + rand() * 2400 };
    const blobs = [];
    for (let k = Math.floor(rand() * 4); k > 0; k--) {
      const angle = rand() * 2 * Math.PI;
      if (rand() < 0.5) {
        blobs.push(blobAt(`far${k}`, K.near + 20 + rand() * 200, { angle, mass: 20 + rand() * 500, myMass: mass, from })); // too far to give to
      } else {
        blobs.push(blobAt(`big${k}`, rand() * (K.dangerDistance - radius(mass) - 1), { angle, mass: mass * CONFIG.eat.massRatio + rand() * 300, myMass: mass, from })); // eats us, and is close
      }
    }
    const food = Array.from({ length: Math.floor(rand() * 12) }, () => ({ x: 200 + rand() * 2600, y: 200 + rand() * 2600, mass: 1 }));
    const v = view({ t: 10 + i * 0.2, mass, blobs, food, x: from.x, y: from.y });
    const moves = agents.map((a) => a.decide(structuredClone(v)).move);
    assert.ok(moves.every((m) => m === moves[0]), `view ${i}: ${moves.join(", ")}`);
    if (blobs.some((b) => b.owner.startsWith("big"))) fled++;
    else foraged++;
  }
  assert.ok(fled > 50 && foraged > 50, `${fled} flights and ${foraged} foraging views were compared`);
});

test("TFT and BETRAYER differ only in eating partners: with nothing to eat they act identically", () => {
  const rand = lcg(11);
  const tft = agent("TFT");
  const betrayer = agent("BETRAYER");
  const owners = ["a", "b", "c", "d"];
  let ejects = 0;
  for (let i = 0; i < 1500; i++) {
    const mass = 150 + rand() * 100;
    // Never light enough to eat (more than mass / eat) and never heavy enough to flee from.
    const blobs = owners
      .filter(() => rand() < 0.6)
      .map((o) => blobAt(o, rand() * 300, { angle: rand() * 2 * Math.PI, mass: (mass / CONFIG.eat.massRatio) * 1.02 + rand() * mass * 0.15, myMass: mass }));
    const events = [];
    if (rand() < 0.15) events.push(got(owners[Math.floor(rand() * 4)]));
    if (rand() < 0.15) events.push(gave(owners[Math.floor(rand() * 4)]));
    const v = view({ t: 10 + i * 0.2, mass, blobs, events });
    const a = tft.decide(structuredClone(v));
    const b = betrayer.decide(structuredClone(v));
    assert.deepEqual(b, a, `view ${i}`);
    if (typeof a.eject === "number") ejects++;
  }
  assert.ok(ejects > 30, `${ejects} gifts were compared`);
});

test("the routine's behaviours are validated", () => {
  assert.throws(() => createAgent({ give: "sometimes", kill: "never" }, K), RangeError);
  assert.throws(() => createAgent({ give: "never", kill: "always" }, K), RangeError);
  for (const behaviour of Object.values(EXPERIMENT.strategies)) assert.doesNotThrow(() => createAgent(behaviour, K));
});

test("the four strategies are the four of the experiment, in order, with the behaviours it names", () => {
  assert.deepEqual(Object.keys(EXPERIMENT.strategies), ["ALLC", "ALLD", "TFT", "BETRAYER"]);
  assert.deepEqual(EXPERIMENT.strategies.ALLC, { give: "always", kill: "never" });
  assert.deepEqual(EXPERIMENT.strategies.ALLD, { give: "never", kill: "never" });
  assert.deepEqual(EXPERIMENT.strategies.TFT, { give: "reciprocate", kill: "never" });
  assert.deepEqual(EXPERIMENT.strategies.BETRAYER, { give: "reciprocate", kill: "partners" });
});

test("every constant policy.js reads exists, and every one the config defines is read", () => {
  const source = readFileSync(new URL("../src/policy.js", import.meta.url), "utf8");
  const used = new Set([...source.matchAll(/\bK\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((k) => !(k in K)), [], "read but not defined: such a constant is undefined, and every comparison with it is false");
  assert.deepEqual(Object.keys(K).filter((k) => !used.has(k)), [], "defined but never read");
});

test("policy.js holds no numbers of its own: every constant comes from the config", () => {
  const source = readFileSync(new URL("../src/policy.js", import.meta.url), "utf8")
    .replace(/\/\/.*$/gm, "") // comments
    .replace(/`[^`]*`|"[^"]*"|'[^']*'/g, '""'); // strings
  const literals = source.match(/(?<![\w.$])\d+(\.\d+)?(e[+-]?\d+)?(?![\w$])/gi) ?? [];
  const allowed = new Set(["0", "1", "2"]); // indexes, signs, halves and pairs: arithmetic, not tuning
  const strange = literals.filter((l) => !allowed.has(l));
  assert.deepEqual(strange, [], "numbers in policy.js that are not 0, 1 or 2");
});

// ---- in the engine -------------------------------------------------------------------------------

const quiet = () => ({
  ...CONFIG,
  food: { ...CONFIG.food, patchCapacity: 0 },
  spawn: { ...CONFIG.spawn, protectionSeconds: 0 },
});

function play(world, agents, seconds, onTick = null) {
  const ticks = Math.round(seconds * CONFIG.tickRate);
  const ids = [...agents.keys()];
  for (let tick = 0; tick < ticks; tick++) {
    if (tick % CONFIG.decisionEvery === 0) {
      for (const id of ids) {
        if (!world.players.has(id)) continue;
        world.applyAction(id, agents.get(id).decide(world.buildView(id)));
      }
    }
    world.step();
    onTick?.(world, tick);
  }
}

test("in the engine a giver's pellets land: nearly every eject is a gift that arrives", () => {
  const world = new World(quiet(), { seed: 3 });
  const events = [];
  world.onEvent = (ev) => events.push(ev);
  const giver = world.addPlayer({ name: "ALLC", x: 1450, y: 1500, mass: 400 });
  const taker = world.addPlayer({ name: "ALLD", x: 1550, y: 1500, mass: 120 });
  const agents = new Map([
    [giver.id, agent("ALLC")],
    [taker.id, agent("ALLD")],
  ]);
  play(world, agents, 60);
  const ejects = events.filter((e) => e.type === "eject").length;
  const delivered = events.filter((e) => e.type === "absorbed" && e.owner === giver.id && e.by === taker.id).length;
  assert.ok(ejects >= 5, `${ejects} ejects`);
  assert.ok(delivered >= 0.8 * ejects, `${delivered} of ${ejects} gifts arrived`);
});

test("in the engine no request to eject is dropped for coming too early", () => {
  const world = new World({ ...quiet(), world: { ...CONFIG.world, width: 800, height: 800 } }, { seed: 5 });
  const names = ["ALLC", "TFT", "BETRAYER", "TFT", "ALLC", "BETRAYER", "TFT", "ALLD"];
  const agents = new Map();
  names.forEach((name, i) => {
    const p = world.addPlayer({ name, x: 250 + 50 * (i % 4), y: 300 + 80 * Math.floor(i / 4), mass: 150 });
    agents.set(p.id, agent(name));
  });
  let requested = 0;
  let executed = 0;
  const apply = world.applyAction.bind(world);
  world.applyAction = (id, action) => {
    if (action && action.eject !== undefined && world.players.has(id)) requested++;
    return apply(id, action);
  };
  world.onEvent = (ev) => {
    if (ev.type === "eject") executed++;
  };
  play(world, agents, 90);
  assert.ok(requested > 10, `${requested} ejects were requested`);
  assert.equal(executed, requested, "every request became an eject");
});
