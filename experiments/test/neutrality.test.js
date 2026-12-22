// Is any strategy label favoured for no reason? The labels are only names: if they behave alike they must
// be paid alike, and selection must treat them alike. And the same checks must be able to see it when a label
// really is paid differently, or a pass would mean nothing. Seeds are fixed, so a result never varies from run to run.
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { composition, engineConfigFor, evolve, initialLabels, runGeneration, strategyList } from "../src/index.js";

const ENGINE = { ...CONFIG, world: { ...CONFIG.world, width: 800, height: 800, patches: 8 } };
const SMALL = { ...EXPERIMENT, population: 24, generationSeconds: 40 };
const withStrategies = (strategies) => ({ ...SMALL, strategies });
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};

// For each seed, the mean fitness of each label's individuals in the first generation, minus the mean of
// all of them. If the labels play alike there is nothing to find: the deviations are noise around zero.
function labelDeviations(experiment, seeds, engineConfig = engineConfigFor({}, ENGINE)) {
  const strategies = strategyList(experiment);
  const labels = initialLabels(experiment.population, strategies.length);
  const deviations = strategies.map(() => []);
  for (let seed = 1; seed <= seeds; seed++) {
    const { fitness } = runGeneration({ labels, seed, generation: 0, engineConfig, experiment, strategies });
    const perLabel = strategies.map((_, k) => mean(labels.map((l, i) => (l === k ? fitness[i] : null)).filter((v) => v !== null)));
    const all = mean(perLabel);
    perLabel.forEach((m, k) => deviations[k].push(m - all));
  }
  return deviations.map((d) => ({ mean: mean(d), z: mean(d) / (sd(d) / Math.sqrt(d.length)) }));
}

const SAME = { give: "reciprocate", kill: "partners" }; // the busiest behaviour: gifts, partners, kills and flight

test("four labels that behave alike are paid alike: no label is systematically favoured", () => {
  const experiment = withStrategies({ A: SAME, B: SAME, C: SAME, D: SAME });
  const stats = labelDeviations(experiment, 60);
  for (const [k, s] of stats.entries()) assert.ok(Math.abs(s.z) < 4, `label ${k}: mean advantage ${s.mean.toFixed(2)} mass, z = ${s.z.toFixed(2)}`);
  // Identical labels cannot differ in a way that depends on which label they are: also with no gifts and no kills at all.
  const quiet = labelDeviations(withStrategies({ A: { give: "never", kill: "never" }, B: { give: "never", kill: "never" }, C: { give: "never", kill: "never" }, D: { give: "never", kill: "never" } }), 30);
  for (const [k, s] of quiet.entries()) assert.ok(Math.abs(s.z) < 4, `label ${k} (foragers): z = ${s.z.toFixed(2)}`);
  // and with every label eating anyone it can: who is prey must not depend on which label it carries
  const HUNTER = { give: "never", kill: "anyone" };
  const hunters = labelDeviations(withStrategies({ A: HUNTER, B: HUNTER, C: HUNTER, D: HUNTER }), 30);
  for (const [k, s] of hunters.entries()) assert.ok(Math.abs(s.z) < 4, `label ${k} (hunters): z = ${s.z.toFixed(2)}`);
});

test("the same check does find a label that is really paid differently (so a pass above means something)", () => {
  const experiment = withStrategies({ A: { give: "always", kill: "never" }, B: { give: "never", kill: "never" }, C: { give: "never", kill: "never" }, D: { give: "never", kill: "never" } });
  const stats = labelDeviations(experiment, 24);
  assert.ok(stats[0].z < -4, `the giver among free-riders: mean advantage ${stats[0].mean.toFixed(1)} mass, z = ${stats[0].z.toFixed(1)}`);
  assert.ok(stats[1].z > 0 && stats[2].z > 0 && stats[3].z > 0, "and the free-riders are correspondingly ahead");
});

test("selection acts on the labels it should: free-riders among givers take over, and with no difference nothing drifts", () => {
  const share = (experiment, seeds, generations) => {
    const shares = [];
    for (let seed = 1; seed <= seeds; seed++) {
      let last;
      evolve({ seed, generations, engineConfig: engineConfigFor({}, ENGINE), experiment, onGeneration: ({ next }) => (last = next) });
      shares.push(composition(last, 4)[0] / experiment.population);
    }
    return { mean: mean(shares), z: (mean(shares) - 0.25) / (sd(shares) / Math.sqrt(shares.length)) };
  };
  const giver = { give: "always", kill: "never" };
  const taker = { give: "never", kill: "never" };
  const noMutation = { mutationRate: 0 };
  const invaders = share({ ...withStrategies({ A: taker, B: giver, C: giver, D: giver }), ...noMutation }, 12, 3);
  assert.ok(invaders.z > 4, `ALLD-like label among three giving labels: share ${invaders.mean.toFixed(3)} after 3 generations, z = ${invaders.z.toFixed(1)}`);
  const alike = share({ ...withStrategies({ A: SAME, B: SAME, C: SAME, D: SAME }), ...noMutation }, 24, 3);
  assert.ok(Math.abs(alike.z) < 4, `identical labels: share ${alike.mean.toFixed(3)}, z = ${alike.z.toFixed(1)}`);
});
