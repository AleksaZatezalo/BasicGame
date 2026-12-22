import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { CAUSE, Collector, POLICIES, initialCounts, runGeneration } from "../src/index.js";

const names = CONFIG.lab.strategies; // ALLC, ALLD, TFT, BETRAYER
const [ALLC, ALLD, TFT, BETRAYER] = [0, 1, 2, 3];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// ---- a scripted world --------------------------------------------------------------------------------

// Six players: slots 0..5, ids 11..16. Labels: ALLC, ALLC, TFT, TFT, BETRAYER, ALLD.
const LABELS = [ALLC, ALLC, TFT, TFT, BETRAYER, ALLD];
const id = (slot) => 11 + slot;

function scripted() {
  const config = { ...CONFIG, lab: { ...CONFIG.lab, partnership: { inactivitySeconds: 5 } } }; // 100 ticks
  const world = { tick: 0, players: new Map() };
  LABELS.forEach((_, slot) => world.players.set(id(slot), { id: id(slot), meta: slot, pub: 1000 + slot, lastMass: 100 + slot }));
  const c = new Collector(config);
  c.start(world, LABELS);
  const gift = (from, to, tick, extra = {}) => {
    world.tick = tick;
    c.event({ type: "absorbed", owner: id(from), ownerPub: world.players.get(id(from))?.pub ?? 1000 + from, by: id(to), mass: CONFIG.giftBenefit, ...extra });
  };
  const kill = (victim, killer, tick) => {
    world.tick = tick;
    world.players.delete(id(victim));
    c.lifecycle({ type: "died", playerId: id(victim), cause: "eaten", killerId: killer === null ? 0 : id(killer), tick });
  };
  const separate = (slot, tick) => {
    world.tick = tick;
    c.lifecycle({ type: "separated", playerId: id(slot), tick });
    world.players.get(id(slot)).pub += 5000;
  };
  const finish = (ran = 200) => {
    c.finish(world, ran);
    const players = LABELS.map(() => ({ income: { food: 1, gift: 2, own: 3, kill: 4 } }));
    return c.summary({ players, fitness: LABELS.map((_, s) => s * 10) }, [2, 1, 2, 1]);
  };
  return { c, world, gift, kill, separate, finish };
}

test("every pellet that reaches a different player is a given gift, and one that answers a gift is repaid", () => {
  const s = scripted();
  s.gift(2, 3, 10); // TFT gives TFT
  s.gift(3, 2, 20); // which repays it
  s.gift(2, 3, 30);
  s.gift(0, 5, 40); // ALLC gives ALLD, who never answers
  const out = s.finish();
  assert.deepEqual(out.strategies.map((x) => x.given), [1, 0, 3, 0]);
  assert.deepEqual(out.strategies.map((x) => x.repaid), [0, 0, 1, 0]);
  assert.equal(out.partnerships.exchanges, 1);
});

test("a pellet thrown before its owner moved away or died is a gift given, but is nobody's side of a partnership", () => {
  const s = scripted();
  s.gift(2, 3, 10);
  s.gift(3, 2, 11, { ownerPub: 1 }); // the pellet has the id the owner had before it separated
  s.gift(3, 2, 12);
  assert.equal(s.c.tally.repaid[TFT], 1, "only the pellet of the owner as it is now repays the first gift");
  s.world.players.delete(id(2));
  s.gift(2, 3, 13); // the pellet's owner is dead
  const out = s.finish();
  assert.equal(out.strategies[TFT].given, 4, "all four were gifts");
  assert.equal(out.strategies[TFT].repaid, 1);
});

test("a kill by the partner is a betrayal, and the other kills of a victim are third parties; a death with no killer is only a death", () => {
  const s = scripted();
  for (const [a, b] of [[2, 3], [4, 3], [0, 1]]) {
    s.gift(a, b, 10);
    s.gift(b, a, 11);
  }
  s.kill(3, 4, 50); // 3's partners are 2 and 4: the BETRAYER 4 ate it
  s.kill(1, 5, 60); // 5 is nobody's partner
  s.kill(0, null, 70);
  const out = s.finish();
  assert.deepEqual(out.strategies.map((x) => x.deaths), [2, 0, 1, 0]);
  assert.deepEqual(out.strategies.map((x) => x.kills), [0, 1, 0, 1]);
  assert.deepEqual(out.strategies.map((x) => x.betrayals), [0, 0, 0, 1]);
  const causes = out.rows.map((r) => [r[0], r[1], r[7]]);
  assert.deepEqual(causes.sort(), [[0, 1, CAUSE.third_party], [2, 3, CAUSE.third_party], [3, 4, CAUSE.betrayal]].sort());
  assert.equal(out.partnerships.ended.betrayal, 1);
});

