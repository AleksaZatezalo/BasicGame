// The part of every strategy that is the same: where to look for food, how to run away, how to aim a
// pellet. It is ported from the example strategies (forager, hunting_friendly_tit_for_tat), reading
// every number from the config, so that the four strategies differ in giving and killing and in nothing else.

/** Everything the behaviour needs, read once from the config: its own numbers and the rules' numbers. */
export function deriveRules(config) {
  const { lab, eat, cell, eject, world } = config;
  return {
    ...lab.behaviour,
    eat: eat.massRatio, // a cell eats cells that are at least this much lighter
    speedFactor: cell.speedFactor, // speed = speedFactor / sqrt(mass)
    radiusFactor: cell.radiusFactor, // radius = radiusFactor * sqrt(mass)
    giftCost: config.giftCost,
    giftCooldown: config.giftCooldown,
    ejectRange: (eject.speed * eject.travelSeconds) / 2, // how far a pellet flies in all
    travelSeconds: eject.travelSeconds,
    width: world.width,
    height: world.height,
  };
}

/** The distance from the point `a` to the edge of the cell `b`. */
export const gapTo = (a, b, rules) => Math.hypot(a.x - b.x, a.y - b.y) - rules.radiusFactor * Math.sqrt(b.mass);

/**
 * A heading away from the `threats`: pushed by each of them, harder the closer it is, and turned
 * until the blob can run for a while without meeting a wall.
 */
export function flee(me, threats, rules) {
  let fx = 0;
  let fy = 0;
  for (const t of threats) {
    const d = Math.hypot(me.x - t.x, me.y - t.y) || 1;
    const push = 1 / (Math.max(gapTo(me, t, rules), 0) + rules.fleeSoftening);
    fx += ((me.x - t.x) / d) * push;
    fy += ((me.y - t.y) / d) * push;
  }
  const away = Math.atan2(fy, fx);
  const reach = rules.fleeLookaheadSeconds * (rules.speedFactor / Math.sqrt(me.mass));
  const margin = rules.radiusFactor * Math.sqrt(me.mass) + rules.fleeWallMargin;
  for (let i = 0; i < rules.fleeDirections; i++) {
    const k = i === 0 ? 0 : i % 2 === 1 ? (i + 1) / 2 : -i / 2; // 0, 1, -1, 2, -2, ...
    const angle = away + rules.fleeTurnRadians * k;
    const x = me.x + reach * Math.cos(angle);
    const y = me.y + reach * Math.sin(angle);
    if (x > margin && x < rules.width - margin && y > margin && y < rules.height - margin) return angle;
  }
  return away;
}

/**
 * The heading to throw a pellet at `target`, or to run at it, aimed where it will be when the pellet
 * (or the blob) gets there. Also how far apart the two edges are, which says whether to throw yet.
 */
export function aim(me, target, rules) {
  const edge = gapTo(me, target, rules) - rules.radiusFactor * Math.sqrt(me.mass); // between the two edges
  const flight = rules.travelSeconds * (1 - Math.sqrt(Math.max(0, 1 - edge / rules.ejectRange))); // a pellet slows as it goes
  const angle = Math.atan2(target.y + target.vy * flight - me.y, target.x + target.vx * flight - me.x);
  return { angle, edge };
}

/** The heading to run at `target`: where it will be by the time we are there. */
export function intercept(me, target, rules) {
  const d = Math.hypot(target.x - me.x, target.y - me.y);
  const speed = rules.speedFactor / Math.sqrt(me.mass);
  const lead = Math.min(d / speed, rules.maxLeadSeconds);
  return Math.atan2(target.y + target.vy * lead - me.y, target.x + target.vx * lead - me.x);
}

/**
 * The heading to the best pellet in sight: the most mass per unit of travel, never one inside a danger
 * zone (`threats` are the cells to keep away from). With nothing worth going for it heads for the middle.
 */
export function forage(me, food, threats, rules) {
  let best = null;
  let bestScore = -Infinity;
  for (const f of food) {
    const score = f.mass / (Math.hypot(f.x - me.x, f.y - me.y) + rules.foodDetour);
    if (score <= bestScore) continue;
    let safe = true;
    for (const t of threats) {
      if (gapTo(f, t, rules) <= rules.dangerDistance) {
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
  return Math.atan2(rules.height / 2 - me.y, rules.width / 2 - me.x);
}
