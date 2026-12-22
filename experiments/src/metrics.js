// What happened in one generation, measured from the engine's own events (never from what a strategy
// believed). Players are identified by their internal ids here, so a separation, which changes a
// player's public id, is something to record rather than something to be fooled by.
//
// Partnerships. A gift is an `absorbed` event. An exchange completes when a gift in each direction
// has arrived, neither older than the timeout. The first completed exchange starts a partnership.
// A partnership ends, and is recorded once, for exactly one of these reasons:
//   separation       either partner was separated (it has a new id: the other has lost it)
//   betrayal         one partner ate the other
//   killed           a partner was eaten by someone else
//   inactivity       no exchange for the timeout (it ends at the last exchange plus the timeout)
//   generation_end   the generation ended first: the partnership is censored, its end unknown

export const END_REASONS = ["separation", "betrayal", "killed", "inactivity", "generation_end"];

const pairKey = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a);
const dirKey = (from, to) => from * 65536 + to;

/** An observer for runGeneration(): hand it in and read result() afterwards. */
export class GenerationRecorder {
  /** strategies: [[name, behaviour], ...] in label order. */
  constructor({ strategies, timeoutSeconds, tickRate }) {
    this.strategies = strategies;
    this.timeout = timeoutSeconds;
    this.dt = 1 / tickRate;
    const K = strategies.length;
    this.betrayer = strategies.map(([, b]) => b.kill !== "never"); // strategies that may eat a partner (one that gives nothing is never in a partnership)
    const zeros = () => new Array(K).fill(0);
    this.s = {
      count: zeros(),
      deaths: zeros(),
      kills: zeros(),
      betrayals: zeros(), // kills of an active partner
      giftsGiven: zeros(), // pellets that reached another player
      giftsRepaid: zeros(), // of those, ones the receiver answered with a gift of its own within the timeout
      ejects: zeros(),
      foodIncome: zeros(), // mass absorbed from ordinary food
      giftIncome: zeros(), // mass absorbed from other players' pellets
      killIncome: zeros(), // mass received for eating
    };
    this.separations = 0;
    this.partnerships = new Map(); // `${reason}:${betrayer}` -> aggregate
    this.onEvent = (ev) => this._event(ev);
  }

  start(world, { order, labels, players }) {
    this.world = world;
    this.players = players;
    this.labelOf = new Map(players.map((p, slot) => [p.id, labels[order[slot]]]));
    for (const label of this.labelOf.values()) this.s.count[label]++;
    this.pending = new Map(); // dirKey(giver, receiver) -> when, for gifts that no gift of the other has matched
    this.last = new Map(); // dirKey(giver, receiver) -> { t, repaid }
    this.active = new Map(); // pairKey -> partnership
    this.ended = false;
  }

  _time(ev) {
    return ev.tick * this.dt;
  }

  _event(ev) {
    switch (ev.type) {
      case "eject":
        this.s.ejects[this.labelOf.get(ev.owner)]++;
        break;
      case "absorbed":
        this._gift(ev);
        break;
      case "eaten":
        this._eaten(ev);
        break;
      case "separated":
        this._separated(ev);
        break;
      default:
    }
  }

  _gift(ev) {
    const t = this._time(ev);
    const giver = ev.owner;
    const taker = ev.by;
    const s = this.s;
    s.giftsGiven[this.labelOf.get(giver)]++;
    s.giftIncome[this.labelOf.get(taker)] += ev.mass;

    const answered = this.last.get(dirKey(taker, giver));
    if (answered && !answered.repaid && t - answered.t <= this.timeout) {
      answered.repaid = true;
      s.giftsRepaid[this.labelOf.get(taker)]++;
    }
    this.last.set(dirKey(giver, taker), { t, repaid: false });

    const back = dirKey(taker, giver);
    const earlier = this.pending.get(back);
    if (earlier !== undefined && t - earlier <= this.timeout) {
      this.pending.delete(back);
      this._exchange(giver, taker, t);
    } else {
      this.pending.set(dirKey(giver, taker), t);
    }
  }

