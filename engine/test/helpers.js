import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";

export function merge(base, over) {
  if (over === undefined) return base;
  if (base === null || typeof base !== "object" || Array.isArray(base)) return over;
  const out = {};
  for (const k of Object.keys(base)) out[k] = merge(base[k], over[k]);
  return out;
}

// No food and no spawn protection, so one rule can be tested at a time.
export const quiet = (over = {}) =>
  merge(merge(CONFIG, { food: { patchCapacity: 0 }, spawn: { protectionSeconds: 0 } }), over);

export const run = (world, ticks) => {
  for (let i = 0; i < ticks; i++) world.step();
};

export const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ${expected} ± ${tolerance}, got ${actual}`);

export function duel(massA, massB, gap, over) {
  const w = new World(quiet(over), { seed: 1 });
  const a = w.addPlayer({ name: "A", x: 1000, y: 1000, mass: massA });
  const b = w.addPlayer({ name: "B", x: 1000 + gap, y: 1000, mass: massB });
  return { w, a, b };
}
