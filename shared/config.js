// Every number in the rules lives here. The server hashes this object and records the
// resulting config version on each life, so changing a value starts a new version.

function deepFreeze(obj) {
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object") deepFreeze(value);
  }
  return Object.freeze(obj);
}

export const CONFIG = deepFreeze({
  tickRate: 20, // simulation ticks per second
  decisionEvery: 4, // strategies run every 4th tick (5 calls per second)
  snapshotHz: 10, // live-field snapshots sent to watchers
  capacity: 200, // live blobs, house bots included; extra players queue

  // Two controls for experiments. The defaults are the plain game, which they leave bit-for-bit as it was.
  killerGain: 1, // 0 to 1: the share of a victim's mass that its killer receives. The prey is always removed and the rest disappears. Merging your own cells is not eating and is unaffected.
  meanPartnershipSeconds: Infinity, // mean of the exponential wait before a player is separated: moved to a free random place under a new public id, mass kept. Infinity = never

  world: { width: 3000, height: 3000, patches: 10 }, // patches x patches grid of food patches

  cell: {
    radiusFactor: 2, // radius = radiusFactor * sqrt(mass)
    speedFactor: 1200, // speed = speedFactor / sqrt(mass), units per second
    minMass: 20, // upkeep never shrinks a cell below this
    maxCells: 8,
  },

  vision: {
    base: 400, // per cell: base + perRadius * radius
    perRadius: 5,
    maxBlobs: 100, // nearest blobs reported to a strategy
    maxFood: 60, // nearest pellets reported to a strategy
  },

  eat: { massRatio: 1.2 },

  split: {
    minMass: 60,
    burstSpeedMultiplier: 4, // launch speed, decaying linearly to zero
    burstSeconds: 0.5,
    cooldownSeconds: 1,
    recombineSeconds: 20,
    mergeDrift: 0.5, // after the timer, cells drift together at this fraction of their speed
  },

  // An ejected pellet is a gift. Its giver pays giftCost. A DIFFERENT player who absorbs it gains
  // giftBenefit; the giver re-absorbing it gets back only pelletMass. With 24 / 12 / 0 / -12 for
  // temptation, reward, punishment and sucker, giving is a prisoner's dilemma: T > R > P > S and
  // 2R > T + S. Self-feeding always loses (pelletMass < giftCost), so a lone blob can't farm itself.
  eject: {
    minMass: 40,
    giftCost: 12, // c: mass the giver pays for each pellet it ejects
    pelletMass: 10, // what the pellet is worth to its own giver: absorbing it again returns only this
    giftBenefit: 24, // b: what a different player gains by absorbing the pellet
    giftCooldown: 5, // seconds between one player's ejects, so a pair can't mint mass without limit
    speed: 300,
    travelSeconds: 1,
    cooldownSeconds: 0.2, // the shortest wait between ejects, whatever giftCooldown says
  },

  food: {
    pelletMass: 1,
    patchCapacity: 30,
    regrowthRate: 0.25, // logistic growth per second
    seedRate: 0.1, // pellets per second per patch, so no patch dies for good
    initialFill: 0.5,
  },

  upkeep: { coefficient: 0.00005, exponent: 1.5 }, // mass lost per second = coefficient * M^exponent

  spawn: {
    mass: 100,
    protectionSeconds: 3,
    respawnSeconds: 5,
    margin: 150,
    candidates: 12, // random places tried for a spawn or a separation: the one farthest from every other cell wins
  },

  strategy: {
    maxCallMs: 10,
    maxMemBytes: 8192,
    maxSourceBytes: 20480,
    maxFaults: 20, // consecutive faults before the blob is removed
    maxPrintLines: 50, // kept per life
    maxPrintLinesPerCall: 10,
    maxPrintChars: 200,
    maxNameLength: 32,
  },

  record: {
    traceSeconds: 30,
    traceEverySeconds: 0.5,
    maxEvents: 200, // events buffered per player between strategy calls
  },
});

