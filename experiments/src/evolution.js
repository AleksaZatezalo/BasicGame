// The evolution loop: play a generation, sample the next one in proportion to fitness, mutate, repeat.

import { CONFIG, EXPERIMENT } from "@arena/shared";
import { generationStreams, runGeneration } from "./generation.js";
import { composition, initialLabels, nextGeneration } from "./population.js";

/** The engine's config for one cell of a sweep: the game's rules, with the two controls set. */
export function engineConfigFor({ killerGain = CONFIG.killerGain, meanPartnershipSeconds = CONFIG.meanPartnershipSeconds } = {}, base = CONFIG) {
  return { ...base, killerGain, meanPartnershipSeconds };
}

export function strategyList(experiment = EXPERIMENT) {
  return Object.entries(experiment.strategies);
}

// A stored config keeps the strategies as an array of { name, give, kill }, because the order is the order of the labels
// and the keys of an object are not promised to stay in order through hashing and JSON.
export const strategiesToArray = (strategies) => Object.entries(strategies).map(([name, behaviour]) => ({ name, ...behaviour }));
export const strategiesFromArray = (list) => Object.fromEntries(list.map(({ name, ...behaviour }) => [name, behaviour]));

/**
 * Run generations startGeneration .. generations-1 from `labels` (equal shares by default).
 * After each one, onGeneration({ generation, labels, fitness, next, observer, result }) is called with the
 * composition that played it and the one that follows. Returns the labels after the last.
 *
 * makeObserver(generation, context) may return an observer for runGeneration; it is handed to onGeneration.
 */
export function evolve({
  seed,
  generations,
  engineConfig = engineConfigFor(),
  experiment = EXPERIMENT,
  labels = null,
  startGeneration = 0,
  makeObserver = null,
  onGeneration = null,
}) {
  const strategies = strategyList(experiment);
  let current = labels ?? initialLabels(experiment.population, strategies.length);
  for (let generation = startGeneration; generation < generations; generation++) {
    const observer = makeObserver ? makeObserver(generation, { labels: current, strategies, engineConfig, experiment }) : null;
    const result = runGeneration({ labels: current, seed, generation, engineConfig, experiment, strategies, observer });
    const next = nextGeneration(current, result.fitness, generationStreams(seed, generation).reproduction, {
      mutationRate: experiment.mutationRate,
      strategyCount: strategies.length,
    });
    onGeneration?.({ generation, labels: current, fitness: result.fitness, next, observer, result, counts: composition(current, strategies.length) });
    current = next;
  }
  return current;
}
