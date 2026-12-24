// From stored generations to what a reader looks at: a summary of every cell of a sweep, and the detail of one.
// The command line and the dashboard's server both call this module, so a number means the same in both.
//
// Seeds are the unit of replication. Within a seed the generations are a time series, so every interval here comes
// from resampling seeds, never generations. A cell's headline numbers use only the seeds that have finished
// all their generations; the charts of a cell's history also show the ones still running.

import { EXPERIMENT } from "@arena/shared";
import { END_REASONS } from "./metrics.js";
import { settingsOf } from "./settings.js";
import { bootstrapMean, bootstrapStatistic, mean, rngFor } from "./stats.js";
import { addSums, continuationFrom, margin, sumRows, threshold } from "./theory.js";

const num = (v) => (typeof v === "bigint" ? Number(v) : v);

/** What each headline metric is, as the dashboard labels it. Every metric of a cell is the mean over the tail generations of a run. */
export const METRICS = {
  tftShare: { label: "TFT share", unit: "share of the population", scale: [0, 1] },
  betrayerShare: { label: "BETRAYER share", unit: "share of the population", scale: [0, 1] },
  giftRate: { label: "Gift rate", unit: "gifts delivered per player per minute", scale: null },
  betrayalRate: { label: "Betrayal rate", unit: "betrayals per player per minute", scale: null },
  meanFitness: { label: "Mean fitness", unit: "time-averaged mass per player", scale: null },
};

/** The generations that make up the tail: the last tailFraction of a run, at least one. */
export function tailLength(generations, tailFraction = EXPERIMENT.stats.tailFraction) {
  return Math.max(1, Math.ceil(tailFraction * generations));
}

const ph = (n) => Array.from({ length: n }, () => "?").join(", ");

// ---- sweeps ----------------------------------------------------------------------------------------

function describe(row, { full = false } = {}) {
  const c = row.config;
  return {
    id: num(row.id),
    name: row.name,
    preset: row.preset,
    createdAt: row.created_at,
    gitCommit: row.git_commit,
    gitDirty: row.git_dirty === null ? null : Boolean(num(row.git_dirty)),
    configHash: row.config_hash,
    axes: c.axes,
    seeds: c.seeds,
    generations: c.generations,
    strategies: c.experiment.strategies.map((s) => s.name),
    population: c.experiment.population,
    generationSeconds: c.experiment.generationSeconds,
    timeoutSeconds: c.experiment.timeoutSeconds,
    mutationRate: c.experiment.mutationRate,
    settings: settingsOf(c),
    rules: { benefit: c.engine.eject.giftBenefit, cost: c.engine.eject.giftCost },
    ...(full ? { config: c } : {}),
  };
}

/** A sweep by name or id, or null. With `full`, it carries the whole config it was run with. */
export function getSweep(store, ref, options) {
  const row = store.findSweep(ref);
  return row ? describe(row, options) : null;
}

export function listSweeps(store, options) {
  return store
    .prepare("SELECT id FROM sweeps ORDER BY id DESC")
    .all()
    .map((r) => {
      const sweep = getSweep(store, num(r.id));
      return { ...sweep, progress: progress(store, sweep.id, options) };
    });
}

/**
 * How far a sweep has got, and how fast it is going: generations stored in the last rateWindowSeconds give a rate, and the
 * rate the time left. A sweep that has stored nothing for activeSeconds is not running, so it has no rate.
 */
export function progress(store, sweepId, { now = new Date(), live = EXPERIMENT.live } = {}) {
  const t = store
    .prepare(
      `SELECT COUNT(*) AS runs, COALESCE(SUM(completed >= generations), 0) AS done, COALESCE(SUM(completed > 0 AND completed < generations), 0) AS partial,
              COALESCE(SUM(completed), 0) AS gens, COALESCE(SUM(generations), 0) AS total, MAX(updated_at) AS last
       FROM runs WHERE sweep_id = ?`,
    )
    .get(sweepId);
  const last = t.last ?? null;
  const since = new Date(now.getTime() - live.rateWindowSeconds * 1000).toISOString();
  const recent = store
    // INDEXED BY: only the generations of the last few minutes are looked at, however many have been stored in all
    .prepare("SELECT COUNT(*) AS n, MIN(stored_at) AS first FROM generations INDEXED BY generations_by_time WHERE stored_at >= ? AND run_id IN (SELECT id FROM runs WHERE sweep_id = ?)")
    .get(since, sweepId);
  const idle = last ? (now.getTime() - new Date(last).getTime()) / 1000 : Infinity;
  const active = idle < live.activeSeconds;
  const window = recent.first ? Math.max(1, (now.getTime() - new Date(recent.first).getTime()) / 1000) : null;
  const rate = active && window !== null ? num(recent.n) / window : null; // generations per second
  const remaining = num(t.total) - num(t.gens);
  return {
    runs: num(t.runs),
    runsDone: num(t.done),
    runsStarted: num(t.done) + num(t.partial),
    generationsDone: num(t.gens),
    generationsTotal: num(t.total),
    complete: num(t.runs) > 0 && num(t.done) === num(t.runs),
    active,
    lastStoredAt: last,
    generationsPerMinute: rate === null ? null : rate * 60,
    secondsRemaining: rate !== null && rate > 0 && remaining > 0 ? remaining / rate : null,
  };
}

