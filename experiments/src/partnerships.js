// Partnerships, as the experiment defines them. This file is only bookkeeping about who gave whom a gift and
// what became of the pair; it does not look at the game and has no numbers of its own.
//
//   A partnership starts when both of two players have given the other a gift. It lasts until
//     separation       one of the two moved to a new place and a new id (the other now sees a stranger),
//     betrayal         one of the two ate the other,
//     third_party      somebody else ate one of the two,
//     inactivity       no gift passed between them for the inactivity window, or
//     generation_end   the generation was over (the partnership was still going: its end is not observed).
//   After it ends the pair starts again from nothing: it takes another gift each way to be partners again.
//
// Players are named by slot, a number that is fixed for the whole generation. Time is in ticks.

export const CAUSES = Object.freeze(["separation", "betrayal", "third_party", "inactivity", "generation_end"]);
export const CAUSE = Object.freeze(Object.fromEntries(CAUSES.map((name, i) => [name, i])));

export class Tracker {
  /**
   * @param {number} slots how many players there are
   * @param {number} inactivityTicks a pair that has not exchanged a gift for longer than this is no longer partners
   * @param {(p: {a: number, b: number, exchanges: number}) => void} [onExchange] called when a gift completes an exchange
   */
  constructor({ slots, inactivityTicks, onExchange = null }) {
    this.slots = slots;
    this.inactivityTicks = inactivityTicks;
    this.onExchange = onExchange;
    this.pairs = new Map(); // key -> {lo, hi, given: [gifts lo gave hi, gifts hi gave lo], exchanges, started, last}
    this.of = Array.from({ length: slots }, () => new Set()); // slot -> the pairs it is in
    this.ended = []; // finished partnerships: {a, b, started, ended, exchanges, cause}
  }

  /** How many partnerships are going on now. */
  get active() {
    let n = 0;
    for (const s of this.pairs.values()) if (s.exchanges > 0) n++;
    return n;
  }

  _pair(a, b) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * this.slots + hi;
    let pair = this.pairs.get(key);
    if (!pair) {
      pair = { key, lo, hi, given: [0, 0], exchanges: 0, started: -1, last: -1 };
      this.pairs.set(key, pair);
      this.of[lo].add(pair);
      this.of[hi].add(pair);
    }
    return pair;
  }

  _drop(pair) {
    this.pairs.delete(pair.key);
    this.of[pair.lo].delete(pair);
    this.of[pair.hi].delete(pair);
  }

  _end(pair, cause, tick) {
    if (pair.exchanges > 0) {
      this.ended.push({ a: pair.lo, b: pair.hi, started: pair.started, ended: tick, exchanges: pair.exchanges, cause });
    }
    this._drop(pair);
  }

  /** Partnerships that have been silent for longer than the window are over, as of their last gift. */
  expire(tick) {
    for (const pair of [...this.pairs.values()]) {
      if (pair.exchanges > 0 && tick - pair.last > this.inactivityTicks) this._end(pair, "inactivity", pair.last);
    }
  }

  /**
   * A gift of `giver` reached `receiver`. Returns true if it repaid one: if the receiver had given the
   * giver more gifts than the giver had given it back. That is a completed exchange, and the first one of a
   * pair starts their partnership.
   */
  gift(giver, receiver, tick) {
    this.expire(tick);
    const pair = this._pair(giver, receiver);
    const d = giver === pair.lo ? 0 : 1;
    pair.given[d]++;
    pair.last = tick;
    const exchanges = Math.min(pair.given[0], pair.given[1]);
    if (exchanges === pair.exchanges) return false;
    pair.exchanges = exchanges;
    if (exchanges === 1) pair.started = tick;
    this.onExchange?.(pair);
    return true;
  }

  /** `slot` has a new id: everyone who knew it now sees a stranger. */
  separated(slot, tick) {
    this.expire(tick);
    for (const pair of [...this.of[slot]]) this._end(pair, "separation", tick);
  }

  /**
   * `slot` was eaten by `killer` (a slot, or null). Returns true if they were partners, which makes it a
   * betrayal; the partnerships with anybody else ended because a third party ate one of the two.
   */
  died(slot, killer, tick) {
    this.expire(tick);
    let betrayal = false;
    for (const pair of [...this.of[slot]]) {
      const other = pair.lo === slot ? pair.hi : pair.lo;
      const betrayed = killer !== null && other === killer;
      if (betrayed && pair.exchanges > 0) betrayal = true;
      this._end(pair, betrayed ? "betrayal" : "third_party", tick);
    }
    return betrayal;
  }

  /** The generation is over: every partnership still going is cut short. */
  finish(tick) {
    this.expire(tick);
    for (const pair of [...this.pairs.values()]) this._end(pair, "generation_end", tick);
  }
}
