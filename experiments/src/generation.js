// One generation: a fresh world, everyone at the starting mass in a random place with fresh memory,
// a fixed time with no respawning, and each player's fitness at the end.
//
// Fitness is the time-averaged mass: the player's mass after every tick, added up and divided by the
// number of ticks, counting zero for every tick after it died.

import { World, mulberry32, hash32 } from "@arena/engine";
import { createAgent, policyConstants } from "./policy.js";

/** The randomness of generation g of a run is a function of (seed, g) alone, so a run can resume anywhere. */
export function generationStreams(seed, generation) {
  const g = hash32(seed >>> 0, generation);
  return {
    world: hash32(g, 1), // seed of the engine's world
    placement: mulberry32(hash32(g, 2)), // who is which player, and where it starts
    reproduction: mulberry32(hash32(g, 3)), // parents and mutations of the next generation
  };
}

/**
 * labels: the strategy index of each individual. Returns the fitness of each individual (same order).
 *
 * `observer` may have onEvent(ev) for everything the world reports, afterStep(world, tick) after every
 * tick, and finish(world) at the end. `strategies` is a list of [name, behaviour] in label order.
 */
export function runGeneration({ labels, seed, generation, engineConfig, experiment, strategies, observer = null }) {
  const n = labels.length;
  const streams = generationStreams(seed, generation);
  const K = policyConstants(engineConfig, experiment);
  const { width, height } = engineConfig.world;
  const { margin } = engineConfig.spawn;

  // Players are added in a shuffled order, so that no strategy owns the lowest ids (which decide ties).
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(streams.placement() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }

  const world = new World(engineConfig, { seed: streams.world });
  if (observer?.onEvent) world.onEvent = observer.onEvent;
  const players = new Array(n); // by slot: slot k is the k-th player added
  const agents = new Array(n);
  for (let slot = 0; slot < n; slot++) {
    const individual = order[slot];
    const [name, behaviour] = strategies[labels[individual]];
    const x = margin + streams.placement() * (width - 2 * margin);
    const y = margin + streams.placement() * (height - 2 * margin);
    players[slot] = world.addPlayer({ name, x, y, mass: engineConfig.spawn.mass });
    agents[slot] = createAgent(behaviour, K);
  }
  const slotOf = new Map(players.map((p, slot) => [p.id, slot]));
  observer?.start?.(world, { order, labels, slotOf, players });

  const ticks = Math.round(experiment.generationSeconds * engineConfig.tickRate);
  const massSum = new Float64Array(n);
  for (let tick = 0; tick < ticks; tick++) {
    if (tick % engineConfig.decisionEvery === 0) {
      for (let slot = 0; slot < n; slot++) {
        const p = players[slot];
        if (p.dead) continue;
        world.applyAction(p.id, agents[slot].decide(world.buildView(p.id)));
      }
    }
    world.step();
    for (const p of world.players.values()) massSum[slotOf.get(p.id)] += p.lastMass;
    observer?.afterStep?.(world, tick);
  }
  observer?.finish?.(world);

  const fitness = new Float64Array(n);
  for (let slot = 0; slot < n; slot++) fitness[order[slot]] = massSum[slot] / ticks;
  return { fitness, order, ticks, world, streams };
}
