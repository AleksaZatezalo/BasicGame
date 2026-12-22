// The population as a list of labels (an index into the strategy list), and the two steps that turn
// one generation's results into the next generation's labels: selection and mutation.
//
// Everything random here takes the generator it should use, so a generation's children are a
// function of its fitness and its seed and nothing else.

/** Equal shares of each strategy. When the population doesn't divide, the first strategies get one more. */
export function initialLabels(population, strategyCount) {
  const labels = new Array(population);
  for (let i = 0; i < population; i++) labels[i] = i % strategyCount;
  return labels.sort((a, b) => a - b);
}

/** How many of each strategy: counts[k] for label k. */
export function composition(labels, strategyCount) {
  const counts = new Array(strategyCount).fill(0);
  for (const label of labels) counts[label]++;
  return counts;
}

/**
 * The next generation: each child copies a parent drawn from this generation with probability
 * proportional to the parent's fitness (uniformly if nobody earned anything), and is then, with
 * probability mutationRate, born as a different strategy chosen uniformly among the others.
 * The population size never changes.
 */
export function nextGeneration(labels, fitness, rng, { mutationRate, strategyCount }) {
  const n = labels.length;
  const cumulative = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const f = fitness[i];
    total += f > 0 && Number.isFinite(f) ? f : 0;
    cumulative[i] = total;
  }
  const children = new Array(n);
  for (let c = 0; c < n; c++) {
    const parent = total > 0 ? pick(cumulative, rng() * total) : Math.floor(rng() * n);
    let label = labels[parent];
    if (strategyCount > 1 && rng() < mutationRate) {
      const other = Math.floor(rng() * (strategyCount - 1));
      label = other >= label ? other + 1 : other;
    }
    children[c] = label;
  }
  return children;
}

// The first index whose cumulative fitness exceeds x: a binary search, so zero-fitness parents are never picked.
function pick(cumulative, x) {
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] > x) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
