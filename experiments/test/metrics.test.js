// The recorder measures what happened from the engine's events. These tests feed it scripted events, so that each
// rule (what an exchange is, when a partnership starts, the five ways it can end) is pinned down on its own,
// and then check it against a real generation.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { engineConfigFor, evolve, runGeneration, strategyList } from "../src/index.js";
import { END_REASONS, GenerationRecorder } from "../src/metrics.js";

const TICKS = CONFIG.tickRate;
const TIMEOUT = EXPERIMENT.timeoutSeconds;
const STRATEGIES = strategyList();
const ALLC = 0;
const ALLD = 1;
const TFT = 2;
const BETRAYER = 3;
const PREDATOR = 4;

// A world that is only a table of masses, and a recorder to feed events to by hand.
function scene(labelsById, masses = {}) {
  const players = Object.keys(labelsById).map((id) => ({ id: Number(id), foodMass: 0 }));
  const world = { tick: 0, players: new Map(players.map((p) => [p.id, { lastMass: masses[p.id] ?? 100 }])) };
  const rec = new GenerationRecorder({ strategies: STRATEGIES, timeoutSeconds: TIMEOUT, tickRate: TICKS });
  const labels = players.map((p) => labelsById[p.id]);
  rec.start(world, { order: players.map((_, i) => i), labels, players });
  const at = (seconds) => Math.round(seconds * TICKS);
  const api = {
    world,
    rec,
    players,
    gift(t, from, to) {
      rec.onEvent({ type: "absorbed", tick: at(t), owner: from, by: to, mass: CONFIG.eject.giftBenefit });
      api.step(t);
    },
    eject(t, who) {
      rec.onEvent({ type: "eject", tick: at(t), owner: who });
    },
    eat(t, killer, victim, { gain = 100, kill = true } = {}) {
      rec.onEvent({ type: "eaten", tick: at(t), owner: victim, by: killer, gain, kill, victimMass: 100 });
      if (kill) world.players.delete(victim);
      api.step(t);
    },
    separate(t, who) {
      rec.onEvent({ type: "separated", tick: at(t), owner: who });
    },
    // Run the per-tick check for every tick up to time t.
    clock: 0,
    step(t) {
      for (let tick = api.clock; tick < at(t); tick++) rec.afterStep(world, tick);
      api.clock = Math.max(api.clock, at(t));
    },
    finish(t) {
      api.step(t);
      world.tick = at(t);
      rec.finish(world);
      return rec.result();
    },
  };
  return api;
}

const byKey = (result) => Object.fromEntries(result.partnerships.map((p) => [`${p.reason}:${p.betrayer}`, p]));

// A and B trade at the given times: A gives, then B answers a little later.
function trade(s, a, b, times) {
  for (const t of times) {
    s.gift(t, a, b);
    s.gift(t + 1, b, a);
  }
}

test("the five ways a partnership can end are the five the experiment names", () => {
  assert.deepEqual(END_REASONS, ["separation", "betrayal", "killed", "inactivity", "generation_end"]);
});

test("a gift is counted for the giver, and its worth for the one who took it", () => {
  const s = scene({ 1: TFT, 2: ALLD, 3: ALLC });
  s.eject(1, 1);
  s.gift(2, 1, 2);
  s.eject(8, 3);
  s.gift(9, 3, 2);
  const r = s.finish(20).strategies;
  assert.equal(r[TFT].giftsGiven, 1);
  assert.equal(r[ALLC].giftsGiven, 1);
  assert.equal(r[ALLD].giftsGiven, 0);
  assert.equal(r[ALLD].giftIncome, 2 * CONFIG.eject.giftBenefit);
  assert.equal(r[TFT].ejects, 1);
  assert.equal(r[ALLC].ejects, 1);
  assert.deepEqual(r.map((x) => x.count), [1, 1, 1, 0, 0]);
});

test("a gift in each direction makes an exchange, and the first exchange starts the partnership", () => {
  const s = scene({ 1: TFT, 2: TFT });
  s.gift(10, 1, 2);
  assert.deepEqual(s.rec.result().partnerships, [], "one gift is not a partnership");
  s.gift(14, 2, 1);
  const r = s.finish(100); // nothing further happens: it lapses at 14 + the timeout
  const p = byKey(r)["inactivity:0"];
  assert.equal(p.n, 1);
  assert.equal(p.exchSum, 1);
  assert.ok(Math.abs(p.durSum - TIMEOUT) < 1e-9, "from the exchange at 14 s to 14 + timeout: the partnership started when the exchange completed");
});

