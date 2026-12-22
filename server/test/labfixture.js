// A results file for the lab tests, filled with numbers chosen so that the answers can be worked out by hand.
import fs from "node:fs";
import { LabStore } from "@arena/experiments/store";

export const NAMES = ["ALLC", "ALLD", "TFT", "BETRAYER"];
export const AXES = { killerGain: [0, 1], meanPartnershipSeconds: [15, Infinity] };
export const GENERATIONS = 4;
const POP = 100;

const config = (seeds) => ({
  axes: AXES,
  seeds,
  generations: GENERATIONS,
  engine: { eject: { giftBenefit: 24, giftCost: 12 } },
  experiment: { strategies: NAMES.map((name) => ({ name })), population: POP, generationSeconds: 300, timeoutSeconds: 30, mutationRate: 0.01 },
});

const PARTNERSHIPS = [
  { reason: "separation", betrayer: 0, n: 10, durSum: 300, exchSum: 40, massSum: 8000, massN: 40 },
  { reason: "generation_end", betrayer: 0, n: 5, durSum: 200, exchSum: 25, massSum: 5000, massN: 25 },
  { reason: "betrayal", betrayer: 1, n: 4, durSum: 60, exchSum: 8, massSum: 7200, massN: 8 },
];

/**
 * Make (or add to) a results file with one sweep: 2 x 2 cells, `seeds` seeds each, of which the first `finished` have played
 * every generation in every cell and the next has played `partial` of them.
 */
export function makeLabFile(file, { name = "demo", seeds = 3, finished = 2, partial = 2, schemaOnly = false } = {}) {
  const store = new LabStore(file);
  const git = { commit: "c0ffee".padEnd(40, "0"), dirty: false };
  const sweepId = store.createSweep({ name, preset: null, config: config(seeds), git });
  if (!schemaOnly) {
    const plan = [];
    for (const g of AXES.killerGain) for (const l of AXES.meanPartnershipSeconds) for (let seed = 1; seed <= seeds; seed++) plan.push({ g, l, seed });
    store.ensureRuns(sweepId, plan.map(({ g, l, seed }) => ({ killerGain: g, meanPartnership: l, seed, generations: GENERATIONS, config: { g, l }, labels: [0] })), git.commit);
    const ids = new Map(store.pendingRuns(sweepId).map((r) => [`${r.killerGain}|${r.meanPartnership}|${r.seed}`, r.id]));
    for (const { g, l, seed } of plan) {
      const upTo = seed <= finished ? GENERATIONS : seed === finished + 1 ? partial : 0;
      for (let gen = 0; gen < upTo; gen++) {
        const tft = 25 + gen * (l === Infinity ? 5 : -5) + (g === 1 ? -2 : 0) + seed;
        const rest = POP - tft - 20;
        const counts = [Math.floor(rest / 2), rest - Math.floor(rest / 2), tft, 20];
        const strategies = counts.map((count, k) => ({ count, fitness: count ? 200 + 10 * k : null, deaths: 1, kills: k === 3 ? 2 : 0, betrayals: k === 3 ? 1 : 0, giftsGiven: 30 + k, giftsRepaid: 10, ejects: 30, foodIncome: count * 300, giftIncome: count * 100, killIncome: k === 3 ? 100 : 0 }));
        store.recordGeneration(ids.get(`${g}|${l}|${seed}`), gen, { strategies, partnerships: PARTNERSHIPS, separations: 5, ms: 1 }, [0]);
      }
    }
  }
  store.close();
  return sweepId;
}

/** A file made by the first version of the lab, which a newer lab can bring up to date but a reader cannot. */
export function makeOldLabFile(file) {
  fs.rmSync(file, { force: true });
  const store = new LabStore(file);
  store.db.exec("PRAGMA user_version = 1");
  store.close();
}

/** One more generation stored in the first run that has not finished, as a sweep that is writing to the file would: `generation` is which. */
export function storeGeneration(file, generation = 0) {
  const store = new LabStore(file);
  try {
    const run = store.pendingRuns(1)[0];
    const stats = { strategies: NAMES.map(() => ({ count: POP / 4, fitness: 100, deaths: 0, kills: 0, betrayals: 0, giftsGiven: 0, giftsRepaid: 0, ejects: 0, foodIncome: 0, giftIncome: 0, killIncome: 0 })), partnerships: [], separations: 0 };
    store.recordGeneration(run.id, generation, stats, [0]);
  } finally {
    store.close();
  }
}
