#!/usr/bin/env node
// The lab's command line:  node experiments/src/cli.js <command> [options]   (or: npm run lab -- <command> [options])

import { fork } from "node:child_process";
import fs from "node:fs";
import { EXPERIMENT } from "@arena/shared";
import { listSweeps, METRICS, sweepSummary } from "./aggregate.js";
import { cellName, compareCells, compareSvg, OUTCOMES, pairedDifferences, pairsCsv, seedsCsv } from "./compare.js";
import { acquireLock, LockHeld } from "./lock.js";
import { initialLabels } from "./population.js";
import { axesText } from "./presets.js";
import { settingsText } from "./settings.js";
import { defaultDbPath, openStore } from "./store.js";
import { defaultProcs, lengthText, planSweep, runSweep, simulationPart } from "./sweep.js";

const USAGE = `Usage: lab <command> [options]

  sweep   --preset ${Object.keys(EXPERIMENT.sweep.presets).join("|")}   Run a sweep, or resume it where it stopped (same --name, same config)
          [--name NAME] [--db FILE] [--procs N] [--seeds N] [--generations N]
          [--killer-gain 0,0.5,1] [--mean-partnership 15,60,240]   (own axes instead of the preset's; "inf" = never)
          [--killing on|off] [--starting-shares ALLC=45,ALLD=45,TFT=10] [--gift-benefit 24]   (settings of the whole sweep)
  status  [--name NAME] [--db FILE]   Progress of every sweep, or of one
  report  [--name NAME] [--db FILE] [--format table|json|csv]   Each cell's results
  compare --names A,B,... --out PREFIX [--db FILE]   Cells of several sweeps seed by seed: PREFIX.svg, PREFIX-seeds.csv, PREFIX-pairs.csv
  bench   [--procs N] [--generations N]   Time a few generations in parallel and estimate how long the presets would take

The results are kept in a SQLite file of their own: --db, or $LAB_DB_PATH, or data/lab.db.
Presets: ${Object.entries(EXPERIMENT.sweep.presets)
  .map(([name, p]) => `${name} (${axesText(p.axes)}, ${p.seeds} seeds, ${p.generations} generations)`)
  .join("; ")}.
`;

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = rest[i + 1] !== undefined && !rest[i + 1].startsWith("--") ? rest[++i] : "true";
    flags[key] = value;
  }
  return { command, flags };
}