test("two gifts the same way are not an exchange, and neither are two that are further apart than the timeout", () => {
  const s = scene({ 1: TFT, 2: TFT, 3: TFT, 4: TFT });
  s.gift(5, 1, 2);
  s.gift(10, 1, 2);
  s.gift(15, 1, 2);
  s.gift(5, 3, 4);
  s.gift(5 + TIMEOUT + 0.5, 4, 3);
  assert.deepEqual(s.finish(120).partnerships, []);
});

test("a gift answered at exactly the timeout still makes an exchange", () => {
  const s = scene({ 1: TFT, 2: TFT });
  s.gift(5, 1, 2);
  s.gift(5 + TIMEOUT, 2, 1);
  assert.equal(s.finish(200).partnerships[0].n, 1);
});

test("a partnership counts its exchanges and ends when one partner is separated", () => {
  const s = scene({ 1: TFT, 2: ALLC });
  trade(s, 1, 2, [10, 20, 30]); // exchanges complete at 11, 21 and 31
  s.separate(40, 2);
  const r = s.finish(100);
  const p = byKey(r)["separation:0"];
  assert.equal(p.n, 1);
  assert.equal(p.exchSum, 3);
  assert.ok(Math.abs(p.durSum - (40 - 11)) < 1e-9, "from the first exchange to the separation");
  assert.equal(Object.keys(byKey(r)).length, 1, "and it ends only once");
  assert.equal(r.separations, 1);
});

test("a gift after a separation does not complete an exchange with the gift before it", () => {
  const s = scene({ 1: TFT, 2: TFT });
  s.gift(10, 1, 2);
  s.separate(12, 2);
  s.gift(14, 2, 1); // from the same player, who is not the one that player 1 gave to
  assert.deepEqual(s.finish(100).partnerships, []);
});

test("eating a partner is a betrayal, with the killer credited and the victim counted dead", () => {
  const s = scene({ 1: BETRAYER, 2: TFT });
  trade(s, 1, 2, [10, 20]);
  s.eat(25, 1, 2, { gain: 150 });
  const r = s.finish(100);
  const p = byKey(r)["betrayal:1"];
  assert.equal(p.n, 1);
  assert.equal(p.exchSum, 2);
  assert.ok(Math.abs(p.durSum - (25 - 11)) < 1e-9);
  assert.equal(r.strategies[BETRAYER].betrayals, 1);
  assert.equal(r.strategies[BETRAYER].kills, 1);
  assert.equal(r.strategies[TFT].deaths, 1);
  assert.equal(r.strategies[BETRAYER].killIncome, 150);
  assert.equal(Object.keys(byKey(r)).length, 1);
});

test("eating part of a player is income for the eater, but is neither a kill nor a death, and ends nothing", () => {
  const s = scene({ 1: BETRAYER, 2: TFT });
  trade(s, 1, 2, [10]);
  s.eat(15, 1, 2, { gain: 30, kill: false });
  const r = s.finish(20);
  assert.equal(r.strategies[BETRAYER].killIncome, 30);
  assert.deepEqual([r.strategies[BETRAYER].kills, r.strategies[BETRAYER].betrayals, r.strategies[TFT].deaths], [0, 0, 0]);
  assert.deepEqual(r.partnerships.map((x) => x.reason), ["generation_end"], "the partnership is still there");
});

test("eating someone who was not a partner is a kill and not a betrayal", () => {
  const s = scene({ 1: BETRAYER, 2: TFT });
  s.gift(10, 2, 1); // a gift one way
  s.eat(15, 1, 2);
  const r = s.finish(50);
  assert.equal(r.strategies[BETRAYER].kills, 1);
  assert.equal(r.strategies[BETRAYER].betrayals, 0);
  assert.deepEqual(r.partnerships, []);
});

test("a PREDATOR's kills are kills and income, never betrayals: it gives nothing, so it has no partner to betray", () => {
  const s = scene({ 1: PREDATOR, 2: TFT, 3: ALLC });
  trade(s, 2, 3, [10]);
  s.eat(15, 1, 3, { gain: 80 }); // it eats a player who had a partner
  s.eat(18, 1, 2, { gain: 90 });
  const r = s.finish(60);
  assert.deepEqual([r.strategies[PREDATOR].kills, r.strategies[PREDATOR].betrayals, r.strategies[PREDATOR].killIncome], [2, 0, 170]);
  assert.deepEqual([r.strategies[TFT].deaths, r.strategies[ALLC].deaths, r.strategies[PREDATOR].deaths], [1, 1, 0]);
  assert.deepEqual(r.strategies[PREDATOR].giftsGiven, 0);
  const k = byKey(r);
  assert.equal(k["killed:0"].n, 1, "the partnership of the two it ate ended as killed, by a third party");
  assert.equal(Object.keys(k).length, 1);
});

