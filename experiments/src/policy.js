// What all the strategies of the experiment have in common, and the two places where they differ.
//
// A strategy here is a function of a view, exactly as in the game: it sees only what the engine's
// buildView() shows it and keeps its own memory. Foraging, movement and fleeing are one routine for
// everyone. The behaviour table in EXPERIMENT.strategies changes only
//   give: whom it throws gifts to (always / never / reciprocate), and
//   kill: whom it will eat (never / its partners / anyone).
// Every number comes from the two configs, none is written here.
//
// The priorities are: flee, then eat (kill: "partners" or "anyone" only), then give, then forage.

const GIVE = new Set(["always", "never", "reciprocate"]);
const KILL = new Set(["never", "partners", "anyone"]);

/** Distance from a point to the edge of cell `b`. */
function gapTo(a, b, radiusFactor) {
  return Math.hypot(a.x - b.x, a.y - b.y) - radiusFactor * Math.sqrt(b.mass);
}

/** The constants the routine uses: rules from the engine config, the rest from EXPERIMENT. */
export function policyConstants(config, experiment) {
  const { eject, eat, cell } = config;
  return {
    eat: eat.massRatio,
    radiusFactor: cell.radiusFactor,
    speedFactor: cell.speedFactor,
    cost: eject.giftCost,
    gift: eject.giftBenefit,
    cooldown: eject.giftCooldown,
    flight: (eject.speed * eject.travelSeconds) / 2, // how far a pellet flies before it rests
    timeout: experiment.timeoutSeconds,
    ...experiment.policy,
  };
}

/**
 * One player's mind. `decide(view)` returns the action for this call and keeps what it learns in
 * `mem`. It uses no randomness and no clock, so a run is a function of the world alone.
 */
export function createAgent(behaviour, K) {
  if (!GIVE.has(behaviour.give)) throw new RangeError(`give must be one of ${[...GIVE].join(", ")}, not ${behaviour.give}`);
  if (!KILL.has(behaviour.kill)) throw new RangeError(`kill must be one of ${[...KILL].join(", ")}, not ${behaviour.kill}`);
  const mem = {
    id: null, // who we are now: it changes when we are separated
    book: new Map(), // owner id -> what we know about that player, oldest first
    shot: -Infinity, // when we last asked for an eject
    opened: -Infinity, // when we last opened with a gift
  };
  return { mem, decide: (view) => decide(view, mem, behaviour, K) };
}

function decide(view, mem, behaviour, K) {
  const me = view.me;
  const t = view.t;

  // A new id means we were separated. Whoever we were trading with has lost us, so the book is
  // closed, and the events that arrived with this call belong to the life before.
  if (mem.id !== me.id) {
    mem.id = me.id;
    mem.book.clear();
  } else {
    keepBooks(view, mem, K);
  }

  let strongest = 0;
  let weakest = Infinity;
  for (const c of me.cells) {
    if (c.mass > strongest) strongest = c.mass;
    if (c.mass < weakest) weakest = c.mass;
  }
  const standing = (owner) => isPartner(mem.book.get(owner), t, K);

  // The shared survival rule: a cell that can eat us is a threat, unless it is a partner in good standing.
  const threats = [];
  for (const b of view.blobs) if (b.mass >= K.eat * weakest && !standing(b.owner)) threats.push(b);

  // Whom we may eat, only when heavy enough: a partner in good standing for "partners", whoever it is for "anyone", and no one for
  // "never". The view lists the nearest first, so the first prey is the nearest.
  const prey = [];
  if (behaviour.kill !== "never") {
    for (const b of view.blobs) if (strongest >= K.eat * b.mass && (behaviour.kill === "anyone" || standing(b.owner))) prey.push(b);
  }
  // Everyone we can see is promised not to be eaten, except the prey.
  const spare = [];
  const promised = new Set();
  for (const b of view.blobs) {
    if (promised.has(b.owner)) continue;
    promised.add(b.owner);
    if (!prey.some((p) => p.owner === b.owner)) spare.push(b.owner);
  }

  const close = threats.filter((b) => gapTo(me, b, K.radiusFactor) < K.dangerDistance);
  if (close.length > 0) return { move: flee(me, close, view.world, K), spare };

  if (prey.length > 0) {
    const speed = K.speedFactor / Math.sqrt(strongest);
    return { move: lead(me, prey[0], speed, K), spare };
  }

  if (behaviour.give !== "never" && me.mass >= K.minGiveMass) {
    const target = behaviour.give === "always" ? anyone(view, me, standing, K) : reciprocate(view, mem, me, standing, K);
    const delivery = target ? feed(view, mem, me, target, K) : null;
    if (delivery) return { ...delivery, spare };
  }

  return { move: forage(view, me, threats, K), spare };
}

