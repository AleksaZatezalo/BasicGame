import { CAUSE, CAUSES, Tracker } from "./partnerships.js";

// What is measured in a generation. A Collector follows one generation as an observer (see runGeneration),
// writes nothing to the world, and afterwards says what happened, by strategy:
//
//   count, fitness      how many played, and the mean fitness of those players
//   deaths, kills       players of the strategy that were eaten / that ate somebody
//   betrayals           kills of a partner (the killer and the victim were partners when it happened)
//   thrown, given       pellets ejected, and pellets that reached a different player (a gift given)
//   repaid              gifts given that answered a gift from the receiver that had not been answered yet
//   food, gift, own, kill   the mass gained from each source (what upkeep took is not subtracted)
//   aliveSeconds        player-seconds lived, which is what the rates are measured against
//
// and about partnerships (see partnerships.js), pooled over the generation:
//   ended        how many ended each way
//   ticks, exchanges   their total duration and number of exchanges
//   w            what the estimate of the continuation probability is made of, from the partnerships in which
//                nobody is a betrayer: exchanges that were followed by another (continuations), partnerships
//                that ended before the generation did (terminations) and those that did not (censored), and
//                the mass of the members at each exchange.

const zeros = (n) => new Array(n).fill(0);

export class Collector {
  constructor(config) {
    this.config = config;
    const { lab } = config;
    this.names = lab.strategies;
    this.k = this.names.length;
    this.betrayer = this.names.indexOf(lab.roles.betrayer); // -1 if nobody plays it: then nobody is excluded
    this.inactivityTicks = Math.round(lab.partnership.inactivitySeconds * config.tickRate);
    this.tickRate = config.tickRate;
  }

  start(world, labels) {
    const n = labels.length;
    this.world = world;
    this.labels = labels;
    this.slotOf = new Map(); // player id -> slot
    this.players = []; // slot -> player
    for (const p of world.players.values()) {
      this.slotOf.set(p.id, p.meta);
      this.players[p.meta] = p;
    }
    this.diedAt = new Array(n).fill(-1);
    this.tally = Object.fromEntries(["deaths", "kills", "betrayals", "thrown", "given", "repaid"].map((key) => [key, zeros(this.k)]));
    this.separations = 0;
    this.massSum = 0;
    this.massN = 0;
    this.tracker = new Tracker({ slots: n, inactivityTicks: this.inactivityTicks, onExchange: (pair) => this._exchange(pair) });
    this.ran = 0;
  }

  _plain(pair) {
    return this.labels[pair.lo] !== this.betrayer && this.labels[pair.hi] !== this.betrayer;
  }

  _exchange(pair) {
    if (!this._plain(pair)) return;
    this.massSum += this.players[pair.lo].lastMass + this.players[pair.hi].lastMass;
    this.massN += 2;
  }

  event(ev) {
    if (ev.type === "eject") {
      const slot = this.slotOf.get(ev.owner);
      if (slot !== undefined) this.tally.thrown[this.labels[slot]]++;
    } else if (ev.type === "absorbed") {
      const giver = this.slotOf.get(ev.owner);
      const receiver = this.slotOf.get(ev.by);
      if (giver === undefined || receiver === undefined) return;
      const label = this.labels[giver];
      this.tally.given[label]++;
      // A pellet thrown before its owner died or moved away is still a gift, but there is nobody to be partners with.
      const owner = this.world.players.get(ev.owner);
      if (owner !== undefined && owner.pub === ev.ownerPub && this.tracker.gift(giver, receiver, this.world.tick)) {
        this.tally.repaid[label]++;
      }
    }
  }

  lifecycle(rec) {
    if (rec.type === "separated") {
      this.separations++;
      this.tracker.separated(this.slotOf.get(rec.playerId), rec.tick);
    } else if (rec.type === "died") {
      const victim = this.slotOf.get(rec.playerId);
      const killer = rec.killerId ? (this.slotOf.get(rec.killerId) ?? null) : null;
      this.diedAt[victim] = rec.tick;
      this.tally.deaths[this.labels[victim]]++;
      const betrayal = this.tracker.died(victim, killer, rec.tick);
      if (killer !== null) {
        this.tally.kills[this.labels[killer]]++;
        if (betrayal) this.tally.betrayals[this.labels[killer]]++;
      }
    }
  }

  tick(world, tick) {
    if ((tick + 1) % this.tickRate === 0) this.tracker.expire(tick);
  }

  finish(world, ran) {
    this.ran = ran;
    this.tracker.finish(ran);
  }

  /**
   * The measurements of the generation, once it is over. `result` is what runGeneration returned and `counts` the
   * number of players of each strategy that it started with.
   */
  summary(result, counts) {
    const { k, labels, tally } = this;
    const income = { food: zeros(k), gift: zeros(k), own: zeros(k), kill: zeros(k) };
    const fitness = zeros(k);
    const aliveSeconds = zeros(k);
    labels.forEach((label, slot) => {
      const p = result.players[slot];
      for (const source of Object.keys(income)) income[source][label] += p.income[source];
      fitness[label] += result.fitness[slot];
      aliveSeconds[label] += (this.diedAt[slot] >= 0 ? this.diedAt[slot] : this.ran) / this.tickRate;
    });

    const ended = Object.fromEntries(CAUSES.map((name) => [name, 0]));
    const w = { continuations: 0, terminations: 0, censored: 0, massSum: this.massSum, massN: this.massN };
    let ticks = 0;
    let exchanges = 0;
    const rows = [];
    for (const pr of this.tracker.ended) {
      ended[pr.cause]++;
      ticks += pr.ended - pr.started;
      exchanges += pr.exchanges;
      rows.push([pr.a, pr.b, labels[pr.a], labels[pr.b], pr.started, pr.ended, pr.exchanges, CAUSE[pr.cause]]);
      if (this._plain({ lo: pr.a, hi: pr.b })) {
        w.continuations += pr.exchanges - 1;
        if (pr.cause === "generation_end") w.censored++;
        else w.terminations++;
      }
    }

    return {
      ticks: this.ran,
      strategies: this.names.map((name, i) => ({
        count: counts[i],
        fitness: counts[i] > 0 ? fitness[i] / counts[i] : null,
        deaths: tally.deaths[i],
        kills: tally.kills[i],
        betrayals: tally.betrayals[i],
        thrown: tally.thrown[i],
        given: tally.given[i],
        repaid: tally.repaid[i],
        food: income.food[i],
        gift: income.gift[i],
        own: income.own[i],
        kill: income.kill[i],
        aliveSeconds: aliveSeconds[i],
      })),
      separations: this.separations,
      partnerships: { ended, ticks, exchanges, w },
      rows,
    };
  }
}

/** A fresh collector for each generation: pass this as `makeObserver` to evolve(). */
export const collectorFor = (config) => () => new Collector(config);