// The reciprocity experiment (see docs/experiment.md). Nothing here changes the rules of the game: the
// rules are CONFIG above, plus the two controls killerGain and meanPartnershipSeconds that a sweep varies.
// Every number the experiment's strategies, evolution loop, statistics and dashboard use is in this object.
export const EXPERIMENT = deepFreeze({
  // The strategies. They share ONE foraging, movement and fleeing routine and differ only in what
  // they give and whom they eat. give: "always" gives to anyone it can reach, "never" gives nothing,
  // "reciprocate" opens with a gift to a stranger and then repays each gift it receives.
  // kill: "never" eats no one, "partners" eats a partner in good standing as soon as it is heavy enough,
  // "anyone" eats anyone it is heavy enough to eat, partner or not.
  // The order is the order of the labels everywhere (shares, colours, tables).
  strategies: {
    ALLC: { give: "always", kill: "never" },
    ALLD: { give: "never", kill: "never" },
    TFT: { give: "reciprocate", kill: "never" },
    BETRAYER: { give: "reciprocate", kill: "partners" },
    PREDATOR: { give: "never", kill: "anyone" },
  },

  // The defaults of the settings that a sweep may change for all of its cells (experiments/src/settings.js). The third, giftBenefit,
  // is a rule of the game, and its default is CONFIG.eject.giftBenefit.
  settings: {
    killing: true, // false: every strategy's kill is "never", and nothing else changes
    startingShares: "equal", // every strategy above, in equal shares; a sweep may list some of them, with a share for each
  },

  population: 100, // players per generation
  generationSeconds: 300, // simulated seconds per generation, with no respawning
  mutationRate: 0.01, // chance that a child is born as a random OTHER strategy

  // A partner "in good standing" is one with whom a mutual exchange of gifts was completed within this
  // many seconds. The strategies use it to decide whom to trust, and the partnership tracker uses the
  // same number to decide that a partnership with no exchange for this long has ended.
  timeoutSeconds: 30,

  // Everything the strategies' routine needs beyond the rules in CONFIG.
  policy: {
    reach: 90, // throw a gift when the other cell's edge is this close (a pellet flies about 150 units)
    standoff: 45, // the edge-to-edge distance at which a giver holds still and throws
    standoffSlack: 15, // it closes in beyond standoff + this and backs off inside standoff - this
    prepareSeconds: 1, // a giver leaves its foraging for its target this long before the cooldown ends, plus the walk
    near: 250, // approach and feed a player only this close, unless a gift is owed
    openEverySeconds: 8, // least time between two opening gifts, so that a crowd of strangers can't drain a player
    patienceSeconds: 20, // how long a gift received stays owed
    maxOwed: 2, // gifts owed to one player at most
    maxShots: 2, // pellets thrown at one player for one gift before it is let go
    minGiveMass: 100, // never give while lighter than this
    massSafety: false, // when true, a non-partner is given nothing that would lift it to eat the giver
    dangerDistance: 130, // flee a cell that can eat us when its edge is this close to our centre
    fleeSoftening: 30, // flight is pushed away from each threat with weight 1 / (edge gap + this)
    fleeLookaheadSeconds: 1.5, // flight headings are checked for the wall this many seconds ahead
    fleeWallPad: 20, // and this far from the wall, beyond a radius
    fleeStep: 0.5, // radians between flight headings that are tried
    fleeTries: 12, // how many flight headings are tried: 0, +1, -1, +2, -2, ... times the step
    foodDistanceOffset: 20, // a pellet scores mass / (distance + this)
    leadSeconds: 1.5, // the most a throw or a chase leads a moving target
    bookSize: 40, // players remembered at once
  },

  stats: {
    tailFraction: 0.25, // reciprocity survival is the mean TFT share over this last fraction of generations
    bootstrapResamples: 2000, // resamples of the seeds for each confidence interval
    bandResamples: 500, // the same, for the many per-generation bands of the cell view
    confidence: 0.95,
    minBootstrapSeeds: 5, // with fewer seeds than this, the interval is the range of the seeds themselves (min-max), not a bootstrap
    // The predicted boundary is found on a fine grid: w and M are interpolated between the cells and the threshold is worked out from
    // them at every point. It is as fine as this along killerGain, and has this many steps from one partnership length to the next.
    boundaryGainStep: 0.005,
    boundaryRowSteps: 20,
  },

  // How the dashboard follows a sweep that is still running.
  live: {
    pollSeconds: 5, // how often the page asks how far a sweep has got while it is active
    detailRefreshSeconds: 30, // and the least time between two refreshes of the cells it is showing
    idlePollFactor: 6, // while no sweep is running the page asks this many times less often
    rateWindowSeconds: 600, // the throughput, and so the time remaining, is taken over this long
    activeSeconds: 120, // a sweep that has stored nothing for this long is not running
  },

  sweep: {
    grid: {
      killerGain: [0, 0.25, 0.5, 0.75, 1],
      meanPartnershipSeconds: [15, 30, 60, 120, 240],
    },
    // A preset's axes are "corners" (the first and last value of each axis of the grid), "grid" (all of them), or the values of
    // each axis, written out.
    presets: {
      smoke: { axes: "corners", seeds: 2, generations: 5 },
      pilot: { axes: { killerGain: [0, 0.05, 1], meanPartnershipSeconds: [15, 240] }, seeds: 10, generations: 100 },
      full: { axes: "grid", seeds: 30, generations: 200 },
      // A kill gaining nothing (0) and the plain game (1), with partnerships ten times as long as the grid's longest: a pair's first
      // separation is then 1,200 s away on average, four generations (a pair that is there for a whole generation is separated in it
      // with a chance of about 22%).
      longterm: { axes: { killerGain: [0, 1], meanPartnershipSeconds: [2400] }, seeds: 10, generations: 100 },
    },
  },

  // What a sweep started from the website may ask for, and how the runner that the server starts behaves. The command line
  // has none of these limits. Nothing here changes what a run simulates, so none of it is part of a sweep's config.
  control: {
    nameLength: 40, // the longest name a sweep started from the website may have
    maxSeeds: 100, // per cell
    maxGenerations: 1000, // per run
    maxAxisValues: 9, // values on one axis of a sweep with axes of its own
    maxTotalGenerations: 300000, // runs times generations, in one sweep (every preset fits)
    spareCores: 2, // a sweep uses every core but this many, unless told how many processes to use
    startSeconds: 20, // how long the website waits for the runner to say that it has started
    stopSeconds: 15, // how long a runner has to stop once asked to, before it is ended by force
    logLines: 200, // lines of the runner's output that the website keeps
    niceness: 10, // 0 to 19: how far the runner and its workers give way to the arena on the same machine
  },
});