// ---- what we know about each player ------------------------------------------------------------

function record(book, owner, K) {
  let r = book.get(owner);
  if (r === undefined) {
    r = {
      gaveN: 0, // gifts of ours that reached them
      gotN: 0, // gifts of theirs that reached us
      owed: 0, // gifts of theirs we have not repaid
      since: 0, // when the last one arrived
      shots: 0, // pellets thrown at them since the last gift either way
      gave: null, // our latest gift to them that no gift of theirs has matched yet
      got: null, // their latest gift to us that no gift of ours has matched yet
      exch: null, // when a gift in each direction last completed an exchange
    };
  } else {
    book.delete(owner); // so that insertion order is recency order
  }
  book.set(owner, r);
  while (book.size > K.bookSize) book.delete(book.keys().next().value);
  return r;
}

// The same rule as the partnership tracker's: an exchange completes when a gift in each direction
// has arrived, neither older than the timeout. Pending gifts that old are forgotten.
function pend(r, which, t, K) {
  if (r.gave !== null && t - r.gave > K.timeout) r.gave = null;
  if (r.got !== null && t - r.got > K.timeout) r.got = null;
  r[which] = t;
  if (r.gave !== null && r.got !== null) {
    r.exch = t;
    r.gave = null;
    r.got = null;
  }
}

function isPartner(r, t, K) {
  return r !== undefined && r.exch !== null && t - r.exch <= K.timeout;
}

function keepBooks(view, mem, K) {
  const me = view.me;
  const t = view.t;
  for (const e of view.events) {
    if (e.type !== "absorbed") continue;
    if (e.by === me.id && e.owner !== me.id) {
      // We took a pellet someone ejected: a gift, and a debt.
      const r = record(mem.book, e.owner, K);
      r.gotN++;
      r.owed = Math.min(r.owed + 1, K.maxOwed);
      r.since = t;
      r.shots = 0;
      pend(r, "got", t, K);
    } else if (e.owner === me.id && e.by !== me.id) {
      // Our pellet reached someone, who may not be who we aimed at.
      const r = record(mem.book, e.by, K);
      r.gaveN++;
      r.owed = Math.max(r.owed - 1, 0);
      r.shots = 0;
      pend(r, "gave", t, K);
    }
  }
  for (const r of mem.book.values()) if (r.owed > 0 && t - r.since > K.patienceSeconds) r.owed = 0; // a debt we could not deliver
}

// ---- giving ----------------------------------------------------------------------------------

// A gift that would lift the receiver to where it can eat us is only given to a partner.
function unsafe(b, me, standing, K) {
  return K.massSafety && !standing(b.owner) && b.mass + K.gift >= K.eat * (me.mass - K.cost);
}

// "always": the nearest player in reach, whatever it has done.
function anyone(view, me, standing, K) {
  for (const b of view.blobs) {
    if (gapTo(me, b, K.radiusFactor) < K.near && !unsafe(b, me, standing, K)) return b;
  }
  return null;
}

// "reciprocate": a gift we owe comes first, then an opening gift to a stranger, never more often than
// every openEverySeconds. A player that took an opening gift and gave nothing is not fed again.
function reciprocate(view, mem, me, standing, K) {
  let stranger = null;
  const seen = new Set();
  for (const b of view.blobs) {
    if (seen.has(b.owner)) continue;
    seen.add(b.owner);
    if (unsafe(b, me, standing, K)) continue;
    const r = mem.book.get(b.owner);
    if (r !== undefined && r.owed > 0) {
      if (r.shots < K.maxShots) return b;
    } else if (
      stranger === null &&
      (r === undefined || (r.gaveN === 0 && r.gotN === 0 && r.shots < K.maxShots)) &&
      gapTo(me, b, K.radiusFactor) < K.near
    ) {
      stranger = b;
    }
  }
  return view.t - mem.opened >= K.openEverySeconds ? stranger : null;
}