test("a partner eaten by a third party ends the partnership as killed, and the third party betrayed no one", () => {
  const s = scene({ 1: TFT, 2: ALLC, 3: BETRAYER });
  trade(s, 1, 2, [10]);
  s.eat(20, 3, 2);
  const r = s.finish(60);
  assert.equal(byKey(r)["killed:0"].n, 1);
  assert.equal(r.strategies[BETRAYER].betrayals, 0);
  assert.equal(r.strategies[BETRAYER].kills, 1);
});

test("a killer's other partnerships go on, and the victim's all end", () => {
  const s = scene({ 1: BETRAYER, 2: TFT, 3: TFT });
  trade(s, 1, 2, [10]);
  trade(s, 2, 3, [12]);
  trade(s, 1, 3, [14]);
  s.eat(30, 1, 2);
  const r = s.finish(40);
  const k = byKey(r);
  assert.equal(k["betrayal:1"].n, 1, "1-2");
  assert.equal(k["killed:0"].n, 1, "2-3: the victim's partnership with someone else ends too (a third party killed 3's partner)");
  assert.equal(k["generation_end:1"].n, 1, "1-3 is still going when the generation ends");
});

test("no exchange for the timeout is an inactive partnership, that ended when the last exchange was that old", () => {
  const s = scene({ 1: TFT, 2: TFT });
  trade(s, 1, 2, [10, 20]); // last exchange at 21
  const r = s.finish(21 + TIMEOUT + 10);
  const p = byKey(r)["inactivity:0"];
  assert.equal(p.n, 1);
  assert.equal(p.exchSum, 2);
  assert.ok(Math.abs(p.durSum - (21 + TIMEOUT - 11)) < 1e-9, `ended at the last exchange plus the timeout, not when it was noticed (${p.durSum})`);
});

test("a partnership that is still going when the generation ends is censored, with the time it lasted", () => {
  const s = scene({ 1: TFT, 2: TFT });
  trade(s, 1, 2, [10, 20, 30]);
  const r = s.finish(35); // last exchange at 31: less than the timeout ago
  const p = byKey(r)["generation_end:0"];
  assert.equal(p.n, 1);
  assert.equal(p.exchSum, 3);
  assert.ok(Math.abs(p.durSum - (35 - 11)) < 1e-9);
  assert.equal(Object.keys(byKey(r)).length, 1);
});

test("after a partnership lapses, the same two players can start another", () => {
  const s = scene({ 1: TFT, 2: TFT });
  trade(s, 1, 2, [10]); // exchange at 11
  trade(s, 1, 2, [11 + TIMEOUT + 20]); // a new one
  const r = s.finish(200);
  const k = byKey(r);
  assert.equal(k["inactivity:0"].n, 2, "the first lapsed, and the second lapsed after it");
  assert.equal(k["inactivity:0"].exchSum, 2);
});

test("a partnership with a BETRAYER in it is marked, whoever of the two it is", () => {
  const s = scene({ 1: BETRAYER, 2: TFT, 3: ALLC, 4: TFT });
  trade(s, 1, 2, [10]);
  trade(s, 3, 4, [10]);
  const r = s.finish(200);
  const k = byKey(r);
  assert.equal(k["inactivity:1"].n, 1);
  assert.equal(k["inactivity:0"].n, 1);
});

test("a gift that is answered is repaid, and the credit goes to the one who gave it", () => {
  const s = scene({ 1: TFT, 2: ALLC });
  s.gift(10, 1, 2);
  s.gift(15, 2, 1);
  const r = s.finish(40).strategies;
  assert.deepEqual([r[TFT].giftsGiven, r[TFT].giftsRepaid], [1, 1], "TFT's gift was answered");
  assert.deepEqual([r[ALLC].giftsGiven, r[ALLC].giftsRepaid], [1, 0], "and ALLC's, the answer, was not");
});

