import { aim, deriveRules, flee, forage, gapTo, intercept } from "./behaviour.js";

/**
 * The four strategies. They forage, move and flee with the same code (behaviour.js) and keep the same
 * books; what separates them is two questions:
 *
 *   give:   whom do I throw a gift at?   "no one" | "everyone" | "reciprocal"
 *   betray: do I eat a trading partner I can eat?
 *
 *   ALLC      gives to everyone it meets, whatever they did, and never eats anyone.
 *   ALLD      never gives and never eats anyone.
 *   TFT       opens with a gift to a stranger, then gives one gift for every gift it is given. Never eats anyone.
 *   BETRAYER  plays TFT, and eats a trading partner as soon as it is heavy enough to.
 *
 * Nobody eats anybody by accident: every player but a betrayer's victim is named in `spare`, which is how
 * the engine is told not to eat what one touches. Everybody flees from a cell that could eat them, except from
 * a partner in good standing (one it has traded with, and that has not let a gift go unanswered), which is
 * the trust that a betrayer takes advantage of.
 */
export const POLICIES = Object.freeze({
  ALLC: Object.freeze({ give: "everyone", betray: false }),
  ALLD: Object.freeze({ give: "no one", betray: false }),
  TFT: Object.freeze({ give: "reciprocal", betray: false }),
  BETRAYER: Object.freeze({ give: "reciprocal", betray: true }),
});

/** One player's mind for one generation: it starts empty and is thrown away with the player. */
export class Brain {
  constructor(policy, rules) {
    this.policy = policy;
    this.rules = rules;
    this.book = new Map(); // owner id -> what has passed between us: {gave, got, owed, since, shots, waitingSince}
    this.sulk = new Map(); // owner id -> until when we leave it alone
    this.chase = null; // {owner, since, closest}: the victim, and when we last got closer to it
    this.lastShot = -Infinity; // when we last threw a pellet
    this.lastOpen = -Infinity; // and when we last opened with a gift to a stranger
  }

  /** The action for this view: where to go, whether to throw a gift, and whom not to eat. */
  decide(view) {
    const r = this.rules;
    const me = view.me;
    const now = view.t;
    this._learn(view, now);

    const owners = view.blobs.map((b) => b.owner);
    const threats = view.blobs.filter((b) => b.mass >= r.eat * me.mass && !this._trusts(b.owner, now));
    const close = threats.filter((b) => gapTo(me, b, r) < r.dangerDistance);
    if (close.length > 0) return { move: flee(me, close, r), spare: owners };

    const victim = this.policy.betray ? this._pickVictim(view, now) : null;
    const spare = victim ? owners.filter((o) => o !== victim.owner) : owners;

    if (this.policy.give !== "no one" && me.mass >= r.minGiveMass && now - this.lastShot >= r.giftCooldown) {
      const target = this._whomToFeed(view, now, victim);
      if (target) {
        const { angle, edge } = aim(me, target, r);
        if (edge > r.reach) return { move: angle, spare }; // first get close enough for the pellet to land
        this._threw(target.owner, now);
        return { move: angle, eject: angle, spare };
      }
    }

    if (victim) return { move: intercept(me, victim, r), spare };
    return { move: forage(me, view.food, threats, r), spare };
  }

  // ---- the books -----------------------------------------------------------------------------------

  _record(owner) {
    let rec = this.book.get(owner);
    if (!rec) {
      rec = { gave: 0, got: 0, owed: 0, since: 0, shots: 0, waitingSince: null };
      this.book.set(owner, rec);
    }
    return rec;
  }

