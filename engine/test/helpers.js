import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";

/** Deep-merge `over` into `base`, keeping only keys that `base` has. */
export function merge(base, over) {
  if (over === undefined) return base;
  if (base === null || typeof base !== "object" || Array.isArray(base)) return over;
  const out = {};
  for (const k of Object.keys(base)) out[k] = merge(base[k], over[k]);
  return out;
}

/** The real rules with no food and no spawn protection, so one rule can be tested at a time. */
export const quiet = (over = {}) =>
  merge(merge(CONFIG, { food: { patchCapacity: 0 }, spawn: { protectionSeconds: 0 } }), over);

export const run = (world, ticks) => {
  for (let i = 0; i < ticks; i++) world.step();
};

export const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ${expected} ± ${tolerance}, got ${actual}`);

/** Every pellet on the ground or in flight. */
export const pellets = (world) => world.patches.flatMap((patch) => [...patch.pellets.values()]);

/** A small seeded generator, so tests that need "random" choices stay deterministic. */
export function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