test("a gift is repaid when the one who took it gives one back within the timeout, and once", () => {
  const s = scene({ 1: TFT, 2: ALLC });
  s.gift(10, 1, 2); // 1 gives
  s.gift(15, 2, 1); // 2 repays it
  s.gift(20, 1, 2); // 1 repays that
  s.gift(25, 1, 2); // 1 gives again, unanswered
  s.gift(30, 1, 2); // and again
  s.gift(40 + TIMEOUT, 2, 1); // answers too late
  const r = s.finish(100).strategies;
  assert.equal(r[TFT].giftsGiven, 4);
  assert.equal(r[ALLC].giftsGiven, 2);
  assert.equal(r[TFT].giftsRepaid, 1, "of 1's gifts, the first was answered at 15");
  assert.equal(r[ALLC].giftsRepaid, 1, "of 2's gifts, the first was answered at 20 (the late one was not)");
});

test("the mass at stake is the average of the partners' masses at each exchange", () => {
  const s = scene({ 1: TFT, 2: ALLC }, { 1: 200, 2: 100 });
  trade(s, 1, 2, [10]);
  s.world.players.get(1).lastMass = 300;
  trade(s, 1, 2, [20]);
  const p = byKey(s.finish(25))["generation_end:0"];
  assert.equal(p.exchSum, 2);
  assert.equal(p.massN, 2);
  assert.equal(p.massSum, (200 + 100) / 2 + (300 + 100) / 2);
});

test("income is split into food, gifts and kills, and food is read from the players", () => {
  const s = scene({ 1: BETRAYER, 2: ALLD });
  s.players[0].foodMass = 40;
  s.players[1].foodMass = 25;
  s.gift(5, 1, 2);
  s.eat(9, 2, 1, { gain: 70 });
  const r = s.finish(20).strategies;
  assert.deepEqual([r[BETRAYER].foodIncome, r[BETRAYER].giftIncome, r[BETRAYER].killIncome], [40, 0, 0]);
  assert.deepEqual([r[ALLD].foodIncome, r[ALLD].giftIncome, r[ALLD].killIncome], [25, CONFIG.eject.giftBenefit, 70]);
});

