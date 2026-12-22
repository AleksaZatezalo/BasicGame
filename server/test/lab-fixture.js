import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { LabStore } from "@arena/experiments/store";
import { openSweep, planSweep } from "@arena/experiments/sweep";

export const GENERATIONS = 4;
const GIT = { commit: "e".repeat(40), dirty: false };

/** A lab configuration that is small, whatever the real one is. */
export const labConfig = () => ({
  ...CONFIG,
  lab: { ...CONFIG.lab, population: 8, generationSeconds: 8, presets: { smoke: { cells: "corners", seeds: 3, generations: GENERATIONS }, pilot: CONFIG.lab.presets.pilot, full: CONFIG.lab.presets.full } },
});

/** What a generation of the experiment's strategies stores, made up. `strategy` overrides numbers of one strategy. */
export function record({ counts = [2, 2, 2, 2], next = counts, strategy = {}, ended = {}, w = {} } = {}) {
  const pick = (i, key, fallback) => strategy[i]?.[key] ?? fallback;
  return {
    ticks: 160,
    next,
    separations: 4,
    strategies: counts.map((count, i) => ({
      count,
      fitness: pick(i, "fitness", 100 + 50 * i),
      deaths: 0,
      kills: pick(i, "kills", 0),
      betrayals: pick(i, "betrayals", 0),
      thrown: 0,
      given: pick(i, "given", 3),
      repaid: 0,
      food: pick(i, "food", 80),
      gift: pick(i, "gift", 40),
      own: 0,
      kill: pick(i, "kill", 0),
      aliveSeconds: count * 8,
    })),
    partnerships: {
      ended: { separation: 3, betrayal: 0, third_party: 0, inactivity: 0, generation_end: 1, ...ended },
      ticks: 4 * 100,
      exchanges: 6,
      w: { continuations: 2, terminations: 3, censored: 1, massSum: 1200, massN: 4, ...w },
    },
    rows: [],
  };
}

/** A lab database in a temporary folder with one sweep (the four corners, three seeds), played as far as `upTo` says. */
export function makeLab({ upTo = () => GENERATIONS, file = null, tweak = null } = {}) {
  const dir = file ? path.dirname(file) : fs.mkdtempSync(path.join(os.tmpdir(), "arena-lab-"));
  const dbPath = file ?? path.join(dir, "lab.sqlite");
  const store = new LabStore(dbPath);
  const plan = planSweep(labConfig(), { preset: "smoke" });
  tweak?.(plan);
  const { id } = openSweep(store, plan, GIT);
  for (const run of store.runs(id)) {
    for (let g = 0; g < upTo(run); g++) {
      const tft = 1 + ((run.seed + run.cell + g) % 3);
      store.saveGeneration(run.id, g, record({ counts: [8 - tft - 1, 0, tft, 1] }));
    }
  }
  return { dir, dbPath, store, id, plan, clean: () => (store.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}