// ---- the tail of each run ----------------------------------------------------------------------------

// Per finished run: each metric averaged over the run's last `tail` generations, and `shares`, the same for every strategy's share
// of the population (in the order of the sweep's strategies).
function tailRuns(store, sweep, tail) {
  const K = sweep.strategies.length;
  const tft = sweep.strategies.indexOf("TFT");
  const betrayer = sweep.strategies.indexOf("BETRAYER");
  const minutes = sweep.generationSeconds / 60;
  // a column of players for each strategy: k counts from 0 to the number of strategies of the sweep, and is never input
  const counts = sweep.strategies.map((_, k) => `SUM(CASE WHEN s.strategy = ${k} THEN s.count ELSE 0 END) AS c${k}`).join(", ");
  const rows = store
    .prepare(
      `SELECT r.id AS run, r.killer_gain AS g, r.mean_partnership AS l, r.seed AS seed,
              SUM(s.count) AS pop, ${counts},
              SUM(s.gifts_given) AS gifts, SUM(s.betrayals) AS betrayals,
              SUM(s.count * COALESCE(s.fitness, 0)) AS mass
       FROM strategy_stats s JOIN runs r ON r.id = s.run_id
       WHERE r.sweep_id = ? AND r.completed >= r.generations AND s.generation >= r.generations - ?
       GROUP BY r.id, s.generation ORDER BY r.id, s.generation`,
    )
    .all(sweep.id, tail);
  const runs = new Map();
  for (const row of rows) {
    const id = num(row.run);
    let r = runs.get(id);
    if (!r) runs.set(id, (r = { run: id, killerGain: row.g, meanPartnership: row.l, seed: num(row.seed), n: 0, shares: new Array(K).fill(0), giftRate: 0, betrayalRate: 0, meanFitness: 0 }));
    const pop = num(row.pop);
    r.n++;
    for (let k = 0; k < K; k++) r.shares[k] += num(row[`c${k}`]) / pop;
    r.giftRate += num(row.gifts) / (pop * minutes);
    r.betrayalRate += num(row.betrayals) / (pop * minutes);
    r.meanFitness += num(row.mass) / pop;
  }
  for (const r of runs.values()) {
    for (const key of ["giftRate", "betrayalRate", "meanFitness"]) r[key] /= r.n;
    r.shares = r.shares.map((x) => x / r.n);
    r.tftShare = tft < 0 ? null : r.shares[tft];
    r.betrayerShare = betrayer < 0 ? null : r.shares[betrayer];
  }
  return [...runs.values()];
}

/**
 * Every finished seed of every cell of a sweep on its own: { sweep, tail, runs }, each run with its cell, its seed and `shares`, each
 * strategy's share of the population averaged over the tail. null if there is no such sweep.
 */
export function seedOutcomes(store, sweepRef, { tailFraction = EXPERIMENT.stats.tailFraction } = {}) {
  const sweep = getSweep(store, sweepRef);
  if (!sweep) return null;
  const tail = tailLength(sweep.generations, tailFraction);
  return { sweep, tail, runs: tailRuns(store, sweep, tail).sort((a, b) => a.seed - b.seed) };
}

// The headline shares keep the generator they have always had, so that a strategy's share and the metric of the same name are the same numbers.
const SHARE_GENERATORS = { TFT: "tftShare", BETRAYER: "betrayerShare" };

