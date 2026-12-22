import test from "node:test";
import assert from "node:assert/strict";
import { LabStore } from "@arena/experiments/store";
import { LabError, LabReader } from "../src/lab-reader.js";
import { GENERATIONS, makeLab, record } from "./lab-fixture.js";

// A clock for the reader that says that everything it works out takes `cost` milliseconds: it is read twice for each.
function stopwatch(cost) {
  let reads = 0;
  let at = 0;
  return { clock: () => (reads++ % 2 === 0 ? at : (at += cost)), worked: () => Math.floor(reads / 2) };
}

const NOW = 1_000_000;

// The other process: it plays the two runs of the first cell that are not played, and says that it is there.
function storeMore(lab, now) {
  const writer = new LabStore(lab.dbPath);
  for (const run of writer.runs(lab.id).filter((r) => r.cell === 0 && r.done === 0)) for (let g = 0; g < GENERATIONS; g++) writer.saveGeneration(run.id, g, record({ counts: [2, 2, 3, 1] }));
  writer.heartbeat(lab.id, now);
  return writer;
}

// ...and one generation more of a run of another cell.
function storeOne(writer, cell) {
  const run = writer.runs(writer.listSweeps()[0].id).find((r) => r.cell === cell && r.done < GENERATIONS);
  writer.saveGeneration(run.id, run.done, record());
}

test("what is worked out is kept for as long as the sweep has stored nothing new, however long that is", () => {
  const lab = makeLab();
  const watch = stopwatch(50);
  const reader = new LabReader({ dbPath: lab.dbPath, staleMs: 10_000, maxDutyCycle: 0.2, clock: watch.clock });
  try {
    const first = reader.sweep(lab.id, NOW);
    assert.equal(watch.worked(), 1);
    for (const later of [NOW + 1, NOW + 60_000, NOW + 86_400_000]) {
      const again = reader.sweep(lab.id, later);
      assert.equal(watch.worked(), 1, "not worked out again");
      assert.deepEqual(again.cells, first.cells);
      assert.equal(again.computedAt, NOW, "and it says when it was");
    }
    reader.cell(lab.id, 0, NOW);
    reader.cell(lab.id, 0, NOW + 5);
    assert.equal(watch.worked(), 2, "a cell is worked out once, too");
  } finally {
    reader.close();
    lab.clean();
  }
});

test("a sweep that is being worked on is worked out again no sooner than its cost allows, and one that is not, at once", () => {
  const lab = makeLab({ upTo: (run) => (run.seed === 1 ? GENERATIONS : 0) });
  const watch = stopwatch(100); // so, at most a fifth of the time: no sooner than 500 ms after the last time
  const reader = new LabReader({ dbPath: lab.dbPath, staleMs: 10_000, maxDutyCycle: 0.2, clock: watch.clock });
  let writer = null;
  try {
    lab.store.beginSession(lab.id, { workers: 2, now: NOW, staleMs: 10_000 });
    const first = reader.sweep(lab.id, NOW);
    assert.equal(first.sweep.progress.running, true);
    assert.equal(first.cells[0].seeds, 1);
    assert.equal(first.computedAt, NOW);

    writer = storeMore(lab, NOW + 100);
    const soon = reader.sweep(lab.id, NOW + 499);
    assert.equal(watch.worked(), 1, "too soon");
    assert.equal(soon.cells[0].seeds, 1, "the cells are the ones from a moment ago...");
    assert.equal(soon.computedAt, NOW, "...and it says so");
    assert.ok(soon.sweep.progress.generations > first.sweep.progress.generations, "but how far the sweep has got is always the latest");

    const due = reader.sweep(lab.id, NOW + 500);
    assert.equal(watch.worked(), 2);
    assert.equal(due.cells[0].seeds, 3, "the new runs are in");
    assert.equal(due.computedAt, NOW + 500);

    // more is stored, and then the sweep stops: nothing holds the numbers back any more
    storeOne(writer, 1);
    writer.endSession(lab.id, NOW + 510);
    const stopped = reader.sweep(lab.id, NOW + 511);
    assert.equal(stopped.sweep.progress.running, false);
    assert.equal(watch.worked(), 3, "worked out at once");
    assert.equal(stopped.computedAt, NOW + 511);
    assert.equal(stopped.sweep.progress.generations, due.sweep.progress.generations + 1);

    // a sweep that died without saying so is held back only until it has not been heard from for staleMs
    lab.store.beginSession(lab.id, { workers: 2, now: NOW + 600, staleMs: 10_000 });
    storeOne(writer, 1);
    const live = reader.sweep(lab.id, NOW + 700);
    assert.equal(watch.worked(), 3, "running again, and too soon");
    const dead = reader.sweep(lab.id, NOW + 600 + 10_000);
    assert.equal(dead.sweep.progress.running, false, "nobody has heard from it");
    assert.equal(watch.worked(), 4);
    assert.equal(dead.sweep.progress.generations, live.sweep.progress.generations, "nothing new was stored");
    assert.equal(live.cells[1].progress.generations, stopped.cells[1].progress.generations, "the cells of a moment ago were kept...");
    assert.equal(dead.cells[1].progress.generations, stopped.cells[1].progress.generations + 1, "...and are the ones that are there now");
    assert.deepEqual(dead.cells, reader.sweep(lab.id, NOW + 700_000).cells);
    assert.equal(watch.worked(), 4, "and they stay");
  } finally {
    writer?.close();
    reader.close();
    lab.clean();
  }
});

