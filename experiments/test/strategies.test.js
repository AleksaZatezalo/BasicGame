import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { Brain, POLICIES, aim, deriveRules, flee, forage, gapTo } from "../src/index.js";

const rules = deriveRules(CONFIG);
const R = (mass) => rules.radiusFactor * Math.sqrt(mass);

const blob = (owner, x, y, mass, vx = 0, vy = 0) => ({ owner, x, y, mass, vx, vy });
// A view of a blob at (1500, 1500). `t` is the time since the start, in seconds.
function view({ t = 20, mass = 150, x = 1500, y = 1500, blobs = [], food = [], events = [] } = {}) {
  return { t, world: { width: CONFIG.world.width, height: CONFIG.world.height }, me: { id: "me", x, y, mass, cells: [{ id: 1, x, y, mass, vx: 0, vy: 0 }] }, blobs, food, events };
}
// A blob that is `edge` units from the edge of ours, straight ahead (+x).
const ahead = (owner, edge, mass = 100, mine = 150) => blob(owner, 1500 + R(mine) + R(mass) + edge, 1500, mass);
const gave = (to) => ({ type: "absorbed", owner: "me", by: to, x: 0, y: 0, mass: CONFIG.giftBenefit }); // our pellet reached `to`
const got = (from) => ({ type: "absorbed", owner: from, by: "me", x: 0, y: 0, mass: CONFIG.giftBenefit }); // we took a pellet of `from`
const brain = (name) => new Brain(POLICIES[name], rules);
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not within ${tolerance} of ${b}`);

// A pair that has traded: they gave us a gift and we gave them one.
function partnered(name, who = "X") {
  const b = brain(name);
  b.decide(view({ t: 1, events: [got(who), gave(who)], blobs: [] }));
  return b;
}

// ---- what the four have in common ------------------------------------------------------------------

test("all four forage the same way: with nobody near, the same view gives the same action", () => {
  const food = [
    { x: 1560, y: 1500, mass: 1 },
    { x: 1700, y: 1500, mass: 24 },
    { x: 1400, y: 1450, mass: 1 },
  ];
  const actions = CONFIG.lab.strategies.map((name) => brain(name).decide(view({ food })));
  for (const a of actions) assert.deepEqual(a, actions[0]);
  assert.deepEqual(actions[0].spare, []);
  near(actions[0].move, Math.atan2(0, 200), 1e-12); // the 24-mass gift 200 away beats a 1-mass pellet 60 away: 24/220 > 1/80
  assert.equal(actions[0].eject, undefined);
});

test("all four flee from a cell that can eat them, in the same way, and never stop to give or eat", () => {
  const threat = blob("big", 1500 + R(150) + R(300) + 40, 1500, 300); // 300 >= 1.2 * 150, its edge 40 from our edge
  const stranger = ahead("s", 30, 100);
  const actions = CONFIG.lab.strategies.map((name) => brain(name).decide(view({ blobs: [stranger, threat] })));
  for (const a of actions) {
    assert.equal(a.eject, undefined, "no gift while running");
    assert.deepEqual(a.spare, ["s", "big"], "and nobody is eaten");
    assert.equal(a.move, actions[0].move);
  }
  const away = Math.cos(actions[0].move);
  assert.ok(away < 0, "away from the threat, which is on the right");
});

test("a cell that is not heavy enough to eat us, or is too far away, is not run from", () => {
  const b = brain("ALLD");
  const notHeavy = blob("a", 1500 + 150, 1500, 150 * rules.eat - 1);
  const farAway = blob("b", 1500 + 1000, 1500, 600);
  const food = [{ x: 1500, y: 1700, mass: 1 }];
  const a = b.decide(view({ blobs: [notHeavy, farAway], food }));
  near(a.move, Math.PI / 2, 1e-12);
});

test("a heavy cell that we trade with is not run from, until it leaves a gift of ours unanswered for longer than we are patient", () => {
  for (const name of ["TFT", "ALLC", "BETRAYER"]) {
    const b = partnered(name); // traded at t = 1, and the last gift was ours
    const trusted = blob("X", 1500 + R(150) + R(300) + 40, 1500, 300); // 300 >= 1.2 * 150, and close
    const food = [{ x: 1500, y: 1700, mass: 1 }];
    const calm = b.decide(view({ t: 5, blobs: [trusted], food }));
    assert.ok(Math.cos(calm.move) >= 0, `${name} does not run (it goes for the food, or, if it gives to everyone, to the partner)`);
    const late = b.decide(view({ t: 1 + rules.patienceSeconds + 0.2, blobs: [trusted], food }));
    assert.ok(Math.cos(late.move) < 0, `${name} runs once its standing is gone`);
  }
  const stranger = brain("TFT").decide(view({ t: 5, blobs: [blob("X", 1500 + R(150) + R(300) + 40, 1500, 300)], food: [{ x: 1500, y: 1700, mass: 1 }] }));
  assert.ok(Math.cos(stranger.move) < 0, "a stranger that heavy is run from");
});

test("standing: a partner that answers is trusted, one that is silent for longer than the patience is not, and a stranger never is", () => {
  const b = partnered("TFT");
  assert.equal(b._trusts("X", 1), true);
  b.decide(view({ t: 10, events: [gave("X")] })); // we gave again, and it has not answered
  assert.equal(b._trusts("X", 10 + rules.patienceSeconds), true, "still inside the patience");
  assert.equal(b._trusts("X", 10 + rules.patienceSeconds + 0.1), false, "outside it");
  b.decide(view({ t: 40, events: [got("X")] }));
  assert.equal(b._trusts("X", 40), true, "an answer restores it");
  assert.equal(b._trusts("nobody", 40), false);
  const onlyTaken = brain("TFT");
  onlyTaken.decide(view({ t: 1, events: [got("Y")] }));
  assert.equal(onlyTaken._trusts("Y", 1), false, "one that gave to us and that we have not given to is not a partner yet");
  const onlyGiven = brain("TFT");
  onlyGiven.decide(view({ t: 1, events: [gave("Z")] }));
  assert.equal(onlyGiven._trusts("Z", 1), false, "nor one that has taken and not given");
});

test("a player that dies does not matter to the books, and a view with no events changes nothing", () => {
  const b = partnered("TFT");
  const before = JSON.stringify([...b.book]);
  b.decide(view({ t: 2, events: [{ type: "eject", owner: "q", x: 1, y: 1, angle: 0 }, { type: "eaten", owner: "q", by: "r", x: 1, y: 1 }] }));
  assert.equal(JSON.stringify([...b.book]), before);
});

// ---- giving ----------------------------------------------------------------------------------------

test("ALLD never gives, whoever is near and whatever they did", () => {
  const b = brain("ALLD");
  for (let t = 0; t < 100; t += 5) {
    const a = b.decide(view({ t, blobs: [ahead("s", 20)], events: [got("s")] }));
    assert.equal(a.eject, undefined);
  }
  assert.equal(b.lastShot, -Infinity);
});

test("ALLC gives to the first player it meets, again and again, as soon as the cooldown is over", () => {
  const b = brain("ALLC");
  const s = ahead("s", 40);
  assert.ok(b.decide(view({ t: 10, blobs: [s] })).eject !== undefined, "a gift to a stranger");
  assert.equal(b.decide(view({ t: 12, blobs: [s] })).eject, undefined, "inside the cooldown");
  assert.equal(b.decide(view({ t: 10 + rules.giftCooldown - 0.2, blobs: [s] })).eject, undefined, "just inside it");
  assert.ok(b.decide(view({ t: 10 + rules.giftCooldown, blobs: [s] })).eject !== undefined, "and again when it is over, to the same player, whatever it did");
});

test("ALLC heads for somebody it can give to, and only when it can", () => {
  const b = brain("ALLC");
  const far = ahead("s", 150);
  const a = b.decide(view({ t: 10, blobs: [far] }));
  assert.equal(a.eject, undefined, "too far for the pellet to land");
  near(a.move, 0, 1e-9); // straight at it
  const beyond = ahead("s", rules.giftRange + 50);
  const c = b.decide(view({ t: 10, blobs: [beyond], food: [{ x: 1500, y: 1700, mass: 1 }] }));
  near(c.move, Math.PI / 2, 1e-12);
  b.decide(view({ t: 20, blobs: [ahead("s", 40)] })); // throws
  const resting = b.decide(view({ t: 21, blobs: [ahead("s", 150)], food: [{ x: 1500, y: 1700, mass: 1 }] }));
  near(resting.move, Math.PI / 2, 1e-12);
});

test("nobody gives below the minimum mass", () => {
  for (const name of ["ALLC", "TFT", "BETRAYER"]) {
    const b = brain(name);
    const light = b.decide(view({ t: 10, mass: rules.minGiveMass - 1, blobs: [ahead("s", 40, 100, rules.minGiveMass - 1)] }));
    assert.equal(light.eject, undefined, name);
    const enough = b.decide(view({ t: 10, mass: rules.minGiveMass, blobs: [ahead("s", 40, 100, rules.minGiveMass)] }));
    assert.ok(enough.eject !== undefined, name);
  }
});

test("TFT opens with a gift to a stranger, but not to a crowd of them at once", () => {
  const b = brain("TFT");
  const first = b.decide(view({ t: 10, blobs: [ahead("s1", 40)] }));
  assert.ok(first.eject !== undefined);
  const second = b.decide(view({ t: 10 + rules.giftCooldown, blobs: [ahead("s2", 40)] }));
  assert.equal(second.eject, undefined, `a second opening gift waits ${rules.openEverySeconds} s`);
  const third = b.decide(view({ t: 10 + rules.openEverySeconds, blobs: [ahead("s2", 40)] }));
  assert.ok(third.eject !== undefined);
});

test("TFT does not open with a gift to a stranger that is far away", () => {
  const b = brain("TFT");
  const a = b.decide(view({ t: 10, blobs: [ahead("s", rules.giftRange + 10)], food: [{ x: 1500, y: 1700, mass: 1 }] }));
  assert.equal(a.eject, undefined);
  near(a.move, Math.PI / 2, 1e-12);
});

test("TFT repays a gift with a gift, once, and a debt it cannot deliver is let go after the patience", () => {
  const b = brain("TFT");
  const x = ahead("X", 40);
  const a1 = b.decide(view({ t: 30, blobs: [x], events: [got("X")] }));
  assert.ok(a1.eject !== undefined, "repays");
  const a2 = b.decide(view({ t: 30 + rules.giftCooldown, blobs: [x], events: [gave("X")] }));
  assert.equal(a2.eject, undefined, "it has been repaid: nothing is owed now");

  const c = brain("TFT");
  c.decide(view({ t: 30, events: [got("X")] })); // owes X a gift but X is out of sight
  assert.equal(c.book.get("X").owed, 1);
  const late = c.decide(view({ t: 30 + rules.patienceSeconds + 0.2, blobs: [x] }));
  assert.equal(c.book.get("X").owed, 0, "forgotten");
  assert.equal(late.eject, undefined, "and a partner that long gone is no longer given a gift just for being there");
});

test("TFT owes at most maxOwed gifts to one player, and a gift it never lands is given up after maxShots", () => {
  const b = brain("TFT");
  const events = Array.from({ length: 5 }, () => got("X"));
  b.decide(view({ t: 30, events }));
  assert.equal(b.book.get("X").owed, rules.maxOwed);

  const c = brain("TFT");
  c.decide(view({ t: 10, events: [got("X")] }));
  const x = ahead("X", 40);
  let shots = 0;
  for (let i = 0; i < 6; i++) if (c.decide(view({ t: 10 + (i + 1) * rules.giftCooldown, blobs: [x] })).eject !== undefined) shots++;
  assert.equal(shots, rules.maxShots, "two throws that never arrive, then it stops");
});

test("TFT feeds a player who answered an opening gift, and never again one who took it and gave nothing", () => {
  const b = brain("TFT");
  b.decide(view({ t: 10, blobs: [ahead("Y", 40)] })); // opening gift to Y
  b.decide(view({ t: 12, events: [gave("Y")] })); // it arrives
  const again = b.decide(view({ t: 10 + 2 * rules.openEverySeconds, blobs: [ahead("Y", 40)] }));
  assert.equal(again.eject, undefined, "Y took a gift and gave none: it is not a stranger any more, and it is not owed");
  const later = b.decide(view({ t: 70, blobs: [ahead("Y", 40)], events: [got("Y")] }));
  assert.ok(later.eject !== undefined, "until it does give");
});

test("the strategies that give throw straight at where the target will be", () => {
  const b = brain("TFT");
  const moving = blob("s", 1500 + R(150) + R(100) + 60, 1500, 100, 0, 100); // moving down at 100 a second
  const a = b.decide(view({ t: 10, blobs: [moving] }));
  assert.ok(a.eject !== undefined);
  assert.equal(a.move, a.eject, "it moves the way it throws");
  const { angle } = aim(view().me, moving, rules);
  near(a.eject, angle);
  assert.ok(a.eject > 0, "aimed below the target's present place: it is moving down");
});

// ---- who eats whom ---------------------------------------------------------------------------------

test("nobody but a betrayer ever leaves a player off the spare list", () => {
  const lighter = ahead("light", 20, 60);
  const equal = blob("equal", 1500, 1560, 150);
  const heavier = blob("heavy", 1500, 1900, 400);
  for (const name of ["ALLC", "ALLD", "TFT"]) {
    const b = partnered(name, "light");
    const a = b.decide(view({ t: 5, blobs: [lighter, equal, heavier] }));
    assert.deepEqual(a.spare, ["light", "equal", "heavy"], `${name} spares everybody in sight, even a trading partner it could eat`);
  }
});

test("a betrayer eats a trading partner it can eat, and only that", () => {
  const prey = ahead("X", 30, 100, 150); // 150 >= 1.2 * 100
  const stranger = blob("S", 1500, 1900, 100); // light enough too, but out of reach for a gift
  const b = partnered("BETRAYER");
  const a = b.decide(view({ t: 5, blobs: [prey, stranger] }));
  assert.deepEqual(a.spare, ["S"], "the partner is not spared, the stranger is");
  assert.equal(a.eject, undefined, "nothing is given to a victim");
  near(a.move, 0, 1e-9); // at it

  const heavier = ahead("X", 30, 140, 150);
  const c = partnered("BETRAYER").decide(view({ t: 5, blobs: [heavier] }));
  assert.deepEqual(c.spare, ["X"], "a partner that is too heavy to eat is spared");

  const onlyStranger = brain("BETRAYER").decide(view({ t: 5, blobs: [ahead("S", 30, 60)] }));
  assert.deepEqual(onlyStranger.spare, ["S"], "a stranger it could eat is spared: betrayal needs trust first");
});

test("a betrayer needs a partner that has been given to AND has given: one of the two is not trade", () => {
  for (const events of [[got("X")], [gave("X")]]) {
    const b = brain("BETRAYER");
    b.decide(view({ t: 1, events }));
    const a = b.decide(view({ t: 2, blobs: [ahead("X", 30, 60)] }));
    assert.deepEqual(a.spare, ["X"]);
  }
});

test("a betrayer's chase is given up after chaseSeconds without getting closer, and the victim is left alone for sulkSeconds", () => {
  const b = partnered("BETRAYER");
  const runner = (x) => blob("X", x, 1500, 100);
  let t = 5;
  let a = b.decide(view({ t, blobs: [runner(1900)] }));
  assert.deepEqual(a.spare, [], "the chase begins");
  t += rules.chaseSeconds - 0.2;
  a = b.decide(view({ t, blobs: [runner(1900)] }));
  assert.deepEqual(a.spare, [], "not yet");
  t += 0.6;
  a = b.decide(view({ t, blobs: [runner(1900)] }));
  assert.deepEqual(a.spare, ["X"], "given up: it is spared now");
  t += rules.sulkSeconds - 1;
  a = b.decide(view({ t, blobs: [runner(1900)] }));
  assert.deepEqual(a.spare, ["X"], "still sulking");
  t += 1.5;
  a = b.decide(view({ t, blobs: [runner(1900)] }));
  assert.deepEqual(a.spare, [], "and the chase can start again");
});

test("a chase that is getting somewhere is not given up", () => {
  const b = partnered("BETRAYER");
  let x = 2000;
  for (let t = 5; t < 5 + 3 * rules.chaseSeconds; t += 0.2) {
    x -= 3; // closing in at 15 units a second
    const a = b.decide(view({ t, blobs: [blob("X", x, 1500, 100)] }));
    assert.deepEqual(a.spare, [], `still chasing at ${t.toFixed(1)}`);
  }
});

test("a betrayer plays tit for tat with everybody else: it repays, opens, and throws like TFT", () => {
  const same = (name, views) => {
    const b = brain(name);
    return views.map((v) => JSON.stringify({ ...b.decide(v), spare: undefined }));
  };
  const script = [
    view({ t: 10, blobs: [ahead("s1", 40, 140)] }), // too heavy to eat, whoever it is
    view({ t: 16, blobs: [ahead("s2", 40, 140)], events: [gave("s1")] }),
    view({ t: 30, blobs: [ahead("s1", 40, 140)], events: [got("s1")] }),
    view({ t: 36, blobs: [ahead("s1", 40, 140)], events: [gave("s1")] }),
  ];
  assert.deepEqual(same("BETRAYER", script), same("TFT", script));
});

// ---- the books -------------------------------------------------------------------------------------

test("the books count what was absorbed, in both directions, and ignore everybody else's pellets", () => {
  const b = brain("TFT");
  b.decide(view({ t: 3, events: [got("A"), got("A"), gave("B"), { type: "absorbed", owner: "C", by: "D", x: 0, y: 0, mass: 24 }] }));
  assert.deepEqual(b.book.get("A"), { gave: 0, got: 2, owed: 2, since: 3, shots: 0, waitingSince: null });
  assert.deepEqual(b.book.get("B"), { gave: 1, got: 0, owed: 0, since: 0, shots: 0, waitingSince: 3 });
  assert.equal(b.book.has("C"), false);
  assert.equal(b.book.has("D"), false);
});

test("a brain starts every generation knowing nothing, and two brains never share a book", () => {
  const a = brain("TFT");
  const b = brain("TFT");
  a.decide(view({ t: 1, events: [got("X")] }));
  assert.equal(b.book.size, 0);
  assert.equal(brain("TFT").book.size, 0);
});

test("the policies are what they are described to be", () => {
  assert.deepEqual(POLICIES.ALLC, { give: "everyone", betray: false });
  assert.deepEqual(POLICIES.ALLD, { give: "no one", betray: false });
  assert.deepEqual(POLICIES.TFT, { give: "reciprocal", betray: false });
  assert.deepEqual(POLICIES.BETRAYER, { give: "reciprocal", betray: true });
  assert.deepEqual(Object.keys(POLICIES), CONFIG.lab.strategies);
  assert.throws(() => Object.assign(POLICIES.TFT, { betray: true }), TypeError, "frozen: a strategy cannot be changed by accident");
});

test("every number the strategies use comes from the config", () => {
  const changed = deriveRules({ ...CONFIG, giftCooldown: 9, eat: { massRatio: 1.5 }, cell: { ...CONFIG.cell, speedFactor: 600, radiusFactor: 3 }, lab: { ...CONFIG.lab, behaviour: { ...CONFIG.lab.behaviour, reach: 33 } } });
  assert.equal(changed.giftCooldown, 9);
  assert.equal(changed.eat, 1.5);
  assert.equal(changed.speedFactor, 600);
  assert.equal(changed.radiusFactor, 3);
  assert.equal(changed.reach, 33);
  assert.equal(rules.ejectRange, 150);
  assert.equal(rules.giftCost, 12);
});

// ---- the helpers -----------------------------------------------------------------------------------

test("gapTo measures to the edge of a cell, and aim says how far apart the two edges are", () => {
  const me = view().me;
  const b = blob("b", 1500 + 100, 1500, 100);
  near(gapTo(me, b, rules), 100 - R(100));
  near(aim(me, b, rules).edge, 100 - R(100) - R(150));
  near(aim(me, b, rules).angle, 0);
});

test("fleeing turns away from walls rather than into them", () => {
  const me = { x: 60, y: 1500, mass: 150 }; // by the left wall, with the threat on the right: straight away is the wall
  const threat = blob("big", 60 + 150, 1500, 400);
  const angle = flee(me, [threat], rules);
  const reach = rules.fleeLookaheadSeconds * (rules.speedFactor / Math.sqrt(me.mass));
  const x = me.x + reach * Math.cos(angle);
  assert.ok(x > R(150) + rules.fleeWallMargin, `${x} is inside the arena`);
  const open = flee({ x: 1500, y: 1500, mass: 150 }, [blob("big", 1650, 1500, 400)], rules);
  near(Math.abs(open), Math.PI, 1e-9);
});

test("foraging takes the most mass per distance, skips pellets in a danger zone, and heads for the middle when there is nothing", () => {
  const me = { x: 1000, y: 1000, mass: 100 };
  const food = [
    { x: 1100, y: 1000, mass: 1 },
    { x: 1000, y: 1400, mass: 24 },
    { x: 900, y: 1000, mass: 1 },
  ];
  near(forage(me, food, [], rules), Math.atan2(400, 0));
  const guard = blob("g", 1000, 1400, 300);
  near(forage(me, food, [guard], rules), 0, 1e-9, "the gift is guarded, so the nearest of the rest");
  near(forage(me, [], [], rules), Math.atan2(500, 500));
});
