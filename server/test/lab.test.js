// The dashboard's read-only API for the experiment's results.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EXPERIMENT } from "@arena/shared";
import { cellDetail, listSweeps, sweepSummary } from "@arena/experiments/aggregate";
import { LabStore } from "@arena/experiments/store";
import { createLab } from "../src/lab.js";
import { HttpError } from "../src/http-error.js";
import { GENERATIONS, makeLabFile, makeOldLabFile, storeGeneration } from "./labfixture.js";
import { startTestServer, until } from "./helpers.js";

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "arena-lab-"));
// What the API turns the aggregate's answer into on the way: Infinity, which JSON cannot hold, becomes "never".
const wire = (value) => JSON.parse(JSON.stringify(value, (k, v) => (v === Infinity ? "never" : v)));

// A bare app with the lab's routes on it, so that these tests need neither the sandbox nor the arena.
async function serve(options) {
  const lab = createLab(options);
  const app = express();
  app.use("/api/lab", lab.router);
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (url) => {
    const res = await fetch(base + url);
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return {
    lab,
    get,
    async close() {
      lab.stop();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

async function withLab(fn, { make = true, fileOptions = {}, options = {} } = {}) {
  const dir = tempDir();
  const file = path.join(dir, "lab.db");
  if (make) makeLabFile(file, fileOptions);
  const s = await serve({ dbPath: file, ...options });
  try {
    return await fn({ ...s, file, dir });
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("with no results file there is nothing to show, and the page is told how to follow a sweep once there is", async () => {
  await withLab(
    async ({ get }) => {
      const list = await get("/api/lab/sweeps");
      assert.equal(list.status, 200);
      assert.equal(list.data.available, false);
      assert.equal(list.data.sweeps, undefined);
      assert.deepEqual(list.data.live, EXPERIMENT.live);
      for (const url of ["/api/lab/sweeps/1", "/api/lab/sweeps/1/progress", "/api/lab/sweeps/1/cell?killerGain=0&meanPartnership=15"]) {
        const r = await get(url);
        assert.equal(r.status, 404, url);
        assert.match(r.data.error, /no results/i);
      }
    },
    { make: false },
  );
});

test("a server started without a results file at all answers the same", async () => {
  const s = await serve({ dbPath: null });
  try {
    assert.equal((await s.get("/api/lab/sweeps")).data.available, false);
    assert.equal((await s.get("/api/lab/sweeps/1")).status, 404);
  } finally {
    await s.close();
  }
});

test("a file with nothing in it yet is the same as no file", async () => {
  await withLab(async ({ get, file }) => {
    new DatabaseSync(file).close();
    assert.equal((await get("/api/lab/sweeps")).data.available, false);
  }, { make: false });
});

test("the sweeps are listed with how far each has got, as the aggregate module reports them", async () => {
  await withLab(async ({ get, file }) => {
    const { data } = await get("/api/lab/sweeps");
    assert.equal(data.available, true);
    assert.equal(data.sweeps.length, 1);
    const [sweep] = data.sweeps;
    assert.deepEqual([sweep.name, sweep.seeds, sweep.generations, sweep.strategies, sweep.population], ["demo", 3, GENERATIONS, ["ALLC", "ALLD", "TFT", "BETRAYER"], 100]);
    assert.deepEqual(sweep.axes, { killerGain: [0, 1], meanPartnershipSeconds: [15, "never"] }, "a partnership that never ends is the word never");
    assert.equal(sweep.progress.runs, 12);
    assert.equal(sweep.progress.runsDone, 8);
    assert.equal(sweep.progress.generationsDone, 8 * GENERATIONS + 4 * 2);
    assert.equal(sweep.progress.complete, false);
    const store = new LabStore(file, { readonly: true });
    assert.deepEqual(wire(data.sweeps), wire(listSweeps(store)).map((s) => ({ ...s, progress: { ...s.progress, active: sweep.progress.active, generationsPerMinute: sweep.progress.generationsPerMinute, secondsRemaining: sweep.progress.secondsRemaining } })));
    store.close();
  });
});

test("a sweep's summary is the aggregate module's, found by number or by name", async () => {
  await withLab(async ({ get, file }) => {
    const store = new LabStore(file, { readonly: true });
    const expected = wire(sweepSummary(store, 1));
    store.close();
    const byId = await get("/api/lab/sweeps/1");
    const byName = await get("/api/lab/sweeps/demo");
    assert.equal(byId.status, 200);
    const strip = (x) => ({ ...x, progress: undefined });
    assert.deepEqual(strip(byId.data), strip(expected));
    assert.deepEqual(strip(byName.data), strip(expected));
    assert.equal(byId.data.cells.length, 4);
    assert.deepEqual(byId.data.cells.map((c) => [c.killerGain, c.meanPartnership]), [[0, 15], [1, 15], [0, "never"], [1, "never"]]);
    assert.equal(byId.data.baseline, 0.25);
    assert.deepEqual(Object.keys(byId.data.metrics), ["tftShare", "betrayerShare", "giftRate", "betrayalRate", "meanFitness"]);
    assert.equal(byId.data.sweep.config.axes.meanPartnershipSeconds[1], "never", "and so is the config it carries");
    assert.deepEqual(byId.data.stats, { tailFraction: 0.25, confidence: 0.95, resamples: 2000, minBootstrapSeeds: 5 });
    const unfinished = byId.data.cells.every((c) => c.seedsDone === 2 && c.seedsPlanned === 3 && c.seedsStarted === 3 && c.complete === false);
    assert.ok(unfinished, "cells say how many seeds they have and that they are not complete");
    assert.equal(byId.data.cells[0].metrics.tftShare.n, 2);
    assert.equal(byId.data.cells[0].metrics.tftShare.kind, "range", "two seeds: the range of the seeds, which the page calls min-max");
    const shares = byId.data.cells[0].tailShares;
    assert.deepEqual(Object.keys(shares), ["ALLC", "ALLD", "TFT", "BETRAYER"], "every strategy's share, by name, in the order of the sweep's strategies");
    assert.deepEqual(shares.TFT, byId.data.cells[0].metrics.tftShare, "TFT's is the metric of that name");
    assert.ok(Math.abs(Object.values(shares).reduce((sum, x) => sum + x.mean, 0) - 1) < 1e-9, "and together they are the whole population");
    assert.ok(Object.values(shares).every((x) => x.n === 2 && x.kind === "range"));
  });
});

test("progress is cheap and separate", async () => {
  await withLab(async ({ get, file }) => {
    const r = await get("/api/lab/sweeps/demo/progress");
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.runs, r.data.runsDone, r.data.runsStarted, r.data.generationsTotal], [12, 8, 12, 48]);
    assert.deepEqual(Object.keys(r.data).sort(), ["active", "complete", "generationsDone", "generationsPerMinute", "generationsTotal", "lastStoredAt", "runs", "runsDone", "runsStarted", "secondsRemaining"]);
  });
});

test("a cell is the aggregate module's detail, and a partnership that never ends is asked for as never", async () => {
  await withLab(async ({ get, file }) => {
    const store = new LabStore(file, { readonly: true });
    const forever = wire(cellDetail(store, 1, 1, Infinity));
    const short = wire(cellDetail(store, 1, 0, 15));
    store.close();
    const a = await get("/api/lab/sweeps/1/cell?killerGain=1&meanPartnership=never");
    const b = await get("/api/lab/sweeps/demo/cell?killerGain=0&meanPartnership=15");
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.deepEqual(a.data, forever);
    assert.deepEqual(b.data, short);
    assert.equal(a.data.cell.meanPartnership, "never");
    assert.equal(a.data.length.configured, "never");
    assert.equal(a.data.shares.length, 4);
    assert.equal(a.data.shares[2].series.length, GENERATIONS);
    assert.deepEqual(a.data.endings.map((e) => e.reason), ["separation", "betrayal", "killed", "inactivity", "generation_end"]);
  });
});

test("what cannot be answered is refused in words, with the right status", async () => {
  await withLab(async ({ get }) => {
    const cell = (q) => `/api/lab/sweeps/1/cell?${q}`;
    for (const q of ["", "killerGain=0", "meanPartnership=15", "killerGain=abc&meanPartnership=15", "killerGain=-1&meanPartnership=15", "killerGain=0&meanPartnership=0", "killerGain=0&meanPartnership=-5", "killerGain=0&meanPartnership=forever", "killerGain=Infinity&meanPartnership=15"]) {
      const r = await get(cell(q));
      assert.equal(r.status, 400, q);
      assert.match(r.data.error, /killerGain|meanPartnership/);
    }
    assert.equal((await get(cell("killerGain=0.5&meanPartnership=15"))).status, 404, "a cell that is not in the grid");
    assert.match((await get(cell("killerGain=0.5&meanPartnership=15"))).data.error, /no such cell/);
    assert.equal((await get("/api/lab/sweeps/99")).status, 404);
    assert.equal((await get("/api/lab/sweeps/nothing-called-that")).status, 404);
    assert.equal((await get("/api/lab/sweeps/99/progress")).status, 404);
    assert.equal((await get("/api/lab/sweeps/99/cell?killerGain=0&meanPartnership=15")).status, 404);
    assert.equal((await get("/api/lab/sweeps/1/nothing")).status, 404);
  });
});

test("a sweep with nothing stored yet shows empty cells, not an error", async () => {
  await withLab(async ({ get }) => {
    const r = await get("/api/lab/sweeps/demo");
    assert.equal(r.status, 200);
    assert.ok(r.data.cells.every((c) => c.seedsDone === 0 && c.metrics.tftShare === null && c.theory === null));
    assert.ok(r.data.cells.every((c) => Object.keys(c.tailShares).length === 4 && Object.values(c.tailShares).every((x) => x === null)), "no share where there is no seed");
    assert.equal(r.data.progress.generationsDone, 0);
    assert.equal((await get("/api/lab/sweeps/demo/cell?killerGain=0&meanPartnership=15")).status, 200);
  }, { fileOptions: { finished: 0, partial: 0 } });
});

test("a file from an older version says so, without giving away where it is", async () => {
  await withLab(async ({ get, file }) => {
    makeOldLabFile(file);
    const db = new DatabaseSync(file);
    db.exec("PRAGMA user_version = 1"); // an old file has tables, which a reader that is not up to date cannot use
    db.close();
    const r = await get("/api/lab/sweeps");
    assert.equal(r.data.available, false);
    assert.match(r.data.problem, /older version of the lab/);
    assert.ok(!r.data.problem.includes(path.dirname(file)));
  }, { make: false });
});

test("a file that is not a database is a problem to report, not a crash", async () => {
  const logs = [];
  await withLab(
    async ({ get, file }) => {
      fs.writeFileSync(file, "this is not a database, it is a sentence of a fair length to be a bad header");
      const r = await get("/api/lab/sweeps");
      assert.equal(r.status, 200);
      assert.equal(r.data.available, false);
      assert.equal(r.data.problem, "The results file could not be read.");
      assert.ok(logs.some((l) => l.includes("cannot read the lab results")));
      fs.rmSync(file);
      assert.equal((await get("/api/lab/sweeps/1")).status, 404, "and the server is still there");
    },
    { make: false, options: { log: (level, message) => logs.push(`${level}: ${message}`) } },
  );
});

test("a results file that appears after the server started is picked up, and a sweep that is written to is followed", async () => {
  let clock = 1_000_000;
  await withLab(
    async ({ get, file }) => {
      assert.equal((await get("/api/lab/sweeps")).data.available, false);
      makeLabFile(file, { finished: 1, partial: 0 });
      clock += 10_000;
      const first = await get("/api/lab/sweeps");
      assert.equal(first.data.available, true);
      assert.equal(first.data.sweeps[0].progress.runsDone, 4);
      const store = new LabStore(file);
      const run = store.pendingRuns(1)[0];
      store.recordGeneration(run.id, 0, { strategies: [0, 1, 2, 3].map((k) => ({ count: 25, fitness: 100, deaths: 0, kills: 0, betrayals: 0, giftsGiven: 0, giftsRepaid: 0, ejects: 0, foodIncome: 0, giftIncome: 0, killIncome: 0 })), partnerships: [], separations: 0 }, [0]);
      store.close();
      clock += 10_000;
      assert.equal((await get("/api/lab/sweeps")).data.sweeps[0].progress.generationsDone, 4 * GENERATIONS + 1, "the reader sees what the writer has stored, with the writer still going");
    },
    { make: false, options: { now: () => clock } },
  );
});

test("requests for the same thing at the same moment are one query, and its answer is kept a moment", async () => {
  let clock = 5_000;
  await withLab(
    async ({ get, lab }) => {
      const same = await Promise.all(Array.from({ length: 6 }, () => get("/api/lab/sweeps/1")));
      assert.ok(same.every((r) => r.status === 200));
      assert.equal(lab.stats().queries, 1);
      await get("/api/lab/sweeps/1");
      assert.equal(lab.stats().queries, 1, "kept");
      await get("/api/lab/sweeps/1/progress");
      assert.equal(lab.stats().queries, 2, "another question is another query");
      clock += 3_000;
      await get("/api/lab/sweeps/1");
      assert.equal(lab.stats().queries, 3, "and an answer is not kept for long");
    },
    { options: { now: () => clock } },
  );
});

test("what is kept of the results is dropped when the server says that they have changed, and an answer that was on its way then is not kept", async () => {
  let clock = 5_000;
  await withLab(
    async ({ get, lab, file }) => {
      makeLabFile(file, { finished: 1, partial: 0 });
      const done = async () => (await get("/api/lab/sweeps")).data.sweeps[0].progress.generationsDone;
      const before = await done();
      storeGeneration(file);
      assert.equal(await done(), before, "kept for a moment, as for any reader: nothing has said that the file changed");
      lab.changed();
      assert.equal(await done(), before + 1, "asked again once it has been said");
      storeGeneration(file, 1);
      assert.equal(await done(), before + 1, "and that answer is kept, as any is");
      clock += 3_000;
      assert.equal(await done(), before + 2, "until it is old");
    },
    { make: false, options: { now: () => clock } },
  );

  // With a question on its way when it is said: whoever asked is answered, but that is the file as it was.
  await withLab(
    async ({ get, lab }) => {
      const n = async () => (await get("/api/lab/sweeps")).data.n;
      assert.equal(await n(), 0);
      assert.equal(await n(), 0, "kept");
      lab.changed();
      const onItsWay = get("/api/lab/sweeps");
      await until(() => lab.stats().queries === 2, { message: "the second question to be on its way" });
      lab.changed();
      assert.equal((await onItsWay).data.n, 1, "the question that was on its way is answered");
      assert.equal(await n(), 2, "but its answer is not kept for a later question: it was asked before the change");
      assert.equal(await n(), 2, "(a later answer is)");

      lab.changed();
      const early = get("/api/lab/sweeps");
      await until(() => lab.stats().queries === 4, { message: "the fourth question to be on its way" });
      lab.changed();
      const late = get("/api/lab/sweeps");
      const [a, b] = await Promise.all([early, late]);
      assert.equal(a.data.n, 3);
      assert.equal(b.data.n, 4, "and a question asked after the change does not wait on one asked before it");
      assert.equal(lab.stats().queries, 5);
    },
    { options: { workerFile: new URL("./slow-lab-worker.js", import.meta.url) } },
  );
});

test("the limiters of the app are applied in front of the routes", async () => {
  const hits = [];
  await withLab(
    async ({ get }) => {
      await get("/api/lab/sweeps");
      await get("/api/lab/sweeps/1/progress");
      await get("/api/lab/sweeps/1");
      await get("/api/lab/sweeps/1/cell?killerGain=0&meanPartnership=15");
      assert.deepEqual(hits, ["light", "light", "heavy", "heavy"], "the routes that run a real query are the heavy ones");
      const refused = await get("/api/lab/sweeps");
      assert.equal(refused.status, 429);
    },
    {
      options: {
        limits: {
          light: (req, res, next) => (hits.push("light"), hits.length > 4 ? next(new HttpError(429, "slow down")) : next()),
          heavy: (req, res, next) => (hits.push("heavy"), next()),
        },
      },
    },
  );
});

test("there are no routes that change anything", async () => {
  await withLab(async ({ dir }) => {
    // not through the bare app: through the arena's real one, which has every route
    const arena = await startTestServer({ env: { labDbPath: path.join(dir, "lab.db") } });
    try {
      for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
        const res = await fetch(`${arena.url}/api/lab/sweeps`, { method, headers: { "content-type": "application/json" }, body: method === "DELETE" ? undefined : "{}" });
        assert.equal(res.status, 404, method);
      }
      const before = fs.statSync(path.join(dir, "lab.db")).mtimeMs;
      await fetch(`${arena.url}/api/lab/sweeps/1`);
      assert.equal(fs.statSync(path.join(dir, "lab.db")).mtimeMs, before, "reading does not touch the file");
    } finally {
      await arena.close();
    }
  });
});

test("through the arena's own server: public, with the headers every API answer has, and limited", async () => {
  await withLab(async ({ dir }) => {
    const arena = await startTestServer({ env: { labDbPath: path.join(dir, "lab.db") } });
    try {
      const res = await fetch(`${arena.url}/api/lab/sweeps`);
      assert.equal(res.status, 200, "no login is needed");
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("content-type").split(";")[0], "application/json");
      assert.equal((await res.json()).sweeps[0].name, "demo");
      const heavy = [];
      for (let i = 0; i < 70; i++) heavy.push((await fetch(`${arena.url}/api/lab/sweeps/1`)).status);
      assert.equal(heavy[0], 200);
      assert.equal(heavy.at(-1), 429, "a client that asks for the real queries too often is slowed down");
    } finally {
      await arena.close();
    }
  });
});

test("the arena keeps running while the results are read", async () => {
  await withLab(async ({ get, file }) => {
    // Each read is a query in another thread; the loop of this one must not wait for it. Measure how late a timer fires.
    let worst = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      worst = Math.max(worst, now - last - 5);
      last = now;
    }, 5);
    const asks = [];
    for (let i = 0; i < 8; i++) asks.push(get(`/api/lab/sweeps/1/cell?killerGain=${i % 2}&meanPartnership=15`));
    await Promise.all(asks);
    clearInterval(timer);
    assert.ok(worst < 250, `the loop was held up for ${worst.toFixed(0)} ms`);
  });
});
