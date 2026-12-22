#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "@arena/shared";
import { LabStore } from "./store.js";
import { cellSummaries, metricsOf, sweepContext, sweepOverview } from "./summary.js";
import { defaultWorkers, gitInfo, openSweep, planSweep, startSweep } from "./sweep.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_DB = path.join(ROOT, "data", "lab.sqlite");

const USAGE = `Usage: node experiments/src/cli.js <command> [options]

  run <preset>   play a sweep (${Object.keys(CONFIG.lab.presets).join(", ")}); run it again to continue one that was stopped
  status         list the sweeps in the database and how far each has got
  report         print the numbers of a sweep, cell by cell
  presets        show what each preset is

Options
  --db FILE              the results database (default data/lab.sqlite)
  --name NAME            the sweep's name (default: the preset's); needed when --seeds, --generations or --cells change the preset
  --workers N            worker processes (default: one per hardware thread, ${defaultWorkers()} here)
  --seeds N              replace the preset's number of seeds
  --generations N        replace the preset's number of generations
  --cells all|corners    replace the preset's cells
  --allow-commit-change  continue a sweep that another commit started
  --sweep NAME           (report) which sweep; the only one, or the latest, if omitted
  --format table|csv|json  (report)
`;

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (key === "allow-commit-change" || key === "help") options[key] = true;
      else {
        if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) throw new Error(`--${key} needs a value`);
        options[key] = argv[++i];
      }
    } else positional.push(a);
  }
  return { positional, options };
}

function whole(options, key) {
  if (options[key] === undefined) return undefined;
  const n = Number(options[key]);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${key} must be a whole number of at least 1, not "${options[key]}"`);
  return n;
}

const fmt = (x, digits = 3) => (x === null || x === undefined || Number.isNaN(x) ? "-" : Number.isFinite(x) ? x.toFixed(digits) : String(x));
const span = (m, digits = 3) => (m.value === null ? "-" : m.lo === null ? `${fmt(m.value, digits)}` : `${fmt(m.value, digits)} [${fmt(m.lo, digits)}, ${fmt(m.hi, digits)}]`);
const clock = (seconds) => {
  if (seconds === null || !Number.isFinite(seconds)) return "?";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : m > 0 ? `${m}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
};

function table(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  return rows.map((r) => r.map((cell, c) => String(cell).padEnd(widths[c])).join("  ").trimEnd()).join("\n");
}

function chooseSweep(store, name) {
  const sweeps = store.listSweeps();
  if (sweeps.length === 0) throw new Error(`there are no sweeps in ${store.file}`);
  if (name) {
    const found = sweeps.find((s) => s.name === name);
    if (!found) throw new Error(`no sweep called "${name}" in ${store.file} (there are: ${sweeps.map((s) => s.name).join(", ")})`);
    return found;
  }
  return sweeps.at(-1);
}

// ---- commands ----------------------------------------------------------------------------------------

const staleOf = (config) => ({ staleMs: config.lab.runner.staleSeconds * 1000 });

