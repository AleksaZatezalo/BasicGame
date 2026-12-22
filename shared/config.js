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

  // The evolution experiment (experiments/, docs/experiment.md). The game does not read this section, and
  // nothing in experiments/ or the /lab page has a number of its own: what depends on the rules above (what a
  // gift costs, how long the cooldown is, how heavy a cell must be to eat another) is read from them.
  lab: {
    strategies: ["ALLC", "ALLD", "TFT", "BETRAYER"], // in this order everywhere: tables, charts, the database
    roles: { reciprocator: "TFT", betrayer: "BETRAYER" }, // the two that the question is about: whose share is "reciprocity survival", and who eats partners
    population: 100, // players per generation, shared equally by the strategies at the start
    generationSeconds: 300, // simulated seconds per generation; nobody respawns
    startMass: 100, // every player starts every generation with this mass, at a random place
    mutationRate: 0.01, // the chance that a child takes a random other strategy than its parent's

    // What the four strategies do. They share all of it: they differ only in whom they give to and whom they
    // eat (see experiments/src/strategies.js). Distances are in arena units, times in simulated seconds.
    behaviour: {
      dangerDistance: 130, // flee from a cell that can eat us once its edge is this close to our centre
      fleeSoftening: 30, // a threat pushes with 1 / (its edge distance + this)
      fleeLookaheadSeconds: 1.5, // a direction is free if this many seconds of travel along it stay inside the arena...
      fleeWallMargin: 20, // ...and this far, plus our radius, from the walls
      fleeTurnRadians: 0.5, // between the directions tried: 0, +1 turn, -1 turn, +2, -2, ...
      fleeDirections: 12, // how many are tried before giving up and running straight away
      foodDetour: 20, // a pellet is worth its mass / (its distance + this)
      reach: 90, // throw a gift when the other cell's edge is this close (a pellet flies about 150 units)
      giftRange: 250, // look for somebody to give to only inside this distance
      openEverySeconds: 8, // between opening gifts to strangers, so that a crowd of strangers cannot drain us
      patienceSeconds: 20, // how long a gift is waited for to be repaid, and a debt we owe is kept
      maxOwed: 2, // gifts we owe one player, at most
      maxShots: 2, // pellets thrown at one player for one gift before we let it go
      minGiveMass: 100, // never give below this mass
      chaseSeconds: 6, // without getting closer to the victim for this long, give the chase up
      chaseProgress: 5, // getting closer means at least this many units closer than ever before
      sulkSeconds: 20, // and leave that player alone this long
      maxLeadSeconds: 1.5, // aim at where a moving cell will be, looking ahead at most this long
    },

    // A partnership is two players who have each given the other a gift. It ends when one of them separates,
    // one eats the other, a third player eats one of them, nobody gives for this long, or the generation ends.
    partnership: { inactivitySeconds: 60 },

    // How results are summarised.
    stats: {
      survivalWindow: 0.25, // reciprocity survival is the mean TFT share over this last fraction of the generations
      bootstrapResamples: 10000, // over seeds
      confidence: 0.95,
      seed: 20240601, // for the bootstrap's own random numbers, so a report is the same every time it is made
    },

    // How a sweep is run from the command line, and how the /lab page follows one. None of this, and none of `presets`,
    // changes a result, so none of it is recorded as part of what a sweep was made from (and changing it does not stop
    // a sweep from being continued).
    runner: {
      heartbeatSeconds: 2, // a sweep that is running says that it is alive this often
      staleSeconds: 20, // one that has said nothing for this long is not being worked on: another process may take it over, and the page says it is not running
      graceSeconds: 30, // workers that are asked to stop get this long to finish their generation, then they are killed
    },
    dashboard: {
      pollSecondsWhileRunning: 2, // how often the page asks how far a sweep has got while it is being worked on...
      pollSecondsIdle: 10, // ...and while it is not
      sweepListSeconds: 15, // how often the page asks which sweeps there are
      maxDutyCycle: 0.2, // the server spends at most this share of one thread recomputing the numbers of a sweep that is running
      requestTimeoutSeconds: 120, // a request that has waited this long for the numbers is answered with an error
    },

    // The sweep: every pair from these two lists is one cell of the map.
    grid: {
      killerGain: [0, 0.25, 0.5, 0.75, 1], // how much a killer gains from what it eats
      meanPartnershipSeconds: [15, 30, 60, 120, 240], // how long a player stays before it separates, on average
    },

    // How much of the grid to run, how many seeds (independent repeats) and how many generations each.
    presets: {
      smoke: { cells: "corners", seeds: 2, generations: 5 }, // a quick check that everything works
      pilot: { cells: "corners", seeds: 10, generations: 50 },
      full: { cells: "all", seeds: 30, generations: 200 },
    },
  },
});
