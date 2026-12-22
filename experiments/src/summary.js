import { CONFIG } from "@arena/shared";
import { decode } from "./codec.js";
import { CAUSES } from "./partnerships.js";
import { bootstrapContinuation, bootstrapMean, bootstrapSeries, continuation, margin, neutralShare, threshold, windowStart } from "./stats.js";

// What a sweep found, summarised from the database: one entry for each cell of the map. Everything is read from the
// sweep's own stored configuration (the gift's cost and benefit, how many generations count, how the bootstrap runs), not
// from whatever the config says now, so that a report of a sweep is the same whenever and wherever it is made.

/** The parts of a sweep's configuration that the summaries need. */
export function sweepContext(sweep) {
  const plan = decode(sweep.config);
  const { config } = plan;
  const { lab } = config;
  const start = windowStart(sweep.generations, lab.stats.survivalWindow);
  return {
    sweep,
    cells: plan.cells,
    strategies: sweep.strategies,
    population: sweep.population,
    generations: sweep.generations,
    window: { start, generations: sweep.generations - start },
    stats: { resamples: lab.stats.bootstrapResamples, confidence: lab.stats.confidence, seed: lab.stats.seed },
    benefit: config.giftBenefit,
    cost: config.giftCost,
    tickRate: config.tickRate,
    generationSeconds: lab.generationSeconds,
    reciprocator: sweep.strategies.indexOf(lab.roles.reciprocator),
    betrayer: sweep.strategies.indexOf(lab.roles.betrayer),
    baseline: neutralShare(sweep.strategies.length),
    minute: 60, // seconds
  };
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const ratio = (num, den) => (den > 0 ? num / den : null);

/**
 * The measures that the map can show. Each is computed for one run from its totals over the last generations (see
 * windowStart), and then summarised across the runs (seeds) of a cell.
 */
export function metricsOf(ctx) {
  const { strategies, population } = ctx;
  const shares = strategies.map((name, i) => ({
    id: `share:${name}`,
    label: `${name} share`,
    unit: "share of the population",
    scale: [0, 1],
    baseline: ctx.baseline, // what a share is when every strategy has the same
    of: (a) => ratio(a.count[i], population * a.generations),
  }));
  const income = (a) => a.food + a.gift + a.own + a.kill;
  return [
    ...shares,
    { id: "gift_rate", label: "Gift rate", unit: "gifts given per player-minute", scale: null, of: (a) => ratio(a.given * ctx.minute, a.aliveSeconds) },
    { id: "betrayal_rate", label: "Betrayal rate", unit: "partners eaten per player-minute", scale: null, of: (a) => ratio(a.betrayals * ctx.minute, a.aliveSeconds) },
    { id: "mean_fitness", label: "Mean fitness", unit: "mass, averaged over a generation", scale: null, of: (a) => ratio(a.fitnessTotal, population * a.generations) },
    { id: "gift_income_share", label: "Gift income share", unit: "share of all mass gained", scale: [0, 1], of: (a) => ratio(a.gift, income(a)) },
  ];
}

const only = (cell) => (cell === undefined ? ["", []] : ["AND r.cell = ?", [cell]]);

/** Each complete run's totals over the window of generations that counts. */
function windowTotals(store, ctx, cell) {
  const k = ctx.strategies.length;
  const [filter, args] = only(cell);
  const rows = store.all(
    `SELECT r.id AS run, r.cell AS cell, r.seed AS seed, sg.strategy AS strategy, COUNT(*) AS generations,
            SUM(sg.count) AS count, SUM(COALESCE(sg.fitness, 0) * sg.count) AS fitness_total, SUM(sg.given) AS given,
            SUM(sg.betrayals) AS betrayals, SUM(sg.alive_seconds) AS alive_seconds, SUM(sg.income_food) AS food,
            SUM(sg.income_gift) AS gift, SUM(sg.income_own) AS own, SUM(sg.income_kill) AS kill
     FROM runs r JOIN strategy_generations sg ON sg.run_id = r.id
     WHERE r.sweep_id = ? AND r.status = 'complete' AND sg.generation >= ? ${filter}
     GROUP BY r.id, sg.strategy`,
    ctx.sweep.id,
    ctx.window.start,
    ...args,
  );
  const runs = new Map();
  for (const row of rows) {
    let run = runs.get(row.run);
    if (!run) {
      run = { run: row.run, cell: row.cell, seed: row.seed, generations: row.generations, count: new Array(k).fill(0), fitnessTotal: 0, given: 0, betrayals: 0, aliveSeconds: 0, food: 0, gift: 0, own: 0, kill: 0 };
      runs.set(row.run, run);
    }
    run.count[row.strategy] = row.count;
    run.fitnessTotal += row.fitness_total;
    run.given += row.given;
    run.betrayals += row.betrayals;
    run.aliveSeconds += row.alive_seconds;
    run.food += row.food;
    run.gift += row.gift;
    run.own += row.own;
    run.kill += row.kill;
  }
  return [...runs.values()];
}

/** What w and the partnerships are made of, for each run: sums over all the generations stored. */
function partnershipTotals(store, sweepId, cell) {
  const [filter, args] = only(cell);
  return store.all(
    `SELECT r.id AS run, r.cell AS cell, COUNT(*) AS generations, SUM(g.w_continuations) AS continuations, SUM(g.w_terminations) AS terminations,
            SUM(g.w_censored) AS censored, SUM(g.w_mass_sum) AS mass_sum, SUM(g.w_mass_n) AS mass_n, SUM(g.separations) AS separations,
            SUM(g.ended_separation) AS separation, SUM(g.ended_betrayal) AS betrayal, SUM(g.ended_third_party) AS third_party,
            SUM(g.ended_inactivity) AS inactivity, SUM(g.ended_generation_end) AS generation_end, SUM(g.partnership_ticks) AS ticks,
            SUM(g.exchanges) AS exchanges
     FROM runs r JOIN generations g ON g.run_id = r.id
     WHERE r.sweep_id = ? ${filter}
     GROUP BY r.id`,
    sweepId,
    ...args,
  );
}

function aliveSeconds(store, sweepId, cell) {
  const [filter, args] = only(cell);
  return new Map(
    store
      .all(`SELECT r.id AS run, SUM(sg.alive_seconds) AS seconds FROM runs r JOIN strategy_generations sg ON sg.run_id = r.id WHERE r.sweep_id = ? ${filter} GROUP BY r.id`, sweepId, ...args)
      .map((r) => [r.run, r.seconds]),
  );
}

const SUMS = ["continuations", "terminations", "censored", "mass_sum", "mass_n", "separations", "separation", "betrayal", "third_party", "inactivity", "generation_end", "ticks", "exchanges", "generations", "alive_seconds"];

function addUp(runs) {
  const total = Object.fromEntries(SUMS.map((key) => [key, 0]));
  for (const run of runs) for (const key of SUMS) total[key] += run[key] ?? 0;
  return total;
}

/**
 * One entry per cell of the sweep, in the order of the plan (or only the cell `{cell}` asks for):
 *   progress      runs and generations stored, out of those planned; the cell is `complete` when every run is
 *   metrics       for each measure: its mean over the complete runs (seeds) with a bootstrap interval across seeds
 *   w, meanMass, threshold, margin   the prediction, from every generation that is stored (see stats.js)
 *   partnerships  how they ended, how long they lasted, and what the separation clock measured
 */
export function cellSummaries(store, sweepId, { cell: wanted } = {}) {
  const sweep = store.sweepById(sweepId);
  if (!sweep) return null;
  const ctx = sweepContext(sweep);
  const metrics = metricsOf(ctx);
  const runsByCell = new Map();
  for (const run of windowTotals(store, ctx, wanted)) (runsByCell.get(run.cell) ?? runsByCell.set(run.cell, []).get(run.cell)).push(run);

  const alive = aliveSeconds(store, sweepId, wanted);
  const totalsByCell = new Map();
  for (const run of partnershipTotals(store, sweepId, wanted)) {
    (totalsByCell.get(run.cell) ?? totalsByCell.set(run.cell, []).get(run.cell)).push({ ...run, alive_seconds: alive.get(run.run) ?? 0 });
  }

  const [filter, args] = only(wanted);
  const progress = new Map(
    store
      .all(
        `SELECT r.cell AS cell, COUNT(*) AS runs, SUM(status = 'complete') AS complete, SUM(status = 'running') AS running, SUM(status = 'error') AS errors,
                SUM(done) AS generations, SUM(generations) AS planned
         FROM runs r WHERE r.sweep_id = ? ${filter} GROUP BY r.cell`,
        sweepId,
        ...args,
      )
      .map((p) => [p.cell, p]),
  );

  const summaries = ctx.cells.map(([killerGain, meanPartnership], cell) => {
    if (wanted !== undefined && cell !== wanted) return null;
    const p = progress.get(cell) ?? { runs: 0, complete: 0, running: 0, errors: 0, generations: 0, planned: 0 };
    const complete = runsByCell.get(cell) ?? [];
    const measured = {};
    for (const m of metrics) {
      const values = complete.map((run) => m.of(run)).filter((v) => v !== null);
      measured[m.id] = bootstrapMean(values, ctx.stats);
    }

    const runs = totalsByCell.get(cell) ?? [];
    const pool = addUp(runs);
    const w = continuation({ continuations: pool.continuations, terminations: pool.terminations });
    const wBoot = bootstrapContinuation(runs, ctx.stats);
    const meanMass = ratio(pool.mass_sum, pool.mass_n);
    const limit = meanMass === null ? null : threshold({ benefit: ctx.benefit, cost: ctx.cost, killerGain, meanMass });
    const total = pool.separation + pool.betrayal + pool.third_party + pool.inactivity + pool.generation_end;

    return {
      cell,
      killerGain,
      meanPartnership,
      progress: { runs: p.runs, complete: p.complete, running: p.running, errors: p.errors, generations: p.generations, planned: p.planned },
      complete: p.runs > 0 && p.complete === p.runs,
      seeds: complete.length,
      metrics: measured,
      w: { value: w, lo: wBoot.lo, hi: wBoot.hi, continuations: pool.continuations, terminations: pool.terminations, censored: pool.censored },
      meanMass,
      threshold: limit,
      margin: margin(w, limit),
      partnerships: {
        total,
        ended: Object.fromEntries(CAUSES.map((name) => [name, pool[name]])),
        meanSeconds: ratio(pool.ticks, total * ctx.tickRate),
        meanExchanges: ratio(pool.exchanges, total),
        separationsPerPlayerMinute: ratio(pool.separations * ctx.minute, pool.alive_seconds),
        measuredMeanBetweenSeparations: pool.separations > 0 ? pool.alive_seconds / pool.separations : null,
      },
    };
  });
  return wanted === undefined ? summaries : summaries.filter(Boolean);
}

/**
 * Everything about one cell: its summary (see cellSummaries) and, generation by generation, how the runs went. Each
 * series has the mean across the runs with its bootstrap band, and the runs themselves (`runs`, in the order of
 * `seedList`); a run that is still being played is as long as it has got.
 *   sharesOver                     each strategy's share of the population
 *   giftIncomeShareOver            the share of all mass gained that came from gifts
 *   partnershipSecondsOver         how long a partnership lasted, from the first exchange until it ended (any way)
 *   secondsBetweenSeparationsOver  the player-seconds lived for each separation: what the separation clock measured,
 *                                  to compare with `configured.meanPartnership`
 *   income                         mass gained per player per generation from each source, over the window
 */
export function cellDetail(store, sweepId, cell) {
  const sweep = store.sweepById(sweepId);
  if (!sweep) return null;
  const ctx = sweepContext(sweep);
  const [summary] = cellSummaries(store, sweepId, { cell });
  if (!summary) return null;
  const k = ctx.strategies.length;

  const runs = store.all("SELECT id, seed, done, status FROM runs WHERE sweep_id = ? AND cell = ? ORDER BY seed", sweepId, cell);
  const index = new Map(runs.map((r, i) => [r.id, i]));
  const blank = () => runs.map(() => []);
  const shares = Array.from({ length: k }, blank);
  const gift = blank();
  const length = blank();
  const between = blank();
  const aliveIn = new Map(); // run:generation -> player-seconds lived

  const rows = store.all(
    `SELECT sg.run_id AS run, sg.generation AS generation, sg.strategy AS strategy, sg.count AS count, sg.alive_seconds AS alive,
            sg.income_food AS food, sg.income_gift AS gift, sg.income_own AS own, sg.income_kill AS kill
     FROM strategy_generations sg JOIN runs r ON r.id = sg.run_id
     WHERE r.sweep_id = ? AND r.cell = ? ORDER BY sg.run_id, sg.generation, sg.strategy`,
    sweepId,
    cell,
  );
  const income = Array.from({ length: k }, () => ({ food: 0, gift: 0, own: 0, kill: 0, count: 0 }));
  const perGeneration = new Map(); // run:generation -> income of the population
  for (const row of rows) {
    const i = index.get(row.run);
    shares[row.strategy][i][row.generation] = row.count / ctx.population;
    const key = `${row.run}:${row.generation}`;
    const total = perGeneration.get(key) ?? { run: i, generation: row.generation, gift: 0, all: 0 };
    aliveIn.set(key, (aliveIn.get(key) ?? 0) + row.alive);
    total.gift += row.gift;
    total.all += row.food + row.gift + row.own + row.kill;
    perGeneration.set(key, total);
    if (row.generation >= ctx.window.start) {
      const sums = income[row.strategy];
      sums.food += row.food;
      sums.gift += row.gift;
      sums.own += row.own;
      sums.kill += row.kill;
      sums.count += row.count;
    }
  }
  for (const t of perGeneration.values()) gift[t.run][t.generation] = t.all > 0 ? t.gift / t.all : null;

  const generations = store.all(
    `SELECT g.run_id AS run, g.generation AS generation, g.partnership_ticks AS ticks, g.separations AS separations,
            g.ended_separation + g.ended_betrayal + g.ended_third_party + g.ended_inactivity + g.ended_generation_end AS total
     FROM generations g JOIN runs r ON r.id = g.run_id WHERE r.sweep_id = ? AND r.cell = ? ORDER BY g.run_id, g.generation`,
    sweepId,
    cell,
  );
  for (const g of generations) {
    const i = index.get(g.run);
    length[i][g.generation] = g.total > 0 ? g.ticks / g.total / ctx.tickRate : null;
    between[i][g.generation] = g.separations > 0 ? (aliveIn.get(`${g.run}:${g.generation}`) ?? 0) / g.separations : null;
  }

  const band = (series) => ({ ...bootstrapSeries(series, ctx.stats), runs: series });
  return {
    ...summary,
    configured: { meanPartnership: summary.meanPartnership, pairSeparation: summary.meanPartnership / 2 },
    generations: ctx.generations,
    window: ctx.window,
    baseline: ctx.baseline,
    strategies: ctx.strategies,
    seedList: runs.map((r) => r.seed),
    runStatus: runs.map((r) => ({ seed: r.seed, done: r.done, status: r.status })),
    sharesOver: ctx.strategies.map((name, i) => ({ strategy: name, ...band(shares[i]) })),
    giftIncomeShareOver: band(gift),
    partnershipSecondsOver: band(length),
    secondsBetweenSeparationsOver: band(between),
    income: ctx.strategies.map((name, i) => {
      const n = income[i].count;
      const per = (x) => (n > 0 ? x / n : null);
      return { strategy: name, players: n, food: per(income[i].food), gift: per(income[i].gift), own: per(income[i].own), kill: per(income[i].kill) };
    }),
  };
}

/** The sweep as a whole: what it is and how far it has got. */
export function sweepOverview(store, sweep, now = Date.now(), { staleMs = CONFIG.lab.runner.staleSeconds * 1000 } = {}) {
  const ctx = sweepContext(sweep);
  const progress = store.progress(sweep.id);
  const sessionSeconds = progress.sessionMs === null ? 0 : Math.max(0, ((progress.heartbeatMs ?? now) - progress.sessionMs) / 1000);
  const done = progress.generations - progress.sessionBase;
  const rate = sessionSeconds > 0 && done > 0 ? done / sessionSeconds : null; // generations per second, this session
  const remaining = progress.generationsPlanned - progress.generations;
  return {
    id: sweep.id,
    name: sweep.name,
    preset: sweep.preset,
    createdMs: sweep.created_ms,
    gitCommit: sweep.git_commit,
    gitDirty: sweep.git_dirty,
    configHash: sweep.config_hash,
    strategies: sweep.strategies,
    killGains: sweep.kill_gains,
    meanPartnerships: sweep.mean_partnerships,
    seeds: sweep.seeds.length,
    generations: sweep.generations,
    population: sweep.population,
    generationSeconds: ctx.generationSeconds,
    window: ctx.window,
    baseline: ctx.baseline,
    roles: { reciprocator: ctx.reciprocator, betrayer: ctx.betrayer },
    gift: { benefit: ctx.benefit, cost: ctx.cost },
    progress: {
      ...progress,
      running: progress.state === "running" && progress.heartbeatMs !== null && now - progress.heartbeatMs < staleMs,
      rate,
      etaSeconds: rate && remaining > 0 ? remaining / rate : null,
    },
  };
}
