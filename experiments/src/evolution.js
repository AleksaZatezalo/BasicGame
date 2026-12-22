import { World, hash32, mulberry32 } from "@arena/engine";
import { POLICIES, makeBrains } from "./strategies.js";

// Everything here is a function of the seed: there is no clock and no Math.random, so a run can be
// repeated, resumed from any generation, and compared with another run that has the same seeds.

/** The random streams of one generation of one run: the world's own, the layout of the players, and the selection. */
export function generationSeeds(seed, generation) {
  const base = hash32(seed >>> 0, generation);
  return { world: hash32(base, 1), layout: hash32(base, 2), select: hash32(base, 3) };
}

/** `population` split as evenly as it goes among the strategies; the first ones get the leftover players. */
export function initialCounts(population, strategies) {
  const k = strategies.length;
  return strategies.map((_, i) => Math.floor(population / k) + (i < population % k ? 1 : 0));
}

function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * Play one generation. Every player starts with the same mass at a random place, with an empty memory; the
 * strategies are dealt out in random order, so that no strategy gets the places or the ids that come first.
 * Nobody respawns. A player's fitness is its mass averaged over every tick of the generation, counting 0 from
 * the moment it dies.
 *
 * An `observer` may follow the game: start(world, labels), event(ev), lifecycle(rec), tick(world, tick) and
 * finish(world, ticks). It must not change the world.
 */
export function runGeneration({ config, seed, generation, counts, policies = POLICIES, observer = null }) {
  const { lab } = config;
  const names = lab.strategies;
  const streams = generationSeeds(seed, generation);
  const layout = mulberry32(streams.layout);

  const labels = []; // the strategy (an index into names) of each player, in the order they are created
  counts.forEach((n, k) => {
    for (let i = 0; i < n; i++) labels.push(k);
  });
  shuffle(labels, layout);

  const world = new World(config, { seed: streams.world });
  const brain = makeBrains(config, policies);
  const { margin } = config.spawn;
  const { width, height } = config.world;
  const brains = [];
  const players = [];
  const slotOf = []; // player id -> slot
  for (let slot = 0; slot < labels.length; slot++) {
    const x = margin + layout() * (width - 2 * margin);
    const y = margin + layout() * (height - 2 * margin);
    const name = names[labels[slot]];
    const player = world.addPlayer({ name, meta: slot, x, y, mass: lab.startMass });
    players.push(player);
    slotOf[player.id] = slot;
    brains.push(brain(name));
  }
  world.drainLifecycle(); // the spawns are known: the observer is told about them in start()

  if (observer) {
    world.onEvent = (ev) => observer.event(ev);
    observer.start(world, labels);
  }

  const ticks = Math.round(lab.generationSeconds * config.tickRate);
  const massSum = new Float64Array(labels.length);
  const deaths = []; // {slot, tick, cause, killerSlot}
  const drain = () => {
    for (const rec of world.drainLifecycle()) {
      if (rec.type === "died") {
        deaths.push({ slot: slotOf[rec.playerId], tick: rec.tick, cause: rec.cause, killerSlot: rec.killerId ? slotOf[rec.killerId] : null });
      }
      observer?.lifecycle(rec);
    }
  };

  let ran = 0;
  for (let tick = 0; tick < ticks; tick++) {
    if (tick % config.decisionEvery === 0) {
      for (const p of world.players.values()) world.applyAction(p.id, brains[p.meta].decide(world.buildView(p.id)));
    }
    world.step();
    ran = tick + 1;
    for (const p of world.players.values()) massSum[p.meta] += p.lastMass;
    observer?.tick(world, tick);
    drain(); // every tick, so that an observer sees separations and deaths in the order they happened
    if (world.players.size === 0) break;
  }
  drain();
  observer?.finish(world, ran);

  const fitness = Array.from(massSum, (sum) => sum / ticks);
  return { labels, fitness, players, deaths, ticks, ranTicks: ran, world };
}

/**
 * The next generation: `population` children, each the strategy of a parent drawn with probability proportional
 * to the parent's fitness (all alike if nobody has any), and then, with probability `mutationRate`, a random
 * other strategy. Returns how many of each there are.
 */
export function nextCounts({ strategies, labels, fitness, mutationRate, rng }) {
  const n = labels.length;
  const k = strategies.length;
  const cumulative = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) cumulative[i] = total += fitness[i];

  const counts = new Array(k).fill(0);
  for (let child = 0; child < n; child++) {
    let parent;
    if (total > 0) {
      const x = rng() * total;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] > x) hi = mid;
        else lo = mid + 1;
      }
      parent = lo;
    } else {
      parent = Math.floor(rng() * n);
    }
    let label = labels[parent];
    if (rng() < mutationRate && k > 1) {
      const other = Math.floor(rng() * (k - 1));
      label = other >= label ? other + 1 : other;
    }
    counts[label]++;
  }
  return counts;
}

/**
 * Run generations `from` to `generations - 1`, starting from `counts` (the equal split when omitted).
 * Calls `onGeneration(record)` after each; the record holds the counts the generation started with, its
 * result (and the observer, if `makeObserver(generation)` made one), and the counts it handed on. Because a
 * generation depends only on the seed, its number and the counts it starts with, a run stopped after generation g
 * can be continued from g + 1 with the `next` counts it recorded. Pass `collect: false` to get nothing back,
 * which keeps a long run from holding on to every world it has played.
 */
export function evolve({ config, seed, generations, from = 0, counts = null, policies = POLICIES, makeObserver = null, onGeneration = null, collect = true }) {
  const { lab } = config;
  let current = counts ?? initialCounts(lab.population, lab.strategies);
  const records = [];
  for (let generation = from; generation < generations; generation++) {
    const observer = makeObserver ? makeObserver(generation) : null;
    const result = runGeneration({ config, seed, generation, counts: current, policies, observer });
    const next = nextCounts({
      strategies: lab.strategies,
      labels: result.labels,
      fitness: result.fitness,
      mutationRate: lab.mutationRate,
      rng: mulberry32(generationSeeds(seed, generation).select),
    });
    const record = { generation, counts: current, next, result, observer };
    if (collect) records.push(record);
    onGeneration?.(record);
    current = next;
  }
  return records;
}
