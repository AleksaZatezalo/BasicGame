// The prediction the experiment is checked against.
//
// Two partners trade gifts, each worth `b` to the one who gets it and costing the giver `c`. A partner could
// instead eat the other: it takes `g` of the other's mass M, plus the gift it just received. If after each
// exchange another follows with probability w, cooperating is worth (b - c) / (1 - w) and betraying b + g M, so
// cooperation is the better course when
//
//     w >= 1 - (b - c) / (b + g M)
//
// This module computes the right-hand side and estimates w and M from what a sweep recorded.

/** The least continuation probability at which cooperating beats betraying. */
export function threshold({ benefit, cost, killerGain, partnerMass }) {
  if (killerGain > 0 && !Number.isFinite(partnerMass)) return null; // the temptation can't be priced without a mass
  return 1 - (benefit - cost) / (benefit + (killerGain > 0 ? killerGain * partnerMass : 0));
}

/**
 * What w and M depend on, added up over some partnership rows (rows of { reason, betrayer, n, exchSum, massSum, massN }).
 * Only partnerships that no BETRAYER took part in count, since w is the chance that trading goes on when no one is going
 * to eat the other. A bootstrap adds up the sums of whole seeds, so it never has to read the rows again.
 */
export function sumRows(rows) {
  const sums = { partnerships: 0, exchanges: 0, endings: 0, mass: 0, massN: 0 };
  for (const row of rows) {
    if (row.betrayer) continue;
    sums.partnerships += row.n;
    sums.exchanges += row.exchSum;
    if (row.reason !== "generation_end") sums.endings += row.n;
    sums.mass += row.massSum;
    sums.massN += row.massN;
  }
  return sums;
}

export function addSums(list) {
  const total = { partnerships: 0, exchanges: 0, endings: 0, mass: 0, massN: 0 };
  for (const s of list) {
    total.partnerships += s.partnerships;
    total.exchanges += s.exchanges;
    total.endings += s.endings;
    total.mass += s.mass;
    total.massN += s.massN;
  }
  return total;
}

/**
 * Every partnership of n exchanges was followed by another exchange n - 1 times. If it ended it also failed to be
 * followed once more; if it was cut off by the end of the generation the n-th exchange's outcome is unknown, so it
 * contributes no ending. That is the maximum-likelihood estimate of a continuation probability under right censoring:
 *   w = continuations / (continuations + endings)
 * and M is the mean mass of the two partners at each exchange.
 */
export function continuationFrom(sums) {
  const continuations = sums.exchanges - sums.partnerships;
  const trials = continuations + sums.endings;
  return {
    w: trials > 0 ? continuations / trials : null,
    partnerMass: sums.massN > 0 ? sums.mass / sums.massN : null,
    partnerships: sums.partnerships,
    continuations,
    endings: sums.endings,
  };
}

/** Estimate w and M from partnership rows. */
export const estimateContinuation = (rows) => continuationFrom(sumRows(rows));

/** w minus its threshold: positive where the theory says cooperation should survive, zero on the boundary. */
export function margin({ w, partnerMass }, { benefit, cost, killerGain }) {
  if (w === null) return null;
  const needed = threshold({ benefit, cost, killerGain, partnerMass });
  return needed === null ? null : w - needed;
}