test("a separation ends the pair and is counted, whoever it was", () => {
  const s = scripted();
  s.gift(2, 3, 10);
  s.gift(3, 2, 11);
  s.separate(3, 40);
  s.separate(5, 41);
  const out = s.finish();
  assert.equal(out.separations, 2);
  assert.deepEqual(out.rows, [[2, 3, TFT, TFT, 11, 40, 1, CAUSE.separation]]);
});

test("w is made from the partnerships in which nobody is a betrayer, and a partnership that the generation cut short is censored", () => {
  const s = scripted();
  // 2-3 (two TFT): three exchanges, then separation
  for (let i = 0; i < 3; i++) {
    s.gift(2, 3, 10 + 4 * i);
    s.gift(3, 2, 12 + 4 * i);
  }
  s.separate(2, 30);
  // 0-1 (two ALLC): one exchange, still going at the end
  s.gift(0, 1, 40);
  s.gift(1, 0, 41);
  // 3-4 (TFT and the BETRAYER): left out of w altogether
  s.gift(3, 4, 50);
  s.gift(4, 3, 51);
  s.gift(3, 4, 52);
  s.gift(4, 3, 53);
  const out = s.finish(80);
  assert.deepEqual(out.partnerships.w, { continuations: 2, terminations: 1, censored: 1, massSum: out.partnerships.w.massSum, massN: 8 });
  assert.equal(out.partnerships.ended.separation, 1);
  assert.equal(out.partnerships.ended.generation_end, 2, "the cut-off partnership of the BETRAYER is counted in the ends");
  assert.equal(out.partnerships.exchanges, 3 + 1 + 2);
  // the mass of both members at each exchange of a plain partnership: a player's mass is 100 + its slot
  assert.equal(out.partnerships.w.massSum, 3 * (102 + 103) + (100 + 101));
});

test("without a betrayer among the strategies nobody is left out of w", () => {
  const config = { ...CONFIG, lab: { ...CONFIG.lab, strategies: ["ALLC", "ALLD", "TFT"], roles: { reciprocator: "TFT", betrayer: "BETRAYER" } } };
  const c = new Collector(config);
  assert.equal(c.betrayer, -1);
  const world = { tick: 0, players: new Map([[1, { id: 1, meta: 0, pub: 1, lastMass: 100 }], [2, { id: 2, meta: 1, pub: 2, lastMass: 100 }]]) };
  c.start(world, [2, 2]);
  c.event({ type: "absorbed", owner: 1, ownerPub: 1, by: 2, mass: 24 });
  c.event({ type: "absorbed", owner: 2, ownerPub: 2, by: 1, mass: 24 });
  assert.equal(c.massN, 2);
});

test("the summary adds up what the players gained, by strategy, and averages their fitness", () => {
  const s = scripted();
  s.kill(1, 4, 100);
  const out = s.finish(200);
  assert.deepEqual(out.strategies.map((x) => x.count), [2, 1, 2, 1]);
  // a player's fitness here is 10 times its slot: ALLC are slots 0 and 1, ALLD slot 5, TFT slots 2 and 3, BETRAYER slot 4
  assert.deepEqual(out.strategies.map((x) => x.fitness), [(0 + 10) / 2, 50, (20 + 30) / 2, 40]);
  assert.deepEqual(out.strategies.map((x) => x.food), [2, 1, 2, 1]);
  assert.deepEqual(out.strategies.map((x) => x.kill), [8, 4, 8, 4]);
  // 200 ticks at 20 a second; slot 1 (ALLC) died at tick 100
  assert.deepEqual(out.strategies.map((x) => x.aliveSeconds), [5 + 10, 10, 20, 10]);
});

