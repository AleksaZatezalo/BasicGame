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

  eject: {
    minMass: 40,
    pelletMass: 10, // what the player that ejected a pellet gets back by absorbing it itself (below giftCost: self-feeding never pays)
    speed: 300,
    travelSeconds: 1,
    cooldownSeconds: 0.2, // the shortest wait between ejects, whatever giftCooldown says
  },

  // Gifts. An ejected pellet is a gift to any other player that absorbs it. The payoffs are those of a
  // prisoner's dilemma: temptation giftBenefit (take a gift, give none) > reward giftBenefit - giftCost
  // (both give) > punishment 0 (neither gives) > sucker -giftCost (give, get nothing).
  giftCost: 12, // mass the ejecting cell pays
  giftBenefit: 24, // mass a different player gains by absorbing the pellet
  giftCooldown: 5, // seconds a player must wait between ejects, so that gifts cannot create unlimited mass

  // Experiment controls. The defaults are the game as it was before they existed.
  killerGain: 1, // 0..1: the fraction of an eaten cell's mass that the eater gets (the cell is removed either way)
  meanPartnershipSeconds: Infinity, // mean time between a player's random separations (Infinity: never); see World._separate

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
