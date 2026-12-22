import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { ROOT } from "../src/config.js";
import { loadExamples } from "../src/docs.js";

const { examples } = loadExamples(path.join(ROOT, "examples"));

// Strategies that give copy the rule's numbers into constants, and their mass-safety checks ("a gift
// must not leave us edible by the one we feed") are only as good as those copies. When the rule changes
// and an example doesn't, it keeps running and quietly stops being safe, so the copies are checked here.
const FROM_THE_RULES = {
  COST: CONFIG.giftCost,
  GIFT: CONFIG.giftBenefit,
  COOLDOWN: CONFIG.giftCooldown,
  EAT: CONFIG.eat.massRatio,
};

const constants = (source) =>
  Object.fromEntries([...source.matchAll(/^([A-Z_]+)\s*=\s*([0-9.]+)\s*(?:#.*)?$/gm)].map(([, name, value]) => [name, Number(value)]));

test("every example that defines a rule constant defines the config's value", () => {
  let checked = 0;
  for (const e of examples) {
    const found = constants(e.source);
    for (const [name, expected] of Object.entries(FROM_THE_RULES)) {
      if (!(name in found)) continue;
      assert.equal(found[name], expected, `${e.slug}: ${name} is ${found[name]} but the rules say ${expected}`);
      checked++;
    }
  }
  assert.ok(checked >= 12, `expected to find the gift constants of four givers and EAT in most examples, found ${checked}`);
});

test("every example that ejects knows what a gift costs, what it delivers and how often it may be given", () => {
  const givers = examples.filter((e) => /"eject"\s*:/.test(e.source));
  assert.deepEqual(
    givers.map((e) => e.slug).sort(),
    ["bayes_trader", "hunting_friendly_tit_for_tat", "kingmaker", "tit_for_tat"],
    "a new giver should be added here on purpose",
  );
  for (const e of givers) {
    const found = constants(e.source);
    for (const name of ["COST", "GIFT", "COOLDOWN"]) assert.ok(name in found, `${e.slug} ejects but has no ${name}`);
  }
});

test("examples that never give do not eject", () => {
  for (const slug of ["wanderer", "forager", "hunter", "patch_bandit", "free_rider", "resident"]) {
    const e = examples.find((x) => x.slug === slug);
    assert.equal(/"eject"\s*:/.test(e.source), false, `${slug} is a control that should never give`);
  }
});