const integer = (flags, name) => {
  if (flags[name] === undefined) return null;
  const n = Number(flags[name]);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a whole number of at least 1, not ${flags[name]}`);
  return n;
};
const list = (text) => text.split(",").map((s) => (s.trim().toLowerCase() === "inf" ? Infinity : Number(s)));

// The settings of a sweep that are given, and null if none is: the rest are the defaults.
function settingsFrom(flags) {
  const settings = {};
  if (flags.killing !== undefined) {
    if (flags.killing !== "on" && flags.killing !== "off") throw new Error(`--killing must be on or off, not ${flags.killing}`);
    settings.killing = flags.killing === "on";
  }
  if (flags["gift-benefit"] !== undefined) {
    const benefit = Number(flags["gift-benefit"]);
    if (flags["gift-benefit"] === "true" || !(benefit > 0) || benefit === Infinity) throw new Error(`--gift-benefit must be a number above 0, not ${flags["gift-benefit"]}`);
    settings.giftBenefit = benefit;
  }
  if (flags["starting-shares"] !== undefined) {
    settings.startingShares = flags["starting-shares"].split(",").map((part) => {
      const [, name, share] = /^\s*(\w+)=([\d.]+)\s*$/.exec(part) ?? [];
      if (name === undefined) throw new Error(`--starting-shares must be like ALLC=45,ALLD=45,TFT=10, not ${flags["starting-shares"]}`);
      return { name, share: Number(share) };
    });
  }
  return Object.keys(settings).length > 0 ? settings : null;
}

const fmt = (x, digits = 3) => (x === null || x === undefined ? "–" : Number.isFinite(x) ? x.toFixed(digits) : String(x));
const interval = (m, digits = 3) => (m ? `${fmt(m.mean ?? m.value, digits)} [${fmt(m.lo, digits)}, ${fmt(m.hi, digits)}]` : "–");

// What the [lo, hi] of a number is: a bootstrap interval, or, from fewer seeds than EXPERIMENT.stats.minBootstrapSeeds, the range of the
// seeds themselves ("min-max"). A number from one seed has no interval.
const intervalWord = (kind, confidence) => (kind === null ? "–" : kind === "range" ? "min-max" : kind === "bootstrap" ? `${Math.round(confidence * 100)}% bootstrap interval` : kind);
const intervalsOf = (cell) => [...Object.values(cell.metrics), cell.theory?.w, cell.theory?.margin].filter((v) => v && v.n > 1 && v.lo !== null && v.hi !== null);
/** The one kind of interval a cell's numbers have ("mixed" if they ever differ), or null if it has none. */
function intervalKind(cell) {
  const kinds = new Set(intervalsOf(cell).map((v) => v.kind));
  return kinds.size === 0 ? null : kinds.size === 1 ? [...kinds][0] : "mixed";
}
/** The clause for the report's heading that says what the intervals of its cells are. */
function intervalClause(summary) {
  const kinds = new Set(summary.cells.map(intervalKind));
  const { confidence, minBootstrapSeeds: least } = summary.stats;
  const bootstrap = `a ${Math.round(confidence * 100)}% bootstrap interval over seeds`;
  const range = "the range of the seeds (min-max)";
  if (kinds.has("mixed") || (kinds.has("bootstrap") && kinds.has("range"))) return `, with ${bootstrap} where ${least} or more seeds have finished and ${range} where fewer have`;
  if (kinds.has("bootstrap")) return `, with ${bootstrap}`;
  if (kinds.has("range")) return `, with ${range}, as fewer than ${least} seeds have finished`;
  return "";
}
const duration = (seconds) => {
  if (seconds === null || !Number.isFinite(seconds)) return "–";
  if (seconds < 90) return `${seconds.toFixed(0)} s`;
  if (seconds < 5400) return `${(seconds / 60).toFixed(1)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
};

function table(rows, columns) {
  const cells = [columns.map((c) => c.head), ...rows.map((r) => columns.map((c) => String(c.get(r))))];
  const widths = columns.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  return cells.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

// ---- commands --------------------------------------------------------------------------------------

async function sweep(flags) {
  const axes =
    flags["killer-gain"] || flags["mean-partnership"]
      ? {
          killerGain: flags["killer-gain"] ? list(flags["killer-gain"]) : [...EXPERIMENT.sweep.grid.killerGain],
          meanPartnershipSeconds: flags["mean-partnership"] ? list(flags["mean-partnership"]) : [...EXPERIMENT.sweep.grid.meanPartnershipSeconds],
        }
      : null;
  const plan = planSweep({ preset: flags.preset ?? null, name: flags.name ?? flags.preset ?? null, seeds: integer(flags, "seeds"), generations: integer(flags, "generations"), axes, settings: settingsFrom(flags) });
  const procs = integer(flags, "procs") ?? defaultProcs();
  const dbPath = flags.db ?? defaultDbPath();
  // One sweep at a time on a results file, whether it was started here or from the website.
  let lock;
  try {
    lock = acquireLock(dbPath, { via: "command line", sweep: plan.name });
  } catch (e) {
    if (!(e instanceof LockHeld)) throw e;
    console.error(`error: ${e.message} If none is, delete ${e.file}.`);
    return 2;
  }
  const abort = new AbortController();
  let interrupts = 0;
  process.on("SIGINT", () => {
    if (++interrupts === 1) {
      console.log("\nstopping: each run keeps what it has stored, and the sweep can be resumed with the same command");
      abort.abort();
    } else process.exit(130);
  });
  const t0 = Date.now();
  let lastStatus = 0;
  let result;
  const store = openStore(dbPath);
  try {
    result = await runSweep({
      store,
      plan,
      procs,
      signal: abort.signal,
      log: (line) => console.log(line),
      onGenerationStored: () => {
        if (Date.now() - lastStatus < 30000) return;
        lastStatus = Date.now();
        const p = listSweeps(store).find((s) => s.name === plan.name).progress;
        console.log(`  ${p.generationsDone}/${p.generationsTotal} generations, ${p.runsDone}/${p.runs} runs done${p.secondsRemaining ? `, about ${duration(p.secondsRemaining)} to go` : ""}`);
      },
    });
  } finally {
    store.close();
    lock.release();
  }
  console.log(`${result.aborted ? "stopped" : "finished"} after ${duration((Date.now() - t0) / 1000)}: ${result.finished} runs completed in this session${result.failed.length ? `, ${result.failed.length} failed` : ""}`);
  for (const f of result.failed) console.error(`  failed: killerGain ${f.killerGain}, meanPartnership ${lengthText(f.meanPartnership)}, seed ${f.seed}: ${f.message}`);
  return result.failed.length > 0 ? 1 : result.aborted ? 130 : 0;
}

function status(flags) {
  const store = openStore(flags.db ?? defaultDbPath(), { readonly: true });
  const sweeps = listSweeps(store).filter((s) => !flags.name || s.name === flags.name);
  if (sweeps.length === 0) console.log(flags.name ? `no sweep called ${flags.name}` : "no sweeps yet");
  for (const s of sweeps) {
    const p = s.progress;
    console.log(
      `${s.name}  ${p.complete ? "complete" : p.active ? "running" : "stopped"}  ${p.runsDone}/${p.runs} runs, ${p.generationsDone}/${p.generationsTotal} generations` +
        `${p.generationsPerMinute ? `, ${p.generationsPerMinute.toFixed(1)} generations/min` : ""}${p.secondsRemaining ? `, about ${duration(p.secondsRemaining)} to go` : ""}  (commit ${s.gitCommit.slice(0, 10)}${s.gitDirty ? "+" : ""}, config ${s.configHash})`,
    );
    const summary = sweepSummary(store, s.id);
    console.log(
      table(summary.cells, [
        { head: "killerGain", get: (c) => c.killerGain },
        { head: "meanPartnership", get: (c) => c.meanPartnership },
        { head: "seeds done", get: (c) => `${c.seedsDone}/${c.seedsPlanned}` },
        { head: "started", get: (c) => c.seedsStarted },
        { head: "generations", get: (c) => `${c.generationsDone}/${c.generationsPlanned}` },
      ]),
    );
  }
  store.close();
}

function report(flags) {
  const store = openStore(flags.db ?? defaultDbPath(), { readonly: true });
  const name = flags.name ?? listSweeps(store)[0]?.name;
  const summary = name ? sweepSummary(store, name) : null;
  if (!summary) {
    console.log(name ? `no sweep called ${name}` : "no sweeps yet");
    store.close();
    return 1;
  }
  const { sweep } = summary;
  const format = flags.format ?? "table";
  const flat = (c) => ({
    killerGain: c.killerGain,
    meanPartnership: c.meanPartnership,
    seedsDone: c.seedsDone,
    seedsPlanned: c.seedsPlanned,
    interval: intervalKind(c),
    ...Object.fromEntries(Object.keys(METRICS).flatMap((m) => [[`${m}`, c.metrics[m]?.mean ?? null], [`${m}Lo`, c.metrics[m]?.lo ?? null], [`${m}Hi`, c.metrics[m]?.hi ?? null]])),
    w: c.theory?.w?.value ?? null,
    wLo: c.theory?.w?.lo ?? null,
    wHi: c.theory?.w?.hi ?? null,
    partnerMass: c.theory?.partnerMass ?? null,
    threshold: c.theory?.threshold ?? null,
    margin: c.theory?.margin?.value ?? null,
    partnerships: c.theory?.partnerships ?? null,
  });
  if (format === "json") console.log(JSON.stringify({ sweep, baseline: summary.baseline, tailGenerations: summary.tailGenerations, cells: summary.cells.map(flat) }, (k, v) => (v === Infinity ? "never" : v), 2));
  else if (format === "csv") {
    const rows = summary.cells.map(flat);
    console.log(Object.keys(rows[0]).join(","));
    for (const r of rows) console.log(Object.values(r).map((v) => (v === null ? "" : v)).join(","));
  } else {
    console.log(`${sweep.name}: ${sweep.axes.killerGain.length} x ${sweep.axes.meanPartnershipSeconds.length} cells, ${sweep.seeds} seeds, ${sweep.generations} generations, ${sweep.population} players, commit ${sweep.gitCommit.slice(0, 10)}${sweep.gitDirty ? "+" : ""}`);
    if (sweep.config.settings) console.log(`settings: ${settingsText(sweep.settings)}`);
    console.log(`reciprocity survival = mean TFT share over the last ${summary.tailGenerations} of ${sweep.generations} generations${intervalClause(summary)}; neutral baseline ${fmt(summary.baseline)}`);
    console.log(
      table(summary.cells, [
        { head: "killerGain", get: (c) => c.killerGain },
        { head: "meanPartnership", get: (c) => c.meanPartnership },
        { head: "seeds", get: (c) => `${c.seedsDone}/${c.seedsPlanned}` },
        { head: "TFT share (survival)", get: (c) => interval(c.metrics.tftShare) },
        { head: "[lo, hi] is", get: (c) => intervalWord(intervalKind(c), summary.stats.confidence) },
        { head: "BETRAYER", get: (c) => fmt(c.metrics.betrayerShare?.mean) },
        { head: "gifts/player/min", get: (c) => fmt(c.metrics.giftRate?.mean) },
        { head: "betrayals/player/min", get: (c) => fmt(c.metrics.betrayalRate?.mean, 4) },
        { head: "fitness", get: (c) => fmt(c.metrics.meanFitness?.mean, 1) },
        { head: "w", get: (c) => fmt(c.theory?.w?.value) },
        { head: "needed", get: (c) => fmt(c.theory?.threshold) },
        { head: "w - needed", get: (c) => fmt(c.theory?.margin?.value) },
      ]),
    );
  }
  store.close();
  return 0;
}

// Put the cells of several sweeps side by side, seed by seed.
function compare(flags) {
  if (!flags.names || flags.names === "true") throw new Error("compare needs --names, the sweeps to compare");
  if (!flags.out || flags.out === "true") throw new Error("compare needs --out, the start of the names of the files to write");
  const store = openStore(flags.db ?? defaultDbPath(), { readonly: true });
  let cells;
  try {
    cells = compareCells(store, flags.names.split(",").map((s) => s.trim()));
  } finally {
    store.close();
  }
  const pairs = pairedDifferences(cells);
  console.log(
    table(cells, [
      { head: "cell", get: cellName },
      { head: "seeds", get: (c) => `${c.seeds.length}/${c.seedsPlanned}` },
      ...Object.entries(OUTCOMES).flatMap(([k, { label }]) => [
        { head: label, get: (c) => interval(c.outcomes[k].summary) },
        { head: "baseline", get: (c) => fmt(c.outcomes[k].baseline) },
        { head: "no selection", get: (c) => fmt(c.outcomes[k].drift) },
      ]),
    ]),
  );
  console.log("\nfirst less second, within each seed:");
  console.log(table(pairs, [{ head: "first", get: (p) => cellName(p.a) }, { head: "second", get: (p) => cellName(p.b) }, { head: "seeds", get: (p) => p.seeds.length }, ...Object.entries(OUTCOMES).map(([k, { label }]) => ({ head: label, get: (p) => interval(p.outcomes[k].summary) }))]));
  for (const [end, text] of [[".svg", compareSvg(cells)], ["-seeds.csv", seedsCsv(cells)], ["-pairs.csv", pairsCsv(pairs)]]) {
    fs.writeFileSync(`${flags.out}${end}`, text);
    console.log(`wrote ${flags.out}${end}`);
  }
}

// Time generations in parallel, the way a sweep runs them, without storing anything.
async function bench(flags) {
  const procs = integer(flags, "procs") ?? defaultProcs();
  const generations = integer(flags, "generations") ?? 3;
  const plan = planSweep({ preset: "pilot", name: "bench" });
  const sim = simulationPart();
  const strategies = sim.strategies.map((s) => s.name);
  const cells = [...new Map(plan.runs.map((r) => [`${r.killerGain}|${r.meanPartnership}`, r])).values()];
  const workerFile = new URL("./worker.js", import.meta.url).pathname;

  const pool = (jobs) =>
    new Promise((resolve, reject) => {
      const t0 = performance.now();
      const results = jobs.map(() => []);
      let next = 0;
      let running = 0;
      let done = 0;
      const launch = () => {
        while (running < procs && next < jobs.length) {
          const index = next++;
          running++;
          const child = fork(workerFile, [], { serialization: "advanced" });
          child.on("message", (m) => {
            if (m.type === "generation") results[index].push(m.ms);
            else if (m.type === "error") reject(new Error(m.message));
            else if (m.type === "done") {
              running--;
              done++;
              if (done === jobs.length) resolve({ wall: (performance.now() - t0) / 1000, results });
              else launch();
            }
          });
          child.send({ runId: index, seed: jobs[index].seed, generations: jobs[index].generations, completed: 0, labels: jobs[index].labels, config: jobs[index].config });
        }
      };
      launch();
    });

  console.log(`timing on ${procs} processes (${generations} generations per run, ${sim.population} players, ${sim.generationSeconds} s per generation)...`);
  const runs = Array.from({ length: procs }, (_, i) => {
    const cell = cells[i % cells.length];
    return { ...cell, seed: 1 + Math.floor(i / cells.length), generations, labels: initialLabels(sim.population, strategies.length) };
  });
  const mixed = await pool(runs);
  const throughput = (procs * generations) / mixed.wall; // generations per second, all processes together
  const all = mixed.results.flat();
  console.log(`mixed populations: ${procs * generations} generations in ${mixed.wall.toFixed(1)} s: ${throughput.toFixed(2)} generations/s (${(1 / throughput).toFixed(2)} s each, all processes counted); a generation takes ${(all.reduce((a, b) => a + b, 0) / all.length / 1000).toFixed(2)} s on one process`);

  // How much the speed depends on who is in the population: a world of only one strategy, in each corner.
  const mono = [];
  for (const cell of cells) {
    for (let k = 0; k < strategies.length; k++) mono.push({ ...cell, seed: 1, generations: 1, labels: new Array(sim.population).fill(k), strategy: strategies[k] });
  }
  const bounds = await pool(mono);
  const perStrategy = strategies.map((name) => {
    const ms = mono.map((m, i) => (m.strategy === name ? bounds.results[i][0] : null)).filter((x) => x !== null);
    return { name, ms: ms.reduce((a, b) => a + b, 0) / ms.length };
  });
  console.log(`one generation of a single strategy alone, on ${procs} busy processes: ${perStrategy.map((s) => `${s.name} ${(s.ms / 1000).toFixed(2)} s`).join(", ")}`);

  const slowest = Math.max(...perStrategy.map((s) => s.ms)) / 1000;
  const fastest = Math.min(...perStrategy.map((s) => s.ms)) / 1000;
  const typical = all.reduce((a, b) => a + b, 0) / all.length / 1000;
  console.log("\nestimated wall time (generations x seconds each / processes):");
  const rows = Object.keys(EXPERIMENT.sweep.presets).map((name) => {
    const p = planSweep({ preset: name, name });
    const runsN = p.runs.length;
    const gens = runsN * p.config.generations;
    return { name, cells: runsN / p.config.seeds, seeds: p.config.seeds, generations: p.config.generations, runs: runsN, gens, estimate: gens / throughput, low: (gens * fastest) / procs, high: (gens * slowest) / procs };
  });
  console.log(
    table(rows, [
      { head: "preset", get: (r) => r.name },
      { head: "cells x seeds x generations", get: (r) => `${r.cells} x ${r.seeds} x ${r.generations}` },
      { head: "generations", get: (r) => r.gens },
      { head: "at the measured rate", get: (r) => duration(r.estimate) },
      { head: "if every generation were as fast / as slow as the extremes", get: (r) => `${duration(r.low)} to ${duration(r.high)}` },
    ]),
  );
  console.log(`(a generation measured here took ${typical.toFixed(2)} s; a sweep's speed changes as the population evolves, and these are estimates)`);
  return 0;
}

// ---- main ------------------------------------------------------------------------------------------

const { command, flags } = parseArgs(process.argv.slice(2));
try {
  let code = 0;
  if (command === "sweep") code = await sweep(flags);
  else if (command === "status") status(flags);
  else if (command === "report") code = report(flags);
  else if (command === "compare") compare(flags);
  else if (command === "bench") code = await bench(flags);
  else {
    console.log(USAGE);
    code = command === undefined || command === "help" ? 0 : 2;
  }
  process.exit(code);
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(2);
}