// Per finished run (of a sweep, or of the given runs): the partnership rows, summed over all its generations, in the shape theory.js wants.
function partnershipRows(store, sweepId, runIds = null) {
  const rows = (
    runIds === null
      ? store
          .prepare(
            `SELECT p.run_id AS run, p.reason, p.betrayer, p.n, p.duration, p.exchanges, p.mass, p.mass_n AS massN
             FROM run_partnerships p JOIN runs r ON r.id = p.run_id WHERE r.sweep_id = ? AND r.completed >= r.generations`,
          )
          .all(sweepId)
      : runIds.length === 0
        ? []
        : store.db
            .prepare(`SELECT run_id AS run, reason, betrayer, n, duration, exchanges, mass, mass_n AS massN FROM run_partnerships WHERE run_id IN (${ph(runIds.length)})`)
            .all(...runIds)
  );
  const byRun = new Map();
  for (const row of rows) {
    const list = byRun.get(num(row.run)) ?? [];
    list.push({ reason: row.reason, betrayer: num(row.betrayer), n: num(row.n), durSum: row.duration, exchSum: num(row.exchanges), massSum: row.mass, massN: num(row.massN) });
    byRun.set(num(row.run), list);
  }
  return byRun;
}

const cellKey = (sweep, g, l) => `${sweep.configHash}|${g}|${l}`;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The theory's numbers for the seeds of one cell: w, M, the threshold, and w less the threshold, each with its interval where it has one. */
function theoryFor(sweep, killerGain, meanPartnership, perSeedRows, options) {
  const rules = { benefit: sweep.rules.benefit, cost: sweep.rules.cost, killerGain };
  const key = cellKey(sweep, killerGain, meanPartnership);
  const resample = (name) => ({ resamples: options.bootstrapResamples, confidence: options.confidence, minSeeds: options.minBootstrapSeeds, rng: rngFor(`${key}|${name}`) });
  const seeds = perSeedRows.map(sumRows);
  const pooled = continuationFrom(addSums(seeds));
  const needed = threshold({ ...rules, partnerMass: pooled.partnerMass });
  return {
    w: bootstrapStatistic(seeds, (sample) => continuationFrom(addSums(sample)).w, resample("w")),
    partnerMass: pooled.partnerMass,
    threshold: needed,
    margin: bootstrapStatistic(seeds, (sample) => margin(continuationFrom(addSums(sample)), rules), resample("margin")),
    partnerships: pooled.partnerships,
    continuations: pooled.continuations,
    endings: pooled.endings,
  };
}

/**
 * Every cell of a sweep: how many of its seeds are planned, started and finished, and, from the finished ones, each headline
 * metric (mean over seeds, with a bootstrap interval over seeds, or the range of the seeds where there are too few), the share each strategy
 * has over the tail in the same way (`tailShares`, by strategy name) and the theory's w, M and threshold.
 * Reciprocity survival is the `tftShare` metric: the mean TFT share over the last tailFraction of the generations.
 */
