// The thread that reads the lab's results for the dashboard (see lab.js). It opens the results file read-only for
// each request and closes it again, so a sweep that is writing to the file, or a file that is replaced, never leaves
// it holding something stale. It answers { id, ok: true, result } or { id, ok: false, status, message }.

import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { cellDetail, listSweeps, progress, sweepSummary } from "@arena/experiments/aggregate";
import { LabStore } from "@arena/experiments/store";

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// What a reader of the page can be told about a file that cannot be read. The path and the details stay in the log.
function describeProblem(e) {
  const text = String(e?.message ?? e);
  if (/older version/.test(text)) return "The results file was made by an older version of the lab. Run `npm run lab -- sweep` on it once (a sweep that is already finished does nothing) to bring it up to date.";
  if (/newer version/.test(text)) return "The results file was made by a newer version of the lab than this server.";
  return "The results file could not be read.";
}

/** The open store, or what to say instead: { gone } with nothing to read yet, { problem } with a file that cannot be read. */
function open() {
  if (!fs.existsSync(workerData.dbPath)) return { gone: true };
  let store;
  try {
    store = new LabStore(workerData.dbPath, { readonly: true });
  } catch (e) {
    parentPort.postMessage({ log: { level: "warn", message: `cannot read the lab results: ${e?.message ?? e}` } });
    return { problem: describeProblem(e) };
  }
  if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sweeps'").get()) {
    store.close();
    return { gone: true }; // a file with nothing in it yet
  }
  return { store };
}

function withStore(fn, whenNone) {
  const opened = open();
  if (!opened.store) return whenNone(opened);
  try {
    return fn(opened.store);
  } finally {
    opened.store.close();
  }
}

const none = () => ({ available: false });
const nothingThere = () => {
  throw new Refused(404, "There are no results to show yet.");
};

const OPS = {
  sweeps: () =>
    withStore(
      (store) => ({ available: true, sweeps: listSweeps(store) }),
      (o) => (o.problem ? { available: false, problem: o.problem } : none()),
    ),
  summary: ({ ref }) =>
    withStore((store) => {
      const summary = sweepSummary(store, ref);
      if (!summary) throw new Refused(404, "There is no sweep with that name or number.");
      return summary;
    }, nothingThere),
  progress: ({ ref }) =>
    withStore((store) => {
      const sweep = store.findSweep(ref);
      if (!sweep) throw new Refused(404, "There is no sweep with that name or number.");
      return progress(store, sweep.id);
    }, nothingThere),
  cell: ({ ref, killerGain, meanPartnership }) =>
    withStore((store) => {
      const detail = cellDetail(store, ref, killerGain, meanPartnership);
      if (!detail) throw new Refused(404, "That sweep has no such cell.");
      return detail;
    }, nothingThere),
};

parentPort.on("message", ({ id, op, args }) => {
  try {
    parentPort.postMessage({ id, ok: true, result: OPS[op](args ?? {}) });
  } catch (e) {
    if (!(e instanceof Refused)) parentPort.postMessage({ log: { level: "error", message: `lab ${op}: ${e?.stack ?? e}` } });
    parentPort.postMessage({ id, ok: false, status: e instanceof Refused ? e.status : 500, message: e instanceof Refused ? e.message : "The results could not be read." });
  }
});