test("a strategy with nobody playing it has no fitness, not zero", () => {
  const c = new Collector(CONFIG);
  const world = { tick: 0, players: new Map([[1, { id: 1, meta: 0, pub: 1, lastMass: 100 }]]) };
  c.start(world, [TFT]);
  c.finish(world, 20);
  const out = c.summary({ players: [{ income: { food: 0, gift: 0, own: 0, kill: 0 } }], fitness: [7] }, [0, 0, 1, 0]);
  assert.deepEqual(out.strategies.map((x) => x.fitness), [null, null, 7, null]);
});

// ---- real generations --------------------------------------------------------------------------------

const small = (over = {}) => ({ ...CONFIG, ...over, lab: { ...CONFIG.lab, population: 100, generationSeconds: 120 } });

function play(config, seed = 5) {
  const counts = initialCounts(config.lab.population, names);
  const collector = new Collector(config);
  const seen = { eject: 0, absorbed: 0, separated: 0, died: [] };
  const observer = {
    start: (w, l) => collector.start(w, l),
    event: (e) => {
      if (e.type === "eject") seen.eject++;
      if (e.type === "absorbed") seen.absorbed++;
      collector.event(e);
    },
    lifecycle: (r) => {
      if (r.type === "separated") seen.separated++;
      collector.lifecycle(r);
    },
    tick: (w, t) => collector.tick(w, t),
    finish: (w, n) => collector.finish(w, n),
  };
  const result = runGeneration({ config, seed, generation: 0, counts, observer });
  return { result, counts, seen, out: collector.summary(result, counts), config };
}

const games = {};
const game = (key, over, seed) => (games[key] ??= play(small(over), seed));

test("what the collector counts matches what the engine did, in a whole generation", () => {
  const { result, counts, seen, out, config } = game("busy", { killerGain: 1, meanPartnershipSeconds: 20 });
  const total = (key) => sum(out.strategies.map((s) => s[key]));
  assert.equal(total("thrown"), seen.eject);
  assert.equal(total("given"), seen.absorbed);
  assert.equal(out.separations, seen.separated);
  assert.ok(out.separations > 50 && total("given") > 200 && total("deaths") > 3, "a busy game: there is something to count");
  assert.equal(total("gift"), total("given") * config.giftBenefit, "the gift income of the engine is the gifts that were given, at their worth");
  assert.equal(total("repaid"), out.partnerships.exchanges, "every repayment is an exchange of some partnership");
  assert.equal(total("deaths"), result.deaths.length);
  assert.equal(total("kills"), result.deaths.length, "everybody who dies here is eaten");
  assert.deepEqual(out.strategies.map((s) => s.count), counts);
});

test("only a betrayer ever kills, only a trader is ever in a partnership, and a kill of a partner is a betrayal", () => {
  const { out } = game("busy", { killerGain: 1, meanPartnershipSeconds: 20 });
  assert.deepEqual(out.strategies.map((s) => s.kills > 0), [false, false, false, true]);
  assert.equal(out.strategies[ALLD].given + out.strategies[ALLD].thrown, 0);
  assert.ok(out.rows.length > 20);
  for (const [a, b, sa, sb] of out.rows) assert.ok(sa !== ALLD && sb !== ALLD, `${a}-${b}: ALLD never gives, so it is nobody's partner`);
  const betrayals = sum(out.strategies.map((s) => s.betrayals));
  assert.equal(betrayals, out.partnerships.ended.betrayal);
  assert.equal(betrayals, out.rows.filter((r) => r[7] === CAUSE.betrayal).length);
  assert.ok(betrayals > 0 && betrayals <= out.strategies[BETRAYER].kills);
});