export function sweepSummary(store, sweepRef, options = {}) {
  const sweep = getSweep(store, sweepRef, { full: true });
  if (!sweep) return null;
  const opts = { ...EXPERIMENT.stats, ...options };
  const tail = tailLength(sweep.generations, opts.tailFraction);
  const finished = tailRuns(store, sweep, tail);
  const partnerships = partnershipRows(store, sweep.id);

  const counts = new Map(
    store
      .prepare(
        `SELECT killer_gain AS g, mean_partnership AS l, COUNT(*) AS planned, COALESCE(SUM(completed >= generations), 0) AS done,
                COALESCE(SUM(completed > 0), 0) AS started, COALESCE(SUM(completed), 0) AS gens, COALESCE(SUM(generations), 0) AS total
         FROM runs WHERE sweep_id = ? GROUP BY killer_gain, mean_partnership`,
      )
      .all(sweep.id)
      .map((r) => [`${r.g}|${r.l}`, r]),
  );

  const cells = [];
  for (const meanPartnership of sweep.axes.meanPartnershipSeconds) {
    for (const killerGain of sweep.axes.killerGain) {
      const c = counts.get(`${killerGain}|${meanPartnership}`);
      const seeds = finished.filter((r) => r.killerGain === killerGain && r.meanPartnership === meanPartnership).sort((a, b) => a.seed - b.seed);
      const metrics = {};
      for (const metric of Object.keys(METRICS)) {
        const values = seeds.map((r) => r[metric]).filter((v) => v !== null);
        metrics[metric] = bootstrapMean(values, { resamples: opts.bootstrapResamples, confidence: opts.confidence, minSeeds: opts.minBootstrapSeeds, rng: rngFor(`${cellKey(sweep, killerGain, meanPartnership)}|${metric}`) });
      }
      // every strategy's share of the population over the tail, with the same kind of interval: this is what the grid of strategy shares shows
      const tailShares = {};
      sweep.strategies.forEach((name, k) => {
        const values = seeds.map((r) => r.shares[k]);
        tailShares[name] = bootstrapMean(values, { resamples: opts.bootstrapResamples, confidence: opts.confidence, minSeeds: opts.minBootstrapSeeds, rng: rngFor(`${cellKey(sweep, killerGain, meanPartnership)}|${SHARE_GENERATORS[name] ?? `share|${name}`}`) });
      });
      const rows = seeds.map((r) => partnerships.get(r.run) ?? []);
      cells.push({
        killerGain,
        meanPartnership,
        seedsPlanned: c ? num(c.planned) : 0,
        seedsStarted: c ? num(c.started) : 0,
        seedsDone: seeds.length,
        generationsDone: c ? num(c.gens) : 0,
        generationsPlanned: c ? num(c.total) : 0,
        complete: c ? num(c.done) === num(c.planned) && num(c.planned) > 0 : false,
        metrics,
        tailShares,
        theory: seeds.length > 0 ? theoryFor(sweep, killerGain, meanPartnership, rows, opts) : null,
      });
    }
  }
  return {
    sweep,
    progress: progress(store, sweep.id, options),
    baseline: 1 / sweep.strategies.length,
    tailGenerations: tail,
    stats: { tailFraction: opts.tailFraction, confidence: opts.confidence, resamples: opts.bootstrapResamples, minBootstrapSeeds: opts.minBootstrapSeeds },
    boundary: { gainStep: opts.boundaryGainStep, rowSteps: opts.boundaryRowSteps }, // how fine the dashboard looks for the predicted boundary
    metrics: METRICS,
    cells,
  };
}

// ---- one cell ---------------------------------------------------------------------------------------

/**
 * Everything the cell view shows: the share of each strategy over the generations (mean and interval over seeds, and each
 * seed on its own), how partnerships ended, how long they lasted against the configured length, and where income came from.
 */