// Deliver a gift. While the cooldown runs there is nothing to deliver, so the giver forages (null: the caller
// carries on); it heads for its target when the time left is about what the walk takes. Then it closes in
// until the pellet can reach, holds a stand-off distance and throws. The stand-off matters: a pellet starts
// just beyond the thrower's edge and moves 15 units in its first tick, so one thrown at a cell that
// overlaps the thrower flies past it.
function feed(view, mem, me, target, K) {
  const edge = gapTo(me, target, K.radiusFactor) - K.radiusFactor * Math.sqrt(me.mass); // between the two edges
  const ready = view.t - mem.shot > K.cooldown;
  if (!ready) {
    const walk = Math.max(0, edge - K.standoff) / (K.speedFactor / Math.sqrt(me.mass));
    if (K.cooldown - (view.t - mem.shot) > walk + K.prepareSeconds) return null;
  }

  const flight = 1 - Math.sqrt(Math.max(0, 1 - Math.max(0, edge) / K.flight)); // seconds the pellet takes to get there
  const toward = Math.atan2(target.y + target.vy * flight - me.y, target.x + target.vx * flight - me.x);

  const action = {};
  if (edge > K.standoff + K.standoffSlack) action.move = toward;
  else if (edge < K.standoff - K.standoffSlack) action.move = toward + Math.PI; // too close: back off
  // else hold still: a cell that doesn't move is easy to hit

  if (ready && edge >= 0 && edge <= K.reach) {
    const r = record(mem.book, target.owner, K);
    r.shots++;
    mem.shot = view.t;
    if (r.owed === 0) mem.opened = view.t;
    action.eject = toward;
  }
  return action;
}

// ---- movement --------------------------------------------------------------------------------

/** Aim where a moving cell will be, not where it is. */
function lead(me, b, speed, K) {
  const d = Math.hypot(b.x - me.x, b.y - me.y);
  const ahead = Math.min(d / speed, K.leadSeconds);
  return Math.atan2(b.y + b.vy * ahead - me.y, b.x + b.vx * ahead - me.x);
}

function forage(view, me, threats, K) {
  let best = null;
  let bestScore = -Infinity;
  for (const f of view.food) {
    const score = f.mass / (Math.hypot(f.x - me.x, f.y - me.y) + K.foodDistanceOffset);
    if (score <= bestScore) continue;
    let safe = true;
    for (const th of threats) {
      if (gapTo(f, th, K.radiusFactor) <= K.dangerDistance) {
        safe = false;
        break;
      }
    }
    if (safe) {
      best = f;
      bestScore = score;
    }
  }
  if (best) return Math.atan2(best.y - me.y, best.x - me.x);
  return Math.atan2(view.world.height / 2 - me.y, view.world.width / 2 - me.x); // nothing safe in sight: the middle
}

function flee(me, threats, world, K) {
  let fx = 0;
  let fy = 0;
  for (const th of threats) {
    const d = Math.hypot(me.x - th.x, me.y - th.y) || 1;
    const push = 1 / (Math.max(gapTo(me, th, K.radiusFactor), 0) + K.fleeSoftening);
    fx += ((me.x - th.x) / d) * push;
    fy += ((me.y - th.y) / d) * push;
  }
  const away = Math.atan2(fy, fx);

  // The best heading is straight away, but not into a wall: try headings fanning out on both sides.
  const reach = (K.fleeLookaheadSeconds * K.speedFactor) / Math.sqrt(me.mass);
  const margin = K.radiusFactor * Math.sqrt(me.mass) + K.fleeWallPad;
  for (let i = 0; i < K.fleeTries; i++) {
    const k = i % 2 === 1 ? (i + 1) / 2 : -i / 2;
    const angle = away + K.fleeStep * k;
    const x = me.x + reach * Math.cos(angle);
    const y = me.y + reach * Math.sin(angle);
    if (x > margin && x < world.width - margin && y > margin && y < world.height - margin) return angle;
  }
  return away;
}
