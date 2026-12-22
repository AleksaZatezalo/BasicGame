import test from "node:test";
import assert from "node:assert/strict";
import { CAUSE, CAUSES, Tracker } from "../src/index.js";

const WINDOW = 100; // ticks of silence after which a partnership is over
const make = (slots = 6, onExchange = null) => new Tracker({ slots, inactivityTicks: WINDOW, onExchange });
const only = (t) => {
  assert.equal(t.ended.length, 1, `one partnership ended, not ${t.ended.length}`);
  return t.ended[0];
};

test("one-sided giving is never a partnership, however much of it there is", () => {
  const t = make();
  for (let tick = 0; tick < 50; tick++) assert.equal(t.gift(0, 1, tick), false);
  assert.equal(t.active, 0);
  t.finish(60);
  assert.deepEqual(t.ended, []);
});

test("a partnership starts with the gift that makes it two-sided, and that gift is an exchange", () => {
  const t = make();
  assert.equal(t.gift(0, 1, 10), false);
  assert.equal(t.gift(0, 1, 20), false);
  assert.equal(t.active, 0);
  assert.equal(t.gift(1, 0, 30), true, "the answer repays one of the two gifts");
  assert.equal(t.active, 1);
  t.finish(40);
  assert.deepEqual(only(t), { a: 0, b: 1, started: 30, ended: 40, exchanges: 1, cause: "generation_end" });
});

test("an exchange is a gift that is repaid: the exchanges of a pair are the smaller of the gifts each has given", () => {
  const t = make();
  const repaid = [];
  // 0 gives; 1 repays it; 1 gives twice more, with nothing to repay; 0 repays those two; 0 gives; 1 repays it
  for (const [from, to] of [[0, 1], [1, 0], [1, 0], [1, 0], [0, 1], [0, 1], [0, 1], [1, 0]]) repaid.push(t.gift(from, to, repaid.length));
  assert.deepEqual(repaid, [false, true, false, false, true, true, false, true]);
  t.finish(20);
  assert.equal(only(t).exchanges, 4, "four gifts each way");
});

test("the order of the two players does not matter", () => {
  const forward = make();
  const backward = make();
  for (const [t, [a, b]] of [[forward, [2, 5]], [backward, [5, 2]]]) {
    t.gift(a, b, 1);
    t.gift(b, a, 2);
    t.separated(a, 9);
  }
  assert.deepEqual(forward.ended, backward.ended);
  assert.deepEqual(forward.ended[0], { a: 2, b: 5, started: 2, ended: 9, exchanges: 1, cause: "separation" });
});

test("separation ends it, whichever of the two moved, and the others' partnerships go on", () => {
  for (const mover of [0, 1]) {
    const t = make();
    t.gift(0, 1, 1);
    t.gift(1, 0, 2);
    t.gift(2, 3, 1);
    t.gift(3, 2, 2);
    t.separated(mover, 30);
    assert.equal(only(t).cause, "separation");
    assert.equal(only(t).ended, 30);
    assert.equal(t.active, 1);
  }
});

test("after a separation the two are strangers: half of an exchange from before does not count towards a new partnership", () => {
  const t = make();
  t.gift(0, 1, 1); // 0 has given, 1 has not answered
  t.separated(0, 5);
  assert.equal(t.gift(1, 0, 6), false, "a gift of 1 to the new 0 does not complete an exchange: the old one is gone");
  assert.equal(t.active, 0);
  assert.deepEqual(t.ended, [], "and nothing ended: there was no partnership");
  assert.equal(t.gift(0, 1, 7), true, "it takes a gift each way since the separation");
});

test("being eaten by the partner is a betrayal, and being eaten by anybody else is a third party", () => {
  const betrayed = make();
  betrayed.gift(0, 1, 1);
  betrayed.gift(1, 0, 2);
  assert.equal(betrayed.died(1, 0, 20), true);
  assert.deepEqual(only(betrayed), { a: 0, b: 1, started: 2, ended: 20, exchanges: 1, cause: "betrayal" });

  const third = make();
  third.gift(0, 1, 1);
  third.gift(1, 0, 2);
  assert.equal(third.died(1, 4, 20), false, "somebody else ate it: no betrayal");
  assert.equal(only(third).cause, "third_party");
  assert.equal(third.active, 0);
});

test("one death can end several partnerships, each in its own way", () => {
  const t = make();
  for (const other of [1, 2, 3]) {
    t.gift(0, other, 1);
    t.gift(other, 0, 2);
  }
  assert.equal(t.active, 3);
  assert.equal(t.died(0, 2, 10), true);
  const causes = Object.fromEntries(t.ended.map((p) => [p.b, p.cause]));
  assert.deepEqual(causes, { 1: "third_party", 2: "betrayal", 3: "third_party" });
});

