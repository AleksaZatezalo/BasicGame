// A child process that plays one run: one seed in one cell, from the generation it is at to the last.
// It never touches the database. After each generation it sends the parent what happened and the labels
// of the next generation, and the parent stores both in one transaction.
//
//   parent -> worker   { runId, seed, generations, completed, labels, config: { engine, experiment } }
//   worker -> parent   { type: "generation", runId, generation, strategies, partnerships, separations, ms, next }
//                      { type: "done", runId } or { type: "error", runId, message, stack }

import { evolve, strategiesFromArray } from "./evolution.js";
import { GenerationRecorder } from "./metrics.js";

/** Play a run. `emit` receives each generation's message. Used by the worker, and directly by the tests and the benchmark. */
export function playRun({ runId, seed, generations, completed, labels, config }, emit) {
  const { engine } = config;
  const experiment = { ...config.experiment, strategies: strategiesFromArray(config.experiment.strategies) };
  const strategies = Object.entries(experiment.strategies);
  let startedAt = 0;
  evolve({
    seed,
    generations,
    engineConfig: engine,
    experiment,
    labels,
    startGeneration: completed,
    makeObserver: () => {
      startedAt = performance.now(); // bookkeeping only: how long a generation took is stored, and never read back into a simulation
      return new GenerationRecorder({ strategies, timeoutSeconds: experiment.timeoutSeconds, tickRate: engine.tickRate });
    },
    onGeneration: ({ generation, labels: played, fitness, next, observer }) => {
      const result = observer.result();
      const sums = new Array(strategies.length).fill(0);
      played.forEach((label, i) => {
        sums[label] += fitness[i];
      });
      emit({
        type: "generation",
        runId,
        generation,
        strategies: result.strategies.map((s, k) => ({ ...s, fitness: s.count > 0 ? sums[k] / s.count : null })),
        partnerships: result.partnerships,
        separations: result.separations,
        ms: performance.now() - startedAt,
        next,
      });
    },
  });
}

if (process.send) {
  // Without a parent there is nothing to listen for, and a worker whose parent has gone must not carry on alone.
  process.on("disconnect", () => process.exit(1));
  process.on("message", (job) => {
    try {
      playRun(job, (message) => process.send(message));
      process.send({ type: "done", runId: job.runId }, () => process.exit(0));
    } catch (e) {
      process.send({ type: "error", runId: job.runId, message: String(e?.message ?? e), stack: String(e?.stack ?? "") }, () => process.exit(1));
    }
  });
}