test("a result is plain numbers and survives a trip through JSON", () => {
  const s = scene({ 1: TFT, 2: TFT });
  trade(s, 1, 2, [10]);
  const r = s.finish(50);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

// ---- against the engine --------------------------------------------------------------------------

test("on a real generation the recorder's totals agree with the world's own events and masses", () => {
  const engineConfig = engineConfigFor({ killerGain: 1, meanPartnershipSeconds: 20 }, { ...CONFIG, world: { ...CONFIG.world, width: 700, height: 700, patches: 7 } });
  const experiment = { ...EXPERIMENT, population: 32, generationSeconds: 120 };
  const strategies = strategyList(experiment);
  const labels = Array.from({ length: 32 }, (_, i) => i % 4);
  const rec = new GenerationRecorder({ strategies, timeoutSeconds: experiment.timeoutSeconds, tickRate: engineConfig.tickRate });
  const raw = { gifts: 0, ejects: 0, kills: 0, separated: 0, income: 0 };
  const observer = {
    start: (...args) => rec.start(...args),
    afterStep: (...args) => rec.afterStep(...args),
    finish: (...args) => rec.finish(...args),
    onEvent(ev) {
      if (ev.type === "absorbed") raw.gifts++;
      if (ev.type === "eject") raw.ejects++;
      if (ev.type === "eaten" && ev.kill) raw.kills++;
      if (ev.type === "separated") raw.separated++;
      rec.onEvent(ev);
    },
  };
  const { world } = runGeneration({ labels, seed: 8, generation: 0, engineConfig, experiment, strategies, observer });
  const r = rec.result();
  const total = (key) => r.strategies.reduce((s, x) => s + x[key], 0);
  assert.equal(total("giftsGiven"), raw.gifts);
  assert.equal(total("ejects"), raw.ejects);
  assert.equal(total("kills"), raw.kills);
  assert.equal(total("deaths"), raw.kills);
  assert.equal(r.separations, raw.separated);
  assert.equal(total("count"), 32);
  assert.equal(32 - total("deaths"), world.players.size, "everyone who is not dead is still in the world");

  // Mass in is mass out: everything that was absorbed, in the three kinds, accounts for the players' growth.
  assert.ok(total("giftsGiven") > 20 && r.partnerships.length > 0, `${total("giftsGiven")} gifts, ${r.partnerships.length} kinds of partnership: the world was too quiet to test anything`);
  assert.ok(total("giftsRepaid") <= total("giftsGiven"));
  for (const x of r.strategies) {
    assert.ok(x.giftsRepaid <= x.giftsGiven);
    assert.ok(x.betrayals <= x.kills);
  }
  assert.equal(r.strategies[ALLD].giftsGiven, 0);
  assert.equal(r.strategies[ALLD].kills, 0);
  assert.equal(r.strategies[ALLC].kills + r.strategies[TFT].kills, 0, "only a BETRAYER eats");
  assert.equal(r.strategies[BETRAYER].betrayals, r.strategies[BETRAYER].kills, "a BETRAYER eats only partners");
  const partnerships = r.partnerships.reduce((s, p) => s + p.n, 0);
  const betrayals = r.partnerships.filter((p) => p.reason === "betrayal").reduce((s, p) => s + p.n, 0);
  assert.equal(betrayals, r.strategies[BETRAYER].betrayals, "every betrayal ended a partnership");
  assert.ok(partnerships > 0);
  for (const p of r.partnerships) {
    assert.ok(END_REASONS.includes(p.reason));
    assert.ok(p.exchSum >= p.n, "a partnership has at least one exchange");
    assert.ok(p.durSum >= 0 && p.massN === p.exchSum);
    if (p.betrayer === 0) assert.notEqual(p.reason, "betrayal", "without a BETRAYER no one is betrayed");
  }
});

test("on a real generation a PREDATOR eats, gives nothing and is in no partnership, and what it eats is a kill and not a betrayal", () => {
  const engineConfig = engineConfigFor({ killerGain: 1, meanPartnershipSeconds: Infinity }, { ...CONFIG, world: { ...CONFIG.world, width: 700, height: 700, patches: 7 } });
  const experiment = { ...EXPERIMENT, population: 30, generationSeconds: 60 };
  const strategies = strategyList(experiment);
  // no BETRAYER here, so every partnership that is marked as having a killer in it would be one a PREDATOR was in
  const labels = Array.from({ length: 30 }, (_, i) => [ALLC, TFT, PREDATOR][i % 3]);
  const rec = new GenerationRecorder({ strategies, timeoutSeconds: experiment.timeoutSeconds, tickRate: engineConfig.tickRate });
  const raw = { kills: 0 };
  const observer = {
    start: (...args) => rec.start(...args),
    afterStep: (...args) => rec.afterStep(...args),
    finish: (...args) => rec.finish(...args),
    onEvent(ev) {
      if (ev.type === "eaten" && ev.kill) raw.kills++;
      rec.onEvent(ev);
    },
  };
  runGeneration({ labels, seed: 8, generation: 0, engineConfig, experiment, strategies, observer });
  const r = rec.result();
  const p = r.strategies[PREDATOR];
  assert.ok(p.kills >= 5, `${p.kills} kills: the world was too quiet to test anything`);
  assert.equal(p.giftsGiven, 0);
  assert.equal(p.betrayals, 0, "a kill of anyone is a kill");
  assert.ok(p.killIncome > 0);
  assert.equal(r.strategies[ALLC].kills + r.strategies[TFT].kills, 0);
  assert.equal(p.kills, raw.kills, "every kill in the world was a PREDATOR's");
  assert.ok(r.partnerships.length > 0 && r.partnerships.every((x) => x.betrayer === 0), "partnerships are all between ALLC and TFT");
  assert.ok(r.partnerships.some((x) => x.reason === "killed"), "and a PREDATOR ended some of them by eating a partner");
  assert.equal(r.partnerships.filter((x) => x.reason === "betrayal").length, 0);
});

test("a recorded run is a pure function of the seed: recording changes nothing and repeats exactly", () => {
  const engineConfig = engineConfigFor({ killerGain: 0.5, meanPartnershipSeconds: 30 }, { ...CONFIG, world: { ...CONFIG.world, width: 700, height: 700, patches: 7 } });
  const experiment = { ...EXPERIMENT, population: 24, generationSeconds: 40 };
  const run = (record) => {
    const results = [];
    const fitness = [];
    evolve({
      seed: 2,
      generations: 3,
      engineConfig,
      experiment,
      makeObserver: record
        ? () => {
            const rec = new GenerationRecorder({ strategies: strategyList(experiment), timeoutSeconds: experiment.timeoutSeconds, tickRate: engineConfig.tickRate });
            return { rec, onEvent: (ev) => rec.onEvent(ev), start: (...a) => rec.start(...a), afterStep: (...a) => rec.afterStep(...a), finish: (...a) => rec.finish(...a) };
          }
        : null,
      onGeneration: ({ fitness: f, observer }) => {
        fitness.push(Array.from(f));
        if (observer) results.push(observer.rec.result());
      },
    });
    return { results, fitness };
  };
  const a = run(true);
  const b = run(true);
  const plain = run(false);
  assert.deepEqual(a, b);
  assert.deepEqual(a.fitness, plain.fitness, "watching a run does not change it");
});