  /** Record who gave to us and whom we gave to, from the pellets that were absorbed. */
  _learn(view, now) {
    const r = this.rules;
    const id = view.me.id;
    for (const e of view.events) {
      if (e.type !== "absorbed") continue;
      if (e.by === id && e.owner !== id) {
        // we took a pellet that somebody ejected: a gift
        const rec = this._record(e.owner);
        rec.got++;
        rec.owed = Math.min(rec.owed + 1, r.maxOwed);
        rec.since = now;
        rec.shots = 0;
        rec.waitingSince = null; // it has answered, if we were waiting for it
      } else if (e.owner === id && e.by !== id) {
        // our pellet reached somebody, who may not be the one we aimed at
        const rec = this._record(e.by);
        rec.gave++;
        rec.owed = Math.max(rec.owed - 1, 0);
        rec.shots = 0;
        rec.waitingSince = now;
      }
    }
    for (const rec of this.book.values()) {
      if (rec.owed > 0 && now - rec.since > r.patienceSeconds) rec.owed = 0; // a debt we could not deliver: let it go
    }
  }

  /** A partner is a player that we have each given a gift to. */
  _isPartner(owner) {
    const rec = this.book.get(owner);
    return rec !== undefined && rec.gave > 0 && rec.got > 0;
  }

  /** In good standing: a partner that has not left a gift of ours unanswered for longer than we are patient. */
  _trusts(owner, now) {
    const rec = this.book.get(owner);
    if (rec === undefined || rec.gave === 0 || rec.got === 0) return false;
    return rec.waitingSince === null || now - rec.waitingSince <= this.rules.patienceSeconds;
  }

  // ---- giving --------------------------------------------------------------------------------------

  _whomToFeed(view, now, victim) {
    const r = this.rules;
    const me = view.me;
    if (this.policy.give === "everyone") {
      return view.blobs.find((b) => gapTo(me, b, r) < r.giftRange) ?? null;
    }
    // reciprocal: a gift we owe comes first, then an opening gift to a stranger
    let owing = null;
    let stranger = null;
    const seen = new Set();
    for (const b of view.blobs) {
      if (seen.has(b.owner)) continue; // the first cell of a player is its nearest
      seen.add(b.owner);
      if (victim && b.owner === victim.owner) continue; // a victim gets nothing, however kind it has been
      const rec = this.book.get(b.owner);
      if (rec && rec.owed > 0) {
        if (rec.shots < r.maxShots) {
          owing = b;
          break;
        }
      } else if (stranger === null && (!rec || (rec.gave === 0 && rec.got === 0 && rec.shots < r.maxShots)) && gapTo(me, b, r) < r.giftRange) {
        stranger = b;
      }
    }
    if (owing) return owing;
    if (stranger && now - this.lastOpen >= r.openEverySeconds) return stranger;
    return null;
  }

  _threw(owner, now) {
    const rec = this._record(owner);
    if (rec.owed === 0) this.lastOpen = now;
    rec.shots++;
    this.lastShot = now;
  }

  // ---- killing -------------------------------------------------------------------------------------

  /** The trading partner to eat: one that is light enough, that we have not given up on. */
  _pickVictim(view, now) {
    const r = this.rules;
    const me = view.me;
    for (const [owner, until] of this.sulk) if (until <= now) this.sulk.delete(owner);
    let victim = null;
    for (const b of view.blobs) {
      if (r.eat * b.mass > me.mass || this.sulk.has(b.owner) || !this._isPartner(b.owner)) continue;
      victim = b;
      break;
    }
    if (victim) {
      const d = Math.hypot(victim.x - me.x, victim.y - me.y);
      const chase = this.chase;
      if (!chase || chase.owner !== victim.owner) this.chase = { owner: victim.owner, since: now, closest: d };
      else if (d < chase.closest - r.chaseProgress) {
        chase.since = now;
        chase.closest = d;
      } else if (now - chase.since > r.chaseSeconds) {
        this.sulk.set(victim.owner, now + r.sulkSeconds); // a runner we cannot catch: stop wasting time
        victim = null;
      }
    }
    if (!victim) this.chase = null; // a chase given up or lost sight of must not count against the next one
    return victim;
  }
}

/** A brain for each strategy name, in the config's order. `policies` maps a name to what it does. */
export function makeBrains(config, policies = POLICIES) {
  const rules = deriveRules(config);
  return (name) => {
    const policy = policies[name];
    if (!policy) throw new RangeError(`no policy for the strategy ${name}`);
    return new Brain(policy, rules);
  };
}