export function cellDetail(store, sweepRef, killerGain, meanPartnership, options = {}) {
  const sweep = getSweep(store, sweepRef);
  if (!sweep) return null;
  const opts = { ...EXPERIMENT.stats, ...options };
  const runs = store
    .prepare("SELECT id, seed, completed, generations FROM runs WHERE sweep_id = ? AND killer_gain = ? AND mean_partnership = ? ORDER BY seed")
    .all(sweep.id, killerGain, meanPartnership)
    .map((r) => ({ id: num(r.id), seed: num(r.seed), completed: num(r.completed), generations: num(r.generations) }));
  if (runs.length === 0) return null;
  const finished = runs.filter((r) => r.completed >= r.generations);
  const key = cellKey(sweep, killerGain, meanPartnership);
  const resample = (name, n = opts.bootstrapResamples) => ({ resamples: n, confidence: opts.confidence, minSeeds: opts.minBootstrapSeeds, rng: rngFor(`${key}|${name}`) });
  const minutes = sweep.generationSeconds / 60;
  const K = sweep.strategies.length;

  // Strategy shares and income, generation by generation, for every run that has stored anything.
  const stats = store
    .prepare(
      `SELECT run_id AS run, generation, strategy, count, food_income AS food, gift_income AS gift, kill_income AS kill
       FROM strategy_stats WHERE run_id IN (${ph(runs.length)}) ORDER BY run_id, generation, strategy`,
    )
    .all(...runs.map((r) => r.id));
  const perRun = new Map(runs.map((r) => [r.id, []]));
  for (const row of stats) {
    const g = num(row.generation);
    const list = perRun.get(num(row.run));
    const entry = (list[g] ??= { counts: new Array(K).fill(0), food: 0, gift: 0, kill: 0 });
    entry.counts[num(row.strategy)] = num(row.count);
    entry.food += row.food;
    entry.gift += row.gift;
    entry.kill += row.kill;
  }

  const bands = (label, valueOf) => {
    const longest = Math.max(...runs.map((r) => perRun.get(r.id).length));
    const series = [];
    for (let g = 0; g < longest; g++) {
      const values = [];
      for (const r of runs) {
        const e = perRun.get(r.id)[g];
        if (e) values.push(valueOf(e));
      }
      const b = bootstrapMean(values.filter((v) => v !== null), resample(`${label}|${g}`, opts.bandResamples));
      series.push({ generation: g, ...(b ?? { mean: null, lo: null, hi: null, n: 0, kind: null }) });
    }
    return series;
  };

  const population = sweep.population;
  const shares = sweep.strategies.map((name, k) => ({
    name,
    series: bands(`share${k}`, (e) => e.counts[k] / population),
    perSeed: runs.map((r) => ({ seed: r.seed, values: perRun.get(r.id).map((e) => (e ? e.counts[k] / population : null)) })),
  }));
  const giftShare = bands("giftShare", (e) => {
    const total = e.food + e.gift + e.kill;
    return total > 0 ? e.gift / total : null;
  });

  // How partnerships ended, from the seeds that finished.
  const rowsByRun = partnershipRows(store, sweep.id, finished.map((r) => r.id));
  const perSeedRows = finished.map((r) => rowsByRun.get(r.id) ?? []);
  const all = perSeedRows.flat();
  const total = all.reduce((s, p) => s + p.n, 0);
  const endings = END_REASONS.map((reason) => {
    const mine = all.filter((p) => p.reason === reason);
    const withBetrayer = mine.filter((p) => p.betrayer === 1).reduce((s, p) => s + p.n, 0);
    const n = mine.reduce((s, p) => s + p.n, 0);
    return { reason, n, share: total > 0 ? n / total : null, withBetrayer, withoutBetrayer: n - withBetrayer };
  });

  // How long they lasted: exposure (time every partnership was observed) over the number that ended, which allows for the
  // ones cut off by the end of the generation. And the same for separations alone, to compare with the control.
  const lengthOf = (rows, { onlyReason = null, noBetrayer = false } = {}) => {
    let exposure = 0;
    let ended = 0;
    for (const p of rows) {
      if (noBetrayer && p.betrayer) continue;
      exposure += p.durSum;
      if (p.reason !== "generation_end" && (onlyReason === null || p.reason === onlyReason)) ended += p.n;
    }
    return ended > 0 ? exposure / ended : null;
  };
  const lengthStat = (name, options2) => bootstrapStatistic(perSeedRows, (sample) => lengthOf(sample.flat(), options2), resample(name));
  const endedRows = all.filter((p) => p.reason !== "generation_end");
  const endedN = endedRows.reduce((s, p) => s + p.n, 0);
  const length = {
    configured: meanPartnership,
    expectedFromSeparation: meanPartnership / 2,
    measured: lengthStat("length", {}),
    measuredWithoutBetrayer: lengthStat("lengthNoBetrayer", { noBetrayer: true }),
    measuredFromSeparation: lengthStat("lengthSeparation", { onlyReason: "separation" }),
    endedMean: endedN > 0 ? endedRows.reduce((s, p) => s + p.durSum, 0) / endedN : null,
    partnerships: total,
  };

  // Where income came from, per strategy, over every generation of the seeds that finished.
  const finishedIds = new Set(finished.map((r) => r.id));
  const earned = sweep.strategies.map(() => ({ players: 0, food: 0, gift: 0, kill: 0 }));
  for (const row of stats) {
    if (!finishedIds.has(num(row.run))) continue;
    const e = earned[num(row.strategy)];
    e.players += num(row.count);
    e.food += row.food;
    e.gift += row.gift;
    e.kill += row.kill;
  }
  const income = sweep.strategies.map((name, k) => {
    const e = earned[k];
    const exposure = e.players * minutes; // player-minutes
    const all3 = e.food + e.gift + e.kill;
    return {
      name,
      playerMinutes: exposure,
      foodPerMinute: exposure > 0 ? e.food / exposure : null,
      giftPerMinute: exposure > 0 ? e.gift / exposure : null,
      killPerMinute: exposure > 0 ? e.kill / exposure : null,
      giftShare: all3 > 0 ? e.gift / all3 : null,
    };
  });

  return {
    sweep,
    cell: { killerGain, meanPartnership },
    baseline: 1 / K,
    tailGenerations: tailLength(sweep.generations, opts.tailFraction),
    stats: { tailFraction: opts.tailFraction, confidence: opts.confidence, resamples: opts.bootstrapResamples, minBootstrapSeeds: opts.minBootstrapSeeds },
    seeds: runs.map((r) => ({ seed: r.seed, completed: r.completed, generations: r.generations, done: r.completed >= r.generations })),
    shares,
    giftShare,
    endings,
    length,
    income,
    theory: finished.length ? theoryFor(sweep, killerGain, meanPartnership, perSeedRows, opts) : null,
  };
}