  _exchange(a, b, t) {
    const key = pairKey(a, b);
    let p = this.active.get(key);
    if (p && t - p.last > this.timeout) {
      this._end(p, "inactivity", p.last + this.timeout);
      p = undefined;
    }
    if (!p) {
      p = {
        key,
        a,
        b,
        start: t,
        last: t,
        exchanges: 0,
        massSum: 0,
        betrayer: this.betrayer[this.labelOf.get(a)] || this.betrayer[this.labelOf.get(b)],
      };
      this.active.set(key, p);
    }
    p.last = t;
    p.exchanges++;
    // The mass at stake in this exchange: what each partner would win by eating the other.
    p.massSum += (this._mass(a) + this._mass(b)) / 2;
  }

  _mass(id) {
    return this.world.players.get(id)?.lastMass ?? 0;
  }

  _eaten(ev) {
    const killer = ev.by;
    const victim = ev.owner;
    const s = this.s;
    s.killIncome[this.labelOf.get(killer)] += ev.gain;
    if (!ev.kill) return;
    const t = this._time(ev);
    s.deaths[this.labelOf.get(victim)]++;
    s.kills[this.labelOf.get(killer)]++;
    const betrayal = this.active.has(pairKey(killer, victim));
    if (betrayal) s.betrayals[this.labelOf.get(killer)]++;
    for (const p of [...this.active.values()]) {
      if (p.a !== victim && p.b !== victim) continue;
      this._end(p, p.a === killer || p.b === killer ? "betrayal" : "killed", t);
    }
    this._forget(victim);
  }

  _separated(ev) {
    this.separations++;
    const t = this._time(ev);
    for (const p of [...this.active.values()]) {
      if (p.a === ev.owner || p.b === ev.owner) this._end(p, "separation", t);
    }
    this._forget(ev.owner);
  }

  // Gifts to or from a player that has died or been renamed can no longer be answered by it.
  _forget(id) {
    for (const map of [this.pending, this.last]) {
      for (const k of [...map.keys()]) {
        if (Math.floor(k / 65536) === id || k % 65536 === id) map.delete(k);
      }
    }
  }

  _end(p, reason, t) {
    this.active.delete(p.key);
    const key = `${reason}:${p.betrayer ? 1 : 0}`;
    let agg = this.partnerships.get(key);
    if (!agg) {
      agg = { reason, betrayer: p.betrayer ? 1 : 0, n: 0, durSum: 0, exchSum: 0, massSum: 0, massN: 0 };
      this.partnerships.set(key, agg);
    }
    agg.n++;
    agg.durSum += Math.max(0, t - p.start);
    agg.exchSum += p.exchanges;
    agg.massSum += p.massSum;
    agg.massN += p.exchanges;
  }

  afterStep(world, tick) {
    if (this.active.size === 0) return;
    const now = (tick + 1) * this.dt;
    for (const p of [...this.active.values()]) {
      if (now - p.last > this.timeout) this._end(p, "inactivity", p.last + this.timeout);
    }
  }

  finish(world) {
    const end = world.tick * this.dt;
    for (const p of [...this.active.values()]) this._end(p, "generation_end", end);
    for (const p of this.players) this.s.foodIncome[this.labelOf.get(p.id)] += p.foodMass;
    this.ended = true;
  }

  /** Plain numbers, one entry per strategy and one per kind of partnership ending. */
  result() {
    return {
      strategies: this.strategies.map(([name], k) => ({
        name,
        count: this.s.count[k],
        deaths: this.s.deaths[k],
        kills: this.s.kills[k],
        betrayals: this.s.betrayals[k],
        giftsGiven: this.s.giftsGiven[k],
        giftsRepaid: this.s.giftsRepaid[k],
        ejects: this.s.ejects[k],
        foodIncome: this.s.foodIncome[k],
        giftIncome: this.s.giftIncome[k],
        killIncome: this.s.killIncome[k],
      })),
      partnerships: [...this.partnerships.values()],
      separations: this.separations,
    };
  }
}