test("a cell in detail is held back in the same way, by what it costs to work out", () => {
  const lab = makeLab({ upTo: (run) => (run.seed === 1 ? GENERATIONS : 0) });
  const watch = stopwatch(1000); // a second: no sooner than five seconds after the last time
  const reader = new LabReader({ dbPath: lab.dbPath, staleMs: 10_000, maxDutyCycle: 0.2, clock: watch.clock });
  let writer = null;
  try {
    lab.store.beginSession(lab.id, { workers: 2, now: NOW, staleMs: 10_000 });
    const first = reader.cell(lab.id, 0, NOW);
    assert.equal(first.detail.seeds, 1);
    writer = storeMore(lab, NOW + 100);
    assert.equal(reader.cell(lab.id, 0, NOW + 4999).detail.seeds, 1, "too soon");
    assert.equal(watch.worked(), 1);
    const due = reader.cell(lab.id, 0, NOW + 5000);
    assert.equal(due.detail.seeds, 3);
    assert.equal(due.computedAt, NOW + 5000);
    // another cell has its own
    assert.equal(reader.cell(lab.id, 1, NOW + 5001).computedAt, NOW + 5001);
    assert.equal(watch.worked(), 3);
  } finally {
    writer?.close();
    reader.close();
    lab.clean();
  }
});

test("with no limit on how much of its time it may spend, a sweep that is being worked on is worked out at every change", () => {
  const lab = makeLab({ upTo: (run) => (run.seed === 1 ? GENERATIONS : 0) });
  const watch = stopwatch(1000);
  const reader = new LabReader({ dbPath: lab.dbPath, staleMs: 10_000, maxDutyCycle: 1, clock: watch.clock });
  let writer = null;
  try {
    lab.store.beginSession(lab.id, { workers: 2, now: NOW, staleMs: 10_000 });
    reader.sweep(lab.id, NOW);
    writer = storeMore(lab, NOW + 1);
    assert.equal(reader.sweep(lab.id, NOW + 1000).cells[0].seeds, 3, "a second after, which is what it cost");
    assert.equal(watch.worked(), 2);
  } finally {
    writer?.close();
    reader.close();
    lab.clean();
  }
});

test("what is not there is an error that says so, with the status that goes with it", () => {
  const lab = makeLab();
  const reader = new LabReader({ dbPath: lab.dbPath, staleMs: 10_000 });
  try {
    const status = (fn) => {
      try {
        fn();
      } catch (e) {
        assert.ok(e instanceof LabError, String(e));
        return e.status;
      }
      return null;
    };
    assert.equal(status(() => reader.sweep(999, NOW)), 404);
    assert.equal(status(() => reader.sweep("one", NOW)), 404);
    assert.equal(status(() => reader.sweep("0", NOW)), 404);
    assert.equal(status(() => reader.progress(999, NOW)), 404);
    assert.equal(status(() => reader.cell(lab.id, 99, NOW)), 404);
    assert.equal(status(() => reader.cell(lab.id, "-1", NOW)), 404);
    assert.equal(status(() => reader.cell(999, 0, NOW)), 404);
    assert.equal(status(() => reader.sweep(lab.id, NOW)), null, "and what is there is not");
  } finally {
    reader.close();
    lab.clean();
  }
});