test("a kill of somebody the killer was not partners with does not count as a betrayal, and ends nothing between them", () => {
  const t = make();
  t.gift(0, 1, 1); // one-sided: 0 has given to 1, nothing back
  assert.equal(t.died(1, 0, 5), false);
  assert.deepEqual(t.ended, []);
  assert.equal(t.died(2, null, 6), false, "not eaten at all");
});

test("a partnership that is silent for longer than the window is over, as of its last gift", () => {
  const t = make();
  t.gift(0, 1, 10);
  t.gift(1, 0, 20);
  t.gift(0, 1, 40); // a second exchange needs the reply
  t.gift(1, 0, 50); // last gift
  t.expire(50 + WINDOW);
  assert.equal(t.active, 1, "exactly the window of silence is not yet longer than it");
  t.expire(50 + WINDOW + 1);
  assert.equal(t.active, 0);
  assert.deepEqual(only(t), { a: 0, b: 1, started: 20, ended: 50, exchanges: 2, cause: "inactivity" });
});

test("inactivity is noticed when something else happens to the pair, before it is dealt with", () => {
  const t = make();
  t.gift(0, 1, 0);
  t.gift(1, 0, 1);
  t.died(1, 0, 1 + WINDOW + 50); // eaten long after they stopped trading: not a betrayal of a partner
  assert.equal(only(t).cause, "inactivity");
  assert.equal(only(t).ended, 1);

  const u = make();
  u.gift(0, 1, 0);
  u.gift(1, 0, 1);
  u.gift(0, 1, 1 + WINDOW + 5); // a gift after the window: the old partnership is over, and this starts a new pair state
  assert.equal(u.ended[0].cause, "inactivity");
  assert.equal(u.active, 0, "one gift is not a partnership");
  assert.equal(u.gift(1, 0, 1 + WINDOW + 6), true, "but the answer makes a new one");
  assert.equal(u.active, 1);
});

test("a gift inside the window keeps the partnership going and moves the window", () => {
  const t = make();
  t.gift(0, 1, 0);
  t.gift(1, 0, 1);
  for (let tick = 1 + WINDOW; tick < 1 + 10 * WINDOW; tick += WINDOW) {
    t.gift(tick % 2 ? 0 : 1, tick % 2 ? 1 : 0, tick);
  }
  assert.deepEqual(t.ended, []);
  assert.equal(t.active, 1);
});

test("when the generation ends the partnerships still going are cut short at that time", () => {
  const t = make();
  t.gift(0, 1, 5);
  t.gift(1, 0, 6);
  t.gift(2, 3, 7);
  t.gift(3, 2, 8);
  t.gift(4, 5, 9); // not a partnership
  t.finish(60);
  assert.deepEqual(t.ended.map((p) => [p.a, p.b, p.started, p.ended, p.cause]), [[0, 1, 6, 60, "generation_end"], [2, 3, 8, 60, "generation_end"]]);
  t.finish(60);
  assert.equal(t.ended.length, 2, "and it is done once");

  const late = make();
  late.gift(0, 1, 5);
  late.gift(1, 0, 6);
  late.finish(6 + WINDOW + 1);
  assert.equal(only(late).cause, "inactivity", "one that had already been silent for longer than the window had ended before");
});

test("a pair that has ended starts again from nothing", () => {
  const t = make();
  t.gift(0, 1, 1);
  t.gift(1, 0, 2);
  t.separated(1, 3);
  t.gift(0, 1, 4);
  assert.equal(t.active, 0);
  t.gift(1, 0, 5);
  assert.equal(t.active, 1);
  t.finish(9);
  assert.deepEqual(t.ended.map((p) => [p.started, p.ended, p.exchanges, p.cause]), [[2, 3, 1, "separation"], [5, 9, 1, "generation_end"]]);
});

test("the exchange callback hears each completed exchange, with the pair and its count so far", () => {
  const heard = [];
  const t = make(6, (pair) => heard.push([pair.lo, pair.hi, pair.exchanges]));
  t.gift(3, 1, 1);
  t.gift(1, 3, 2);
  t.gift(1, 3, 3);
  t.gift(3, 1, 4);
  assert.deepEqual(heard, [[1, 3, 1], [1, 3, 2]]);
});

test("the causes have the same numbers everywhere", () => {
  assert.deepEqual(CAUSES, ["separation", "betrayal", "third_party", "inactivity", "generation_end"]);
  CAUSES.forEach((name, i) => assert.equal(CAUSE[name], i));
  assert.throws(() => (CAUSE.other = 1), TypeError, "frozen");
});