async function run(args, io, config) {
  const preset = args.positional[1];
  if (!preset) throw new Error(`run needs a preset: ${Object.keys(config.lab.presets).join(", ")}`);
  const { options } = args;
  const seeds = whole(options, "seeds");
  const generations = whole(options, "generations");
  const cells = options.cells;
  const workers = whole(options, "workers") ?? defaultWorkers();
  const changed = seeds !== undefined || generations !== undefined || cells !== undefined;
  if (changed && !options.name) throw new Error("--seeds, --generations and --cells change the preset, so the sweep needs a name of its own: add --name");
  const plan = planSweep(config, { preset, name: options.name, seeds, generations, cells });
  const store = new LabStore(options.db ?? DEFAULT_DB);
  try {
    const git = gitInfo();
    const { id, created, warnings } = openSweep(store, plan, git, { allowCommitChange: options["allow-commit-change"] === true });
    for (const w of warnings) io.err(`warning: ${w}`);
    const total = plan.cells.length * plan.seeds.length;
    io.out(
      `${created ? "sweep" : "continuing sweep"} "${plan.name}": ${plan.cells.length} cells x ${plan.seeds.length} seeds = ${total} runs of ${plan.generations} generations ` +
        `(${total * plan.generations} generations), ${workers} workers, commit ${git.commit.slice(0, 10)}${git.dirty ? " (uncommitted changes)" : ""}, database ${store.file}`,
    );

    let last = 0;
    const job = startSweep(store, id, {
      workers,
      runner: config.lab.runner,
      log: (level, message) => io.err(`${level}: ${message}`),
      onProgress: (p) => {
        const now = Date.now();
        if (now - last < io.progressEveryMs) return;
        last = now;
        const overview = sweepOverview(store, store.sweepById(id), now, staleOf(config)).progress;
        io.out(
          `  ${p.generations}/${p.generationsPlanned} generations, ${p.runsComplete}/${p.runs} runs complete` +
            (overview.rate ? `, ${fmt(overview.rate, 2)} generations/s, about ${clock(overview.etaSeconds)} left` : ""),
        );
      },
    });
    const onSignal = () => {
      io.err("stopping after the generations in progress; run the same command again to continue");
      job.stop();
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    const result = await job.finished;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    io.out(`${result.stopped ? "stopped" : "finished"}: ${result.complete}/${result.runs} runs complete, ${result.errors} errors`);
    return result.errors > 0 ? 1 : result.stopped ? 130 : 0;
  } finally {
    store.close();
  }
}

function status(args, io, config) {
  const store = new LabStore(args.options.db ?? DEFAULT_DB, { readOnly: true });
  try {
    const sweeps = store.listSweeps();
    if (sweeps.length === 0) {
      io.out(`there are no sweeps in ${store.file}`);
      return 0;
    }
    const rows = [["name", "preset", "runs", "generations", "state", "commit", "seeds", "cells"]];
    for (const s of sweeps) {
      const o = sweepOverview(store, s, Date.now(), staleOf(config));
      const p = o.progress;
      const cells = new Set(store.runs(s.id).map((r) => r.cell)).size;
      rows.push([s.name, s.preset, `${p.runsComplete}/${p.runs}`, `${p.generations}/${p.generationsPlanned}`, p.running ? `running${p.etaSeconds ? `, ${clock(p.etaSeconds)} left` : ""}` : "idle", `${s.git_commit.slice(0, 10)}${s.git_dirty ? "*" : ""}`, o.seeds, cells]);
    }
    io.out(table(rows));
    return 0;
  } finally {
    store.close();
  }
}

function report(args, io, config) {
  const store = new LabStore(args.options.db ?? DEFAULT_DB, { readOnly: true });
  try {
    const sweep = chooseSweep(store, args.options.sweep);
    const cells = cellSummaries(store, sweep.id);
    const ctx = sweepContext(sweep);
    const metrics = metricsOf(ctx);
    const format = args.options.format ?? "table";
    if (format === "json") {
      io.out(JSON.stringify({ sweep: sweepOverview(store, sweep, Date.now(), staleOf(config)), cells }, null, 2));
    } else if (format === "csv") {
      const header = [
        "sweep", "kill_gain", "mean_partnership_s", "runs_complete", "runs_planned", "generations_stored", "generations_planned",
        ...metrics.flatMap((m) => [m.id, `${m.id}_lo`, `${m.id}_hi`]),
        "w", "w_lo", "w_hi", "continuations", "terminations", "censored", "mean_mass", "threshold", "w_minus_threshold",
        "partnerships", "ended_separation", "ended_betrayal", "ended_third_party", "ended_inactivity", "ended_generation_end",
        "mean_partnership_s", "mean_exchanges", "measured_mean_between_separations_s",
      ];
      const cell = (x) => (x === null || x === undefined ? "" : String(x));
      const lines = [header.join(",")];
      for (const c of cells) {
        lines.push(
          [
            sweep.name, c.killerGain, c.meanPartnership, c.progress.complete, c.progress.runs, c.progress.generations, c.progress.planned,
            ...metrics.flatMap((m) => [c.metrics[m.id].value, c.metrics[m.id].lo, c.metrics[m.id].hi]),
            c.w.value, c.w.lo, c.w.hi, c.w.continuations, c.w.terminations, c.w.censored, c.meanMass, c.threshold, c.margin,
            c.partnerships.total, c.partnerships.ended.separation, c.partnerships.ended.betrayal, c.partnerships.ended.third_party,
            c.partnerships.ended.inactivity, c.partnerships.ended.generation_end, c.partnerships.meanSeconds, c.partnerships.meanExchanges,
            c.partnerships.measuredMeanBetweenSeparations,
          ]
            .map(cell)
            .join(","),
        );
      }
      io.out(lines.join("\n"));
    } else {
      const reciprocator = ctx.strategies[ctx.reciprocator];
      const id = `share:${reciprocator}`;
      const rows = [["killer gain", "mean partnership (s)", "seeds", `${reciprocator} share, mean [95% CI over seeds]`, "w [95% CI]", "mean mass", "threshold", "w - threshold"]];
      for (const c of cells) {
        rows.push([
          c.killerGain,
          c.meanPartnership,
          `${c.seeds}/${c.progress.runs}${c.complete ? "" : " (incomplete)"}`,
          span(c.metrics[id]),
          span({ value: c.w.value, lo: c.w.lo, hi: c.w.hi }),
          fmt(c.meanMass, 1),
          fmt(c.threshold),
          fmt(c.margin),
        ]);
      }
      io.out(`sweep "${sweep.name}": ${ctx.generations} generations per run, share measured over the last ${ctx.window.generations} (generations ${ctx.window.start}-${ctx.generations - 1})`);
      io.out(`neutral baseline: ${fmt(ctx.baseline)} (every strategy equally common); the interval is a ${ctx.stats.confidence * 100}% percentile bootstrap over seeds`);
      io.out(table(rows));
    }
    return 0;
  } finally {
    store.close();
  }
}

function presets(io, config) {
  const rows = [["preset", "cells", "seeds", "generations", "generations in all"]];
  for (const [name, p] of Object.entries(config.lab.presets)) {
    const plan = planSweep(config, { preset: name });
    rows.push([name, `${plan.cells.length} (${p.cells})`, p.seeds, p.generations, plan.cells.length * p.seeds * p.generations]);
  }
  io.out(table(rows));
  return 0;
}

export async function main(argv, io = { out: console.log, err: console.error, progressEveryMs: process.stdout.isTTY ? 5000 : 30000 }, config = CONFIG) {
  try {
    const args = parseArgs(argv);
    const command = args.positional[0];
    if (!command || args.options.help) {
      io.out(USAGE);
      return command ? 0 : 1;
    }
    if (command === "run") return await run(args, io, config);
    if (command === "status") return status(args, io, config);
    if (command === "report") return report(args, io, config);
    if (command === "presets") return presets(io, config);
    io.err(`unknown command "${command}"\n\n${USAGE}`);
    return 1;
  } catch (e) {
    io.err(`error: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
