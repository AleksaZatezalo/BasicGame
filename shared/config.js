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
