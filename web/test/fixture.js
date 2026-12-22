// What the lab page's tests draw from: the API's real output, made by running the aggregate module over a results file whose
// numbers are chosen so that the answers can be worked out by hand, and sent through the same JSON (Infinity as "never") as on the wire.
import { cellDetail, sweepSummary } from "@arena/experiments/aggregate";
import { LabStore } from "@arena/experiments/store";
import { threshold } from "@arena/experiments/theory";

export const NAMES = ["ALLC", "ALLD", "TFT", "BETRAYER"];
export const NAMES_WITH_PREDATOR = [...NAMES, "PREDATOR"];
export const POP = 100;
export const GENERATIONS = 8; // the tail is the last two

const wire = (value) => JSON.parse(JSON.stringify(value, (k, v) => (v === Infinity ? "never" : v)));

// w = (exchanges - partnerships) / (exchanges - partnerships + endings): about 0.4 with a short partnership, 0.7 with a middling one, 0.95 with a long one
const PARTNERSHIP = {
  15: { n: 30, exch: 50 },
  30: { n: 30, exch: 75 },
  60: { n: 30, exch: 100 },
  120: { n: 20, exch: 150 },
  240: { n: 10, exch: 200 },
  [Infinity]: { n: 10, exch: 200 },
};

// (a partnership's length is finite whatever the control says: it cannot outlast the generation)
// A length that is not in the table has the shape of the one nearest it, in ratio.
const shapeOf = (l) => PARTNERSHIP[l] ?? PARTNERSHIP[Object.keys(PARTNERSHIP).map(Number).filter(Number.isFinite).reduce((best, k) => (Math.abs(Math.log(k / l)) < Math.abs(Math.log(best / l)) ? k : best))];

function partnerships(l) {
  const { n, exch } = shapeOf(l);
  return [
    { reason: "separation", betrayer: 0, n, durSum: n * (Number.isFinite(l) ? l * 0.4 : 90), exchSum: exch, massSum: exch * 200, massN: exch },
    { reason: "generation_end", betrayer: 0, n: 2, durSum: 400, exchSum: 8, massSum: 1600, massN: 8 },
    { reason: "betrayal", betrayer: 1, n: 4, durSum: 60, exchSum: 8, massSum: 7200, massN: 8 },
    { reason: "inactivity", betrayer: 1, n: 2, durSum: 100, exchSum: 6, massSum: 5400, massN: 6 },
  ];
}

/**
 * A store holding one sweep: gains x lengths cells, `seeds` seeds each, the first `finished` of them complete in every cell and
 * the next one `partial` generations in. TFT's share rises with the length of the partnership and falls with the gain.
 */
export function makeStore({ gains = [0, 0.5, 1], lengths = [15, 60, 240], seeds = 4, finished = 3, partial = 3, name = "demo", skip = () => false, names = NAMES } = {}) {
  const store = new LabStore(":memory:");
  const config = {
    axes: { killerGain: gains, meanPartnershipSeconds: lengths },
    seeds,
    generations: GENERATIONS,
    engine: { eject: { giftBenefit: 24, giftCost: 12 } },
    experiment: { strategies: names.map((n) => ({ name: n })), population: POP, generationSeconds: 300, timeoutSeconds: 30, mutationRate: 0.01 },
  };
  const git = { commit: "c0ffee".padEnd(40, "0"), dirty: false };
  const id = store.createSweep({ name, preset: null, config, git });
  const plan = [];
  for (const g of gains) for (const l of lengths) for (let seed = 1; seed <= seeds; seed++) plan.push({ g, l, seed });
  store.ensureRuns(id, plan.map(({ g, l, seed }) => ({ killerGain: g, meanPartnership: l, seed, generations: GENERATIONS, config: { g, l }, labels: [0] })), git.commit);
  const ids = new Map(store.pendingRuns(id).map((r) => [`${r.killerGain}|${r.meanPartnership}|${r.seed}`, r.id]));
  for (const { g, l, seed } of plan) {
    if (skip(g, l)) continue;
    const upTo = seed <= finished ? GENERATIONS : seed === finished + 1 ? partial : 0;
    const lengthIndex = lengths.indexOf(l);
    const gainIndex = gains.indexOf(g);
    for (let gen = 0; gen < upTo; gen++) {
      const tft = Math.max(1, Math.min(70, Math.round(25 + gen * (1 + lengthIndex * 2 - gainIndex * 2) + seed - 2)));
      const betrayer = Math.min(20, Math.round(10 + gen * gainIndex + 5));
      // what is left after TFT and BETRAYER is shared among the rest: the first of them get a whole share each, the last what remains
      const rest = POP - tft - betrayer;
      const others = names.filter((n) => n !== "TFT" && n !== "BETRAYER");
      const each = Math.floor(rest / others.length);
      const other = new Map(others.map((n, i) => [n, i === others.length - 1 ? rest - each * (others.length - 1) : each]));
      const counts = names.map((n) => (n === "TFT" ? tft : n === "BETRAYER" ? betrayer : other.get(n)));
      const eats = (n) => n === "BETRAYER" || n === "PREDATOR";
      const strategies = counts.map((count, k) => ({
        count,
        fitness: count ? 200 + 30 * k + seed : null,
        deaths: 1,
        kills: eats(names[k]) ? 2 : 0,
        betrayals: names[k] === "BETRAYER" ? 1 : 0,
        giftsGiven: names[k] === "PREDATOR" ? 0 : 30 + 10 * k,
        giftsRepaid: 10,
        ejects: names[k] === "PREDATOR" ? 0 : 30,
        foodIncome: count * 300,
        giftIncome: count * (k === 1 ? 20 : names[k] === "PREDATOR" ? 0 : 100),
        killIncome: eats(names[k]) ? 100 : 0,
      }));
      store.recordGeneration(ids.get(`${g}|${l}|${seed}`), gen, { strategies, partnerships: partnerships(l), separations: 5, ms: 1 }, [0]);
    }
  }
  return { store, id };
}

const options = { bootstrapResamples: 300, bandResamples: 100 };

export function makeSummary(storeOptions) {
  const { store } = makeStore(storeOptions);
  return wire(sweepSummary(store, "demo", options));
}

export function makeDetail(g, l, storeOptions) {
  const { store } = makeStore(storeOptions);
  return wire(cellDetail(store, "demo", g, l === "never" ? Infinity : l, options));
}

/**
 * A copy of a summary in which each cell has the w and M that `measured(killerGain, meanPartnership)` gives ({ w, mass }), and the
 * threshold and margin that follow from them, so that everything a cell says about its theory agrees.
 */
export function withMeasured(summary, measured) {
  const copy = structuredClone(summary);
  const { benefit, cost } = copy.sweep.rules;
  for (const cell of copy.cells) {
    const { w, mass } = measured(cell.killerGain, cell.meanPartnership);
    const needed = threshold({ benefit, cost, killerGain: cell.killerGain, partnerMass: mass });
    cell.theory = { ...cell.theory, w: { ...cell.theory.w, value: w }, partnerMass: mass, threshold: needed, margin: { ...cell.theory.margin, value: w - needed } };
  }
  return copy;
}
