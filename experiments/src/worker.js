import path from "node:path";
import { fileURLToPath } from "node:url";
import { decode } from "./codec.js";
import { evolve } from "./evolution.js";
import { collectorFor } from "./metrics.js";

/**
 * Play the generations of one run from `from` on, one at a time, and hand each one's measurements to `emit` as soon
 * as it is over. `counts` is what generation `from` starts with (null: the equal split). `stopped()` is asked between
 * generations, and `pause()` (a promise) is awaited there, so that a caller can let other work happen.
 */
export async function playRun({ config, seed, generations, from = 0, counts = null, emit, stopped = () => false, pause = async () => {} }) {
  let current = counts;
  for (let generation = from; generation < generations; generation++) {
    if (stopped()) return false;
    evolve({
      config,
      seed,
      generations: generation + 1,
      from: generation,
      counts: current,
      makeObserver: collectorFor(config),
      collect: false,
      onGeneration: (rec) => {
        current = rec.next;
        emit(generation, { ...rec.observer.summary(rec.result, rec.counts), next: rec.next });
      },
    });
    await pause();
  }
  return true;
}

// As a child process of a sweep: the parent sends {type: "run", ...} and {type: "stop"}; this sends back
// {type: "generation"} for each generation played, then {type: "done"} (or {type: "error"}).
if (process.send && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let stopping = false;
  const pause = () => new Promise((resolve) => setImmediate(resolve)); // so that a "stop" can be heard between generations

  process.on("message", async (msg) => {
    if (msg.type === "stop") {
      stopping = true;
    } else if (msg.type === "run") {
      try {
        const finished = await playRun({
          config: decode(msg.config),
          seed: msg.seed,
          generations: msg.generations,
          from: msg.from,
          counts: msg.counts,
          emit: (generation, record) => process.send({ type: "generation", runId: msg.runId, generation, record }),
          stopped: () => stopping,
          pause,
        });
        process.send({ type: "done", runId: msg.runId, finished });
      } catch (e) {
        process.send({ type: "error", runId: msg.runId, message: String(e?.stack ?? e) });
      }
    }
  });
}
