import { decode } from "./codec.js";
import { CAUSES } from "./partnerships.js";
import { bootstrap, bootstrapMean, continuation, margin, neutralShare, threshold, windowStart } from "./stats.js";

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

/** Each complete run's totals over the window of generations that counts. */
function windowTotals(store, ctx) {
  const k = ctx.strategies.length;
  const rows = store.all(
    `SELECT r.id AS run, r.cell AS cell, r.seed AS seed, sg.strategy AS strategy, COUNT(*) AS generations,
            SUM(sg.count) AS count, SUM(COALESCE(sg.fitness, 0) * sg.count) AS fitness_total, SUM(sg.given) AS given,
            SUM(sg.betrayals) AS betrayals, SUM(sg.alive_seconds) AS alive_seconds, SUM(sg.income_food) AS food,
            SUM(sg.income_gift) AS gift, SUM(sg.income_own) AS own, SUM(sg.income_kill) AS kill
     FROM runs r JOIN strategy_generations sg ON sg.run_id = r.id
     WHERE r.sweep_id = ? AND r.status = 'complete' AND sg.generation >= ?
     GROUP BY r.id, sg.strategy`,
    ctx.sweep.id,
    ctx.window.start,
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
function partnershipTotals(store, sweepId) {
  return store.all(
    `SELECT r.id AS run, r.cell AS cell, COUNT(*) AS generations, SUM(g.w_continuations) AS continuations, SUM(g.w_terminations) AS terminations,
            SUM(g.w_censored) AS censored, SUM(g.w_mass_sum) AS mass_sum, SUM(g.w_mass_n) AS mass_n, SUM(g.separations) AS separations,
            SUM(g.ended_separation) AS separation, SUM(g.ended_betrayal) AS betrayal, SUM(g.ended_third_party) AS third_party,
            SUM(g.ended_inactivity) AS inactivity, SUM(g.ended_generation_end) AS generation_end, SUM(g.partnership_ticks) AS ticks,
            SUM(g.exchanges) AS exchanges
     FROM runs r JOIN generations g ON g.run_id = r.id
     WHERE r.sweep_id = ?
     GROUP BY r.id`,
    sweepId,
  );
}

function aliveSeconds(store, sweepId) {
  return new Map(
    store
      .all("SELECT r.id AS run, SUM(sg.alive_seconds) AS seconds FROM runs r JOIN strategy_generations sg ON sg.run_id = r.id WHERE r.sweep_id = ? GROUP BY r.id", sweepId)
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
 * One entry per cell of the sweep, in the order of the plan:
 *   progress      runs and generations stored, out of those planned; the cell is `complete` when every run is
 *   metrics       for each measure: its mean over the complete runs (seeds) with a bootstrap interval across seeds
 *   w, meanMass, threshold, margin   the prediction, from every generation that is stored (see stats.js)
 *   partnerships  how they ended, how long they lasted, and what the separation clock measured
 */
export function cellSummaries(store, sweepId) {
  const sweep = store.sweepById(sweepId);
  if (!sweep) return null;
  const ctx = sweepContext(sweep);
  const metrics = metricsOf(ctx);
  const runsByCell = new Map();
  for (const run of windowTotals(store, ctx)) (runsByCell.get(run.cell) ?? runsByCell.set(run.cell, []).get(run.cell)).push(run);

  const alive = aliveSeconds(store, sweepId);
  const totalsByCell = new Map();
  for (const run of partnershipTotals(store, sweepId)) {
    (totalsByCell.get(run.cell) ?? totalsByCell.set(run.cell, []).get(run.cell)).push({ ...run, alive_seconds: alive.get(run.run) ?? 0 });
  }

  const progress = new Map(
    store
      .all(
        `SELECT cell, COUNT(*) AS runs, SUM(status = 'complete') AS complete, SUM(status = 'running') AS running, SUM(status = 'error') AS errors,
                SUM(done) AS generations, SUM(generations) AS planned
         FROM runs WHERE sweep_id = ? GROUP BY cell`,
        sweepId,
      )
      .map((p) => [p.cell, p]),
  );

  return ctx.cells.map(([killerGain, meanPartnership], cell) => {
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
    const wBoot = bootstrap(runs, (items) => continuation(addUp(items)), ctx.stats);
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
}

/** The sweep as a whole: what it is and how far it has got. */
export function sweepOverview(store, sweep, now = Date.now()) {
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
    window: ctx.window,
    baseline: ctx.baseline,
    roles: { reciprocator: ctx.reciprocator, betrayer: ctx.betrayer },
    gift: { benefit: ctx.benefit, cost: ctx.cost },
    progress: {
      ...progress,
      running: progress.state === "running" && progress.heartbeatMs !== null && now - progress.heartbeatMs < 15000,
      rate,
      etaSeconds: rate && remaining > 0 ? remaining / rate : null,
    },
  };
}