test("every partnership row is well formed, and each betrayal row is a kill of one of its two by the other", () => {
  const { result, out } = game("busy", { killerGain: 1, meanPartnershipSeconds: 20 });
  const { labels, ticks } = result;
  for (const [a, b, sa, sb, started, ended, exchanges, cause] of out.rows) {
    assert.ok(a < b);
    assert.equal(sa, labels[a]);
    assert.equal(sb, labels[b]);
    assert.ok(started >= 0 && started <= ended && ended <= ticks, `${started}..${ended} of ${ticks}`);
    assert.ok(exchanges >= 1);
    assert.ok(Number.isInteger(cause) && cause >= 0 && cause <= 4);
    if (cause === CAUSE.betrayal) {
      const death = result.deaths.find((d) => d.tick === ended && ((d.slot === a && d.killerSlot === b) || (d.slot === b && d.killerSlot === a)));
      assert.ok(death, `a death of ${a} or ${b} at ${ended} by the other`);
    }
    if (cause === CAUSE.generation_end) assert.equal(ended, ticks);
  }
  const byCause = Object.fromEntries(Object.entries(CAUSE).map(([name, code]) => [name, out.rows.filter((r) => r[7] === code).length]));
  assert.deepEqual(out.partnerships.ended, byCause);
  assert.equal(out.partnerships.ticks, sum(out.rows.map((r) => r[5] - r[4])));
  assert.equal(out.partnerships.exchanges, sum(out.rows.map((r) => r[6])));
});

test("w is what the rows of the partnerships without a betrayer say", () => {
  const { out } = game("busy", { killerGain: 1, meanPartnershipSeconds: 20 });
  const plain = out.rows.filter((r) => r[2] !== BETRAYER && r[3] !== BETRAYER);
  const { w } = out.partnerships;
  assert.ok(plain.length > 10);
  assert.equal(w.continuations, sum(plain.map((r) => r[6] - 1)));
  assert.equal(w.terminations, plain.filter((r) => r[7] !== CAUSE.generation_end).length);
  assert.equal(w.censored, plain.filter((r) => r[7] === CAUSE.generation_end).length);
  assert.equal(w.massN, 2 * sum(plain.map((r) => r[6])), "two masses for each exchange");
  const mass = w.massSum / w.massN;
  assert.ok(mass >= CONFIG.lab.startMass * 0.5 && mass < 2000, `a mean mass of ${mass}`);
});

test("player-seconds are what was lived: everybody for the whole generation, less what the dead did not live", () => {
  const { result, out, config } = game("busy", { killerGain: 1, meanPartnershipSeconds: 20 });
  const seconds = config.lab.generationSeconds;
  const lost = sum(result.deaths.map((d) => seconds - d.tick / config.tickRate));
  assert.ok(Math.abs(sum(out.strategies.map((s) => s.aliveSeconds)) - (config.lab.population * seconds - lost)) < 1e-6);
});

test("separations come at the rate that was set, as the collector sees them", () => {
  const { out, config } = game("busy", { killerGain: 1, meanPartnershipSeconds: 20 });
  const lived = sum(out.strategies.map((s) => s.aliveSeconds));
  const expected = lived / 20;
  assert.ok(Math.abs(out.separations - expected) < 4 * Math.sqrt(expected), `${out.separations} separations in ${lived} player-seconds, expected about ${expected.toFixed(0)}`);
  const never = game("never", { killerGain: 1 }); // meanPartnershipSeconds is Infinity
  assert.equal(never.out.separations, 0);
  assert.equal(never.out.partnerships.ended.separation, 0);
  assert.ok(config);
});

test("with no killer gain nobody gains from a kill, and the betrayals are still counted", () => {
  const { out } = game("spite", { killerGain: 0, meanPartnershipSeconds: 20 });
  assert.equal(sum(out.strategies.map((s) => s.kill)), 0);
  assert.ok(sum(out.strategies.map((s) => s.betrayals)) > 0);
});

test("the collector only watches: with it or without it the generation is the same", () => {
  const config = small({ killerGain: 1, meanPartnershipSeconds: 20 });
  const counts = initialCounts(100, names);
  const watched = runGeneration({ config, seed: 5, generation: 0, counts, observer: new Collector(config) });
  const alone = runGeneration({ config, seed: 5, generation: 0, counts });
  assert.deepEqual(watched.fitness, alone.fitness);
  assert.deepEqual(watched.deaths, alone.deaths);
  assert.ok(POLICIES);
});

test("a generation's measurements are the same when it is played again", () => {
  const again = play(small({ killerGain: 1, meanPartnershipSeconds: 20 }), 5);
  assert.deepEqual(again.out, game("busy", { killerGain: 1, meanPartnershipSeconds: 20 }).out);
});
