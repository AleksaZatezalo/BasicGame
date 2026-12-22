import { CONFIG } from "@arena/shared";
import { CAUSES } from "../src/index.js";

/** A configuration that plays a generation in a few milliseconds: for tests that are about plumbing, not behaviour. */
export function tiny(lab = {}, over = {}) {
  return {
    ...CONFIG,
    ...over,
    lab: {
      ...CONFIG.lab,
      population: 8,
      generationSeconds: 8,
      presets: { smoke: { cells: "corners", seeds: 2, generations: 3 }, pilot: { cells: "all", seeds: 1, generations: 2 }, full: { cells: "all", seeds: 1, generations: 1 } },
      ...lab,
    },
  };
}

/** A made-up record of one generation, in the shape that a Collector's summary has. */
export function fakeRecord({ counts = [25, 25, 25, 25], next = counts, ended = {}, w = {}, strategy = {}, rows = [], ticks = 6000, separations = 0, partnershipTicks = 0, exchanges = 0 } = {}) {
  const wanted = (i, key, fallback) => strategy[i]?.[key] ?? fallback;
  return {
    ticks,
    next,
    separations,
    strategies: counts.map((count, i) => ({
      count,
      fitness: count > 0 ? wanted(i, "fitness", 100) : null,
      deaths: wanted(i, "deaths", 0),
      kills: wanted(i, "kills", 0),
      betrayals: wanted(i, "betrayals", 0),
      thrown: wanted(i, "thrown", 0),
      given: wanted(i, "given", 0),
      repaid: wanted(i, "repaid", 0),
      food: wanted(i, "food", 0),
      gift: wanted(i, "gift", 0),
      own: wanted(i, "own", 0),
      kill: wanted(i, "kill", 0),
      aliveSeconds: wanted(i, "aliveSeconds", count * 300),
    })),
    partnerships: {
      ended: { ...Object.fromEntries(CAUSES.map((c) => [c, 0])), ...ended },
      ticks: partnershipTicks,
      exchanges,
      w: { continuations: 0, terminations: 0, censored: 0, massSum: 0, massN: 0, ...w },
    },
    rows,
  };
}
