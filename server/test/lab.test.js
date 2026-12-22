import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import express from "express";
import { LabStore } from "@arena/experiments/store";
import { HttpError } from "../src/http-error.js";
import { createLabRouter } from "../src/lab.js";
import { startTestServer } from "./helpers.js";
import { CONFIG } from "@arena/shared";
import { DASHBOARD_DEFAULTS } from "../../web/src/lab/live.js";
import { GENERATIONS, makeLab, record } from "./lab-fixture.js";

// The router on its own, in a bare express app, so that these do not need the arena (and its sandbox) to start.
async function serve(dbPath, options = {}) {
  const lab = createLabRouter({ dbPath, ...options });
  const app = express();
  app.use("/api/lab", lab);
  app.use((req, res) => res.status(404).json({ error: "Not found" }));
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    next(err);
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, init) => {
    const res = await fetch(url + path, init);
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, data, text };
  };
  return { call, get: (p) => call(p), lab, close: async () => (lab.close(), server.closeAllConnections(), await new Promise((r) => server.close(r))) };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "arena-lab-test-"));

test("with no database there is nothing to show, and the answer says so rather than failing", async () => {
  const dir = tmp();
  const s = await serve(path.join(dir, "missing.sqlite"));
  try {
    const list = await s.get("/api/lab/sweeps");
    assert.equal(list.status, 200);
    assert.deepEqual(list.data, { exists: false, sweeps: [] });
    assert.equal((await s.get("/api/lab/sweeps/1")).status, 404);
    assert.equal((await s.get("/api/lab/sweeps/1/progress")).status, 404);
    assert.equal((await s.get("/api/lab/sweeps/1/cells/0")).status, 404);
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the sweeps, with how far each has got", async () => {
  const lab = makeLab({ upTo: (run) => (run.seed === 1 ? GENERATIONS : 1) });
  const s = await serve(lab.dbPath);
  try {
    const { status, data } = await s.get("/api/lab/sweeps");
    assert.equal(status, 200);
    assert.equal(data.exists, true);
    assert.equal(data.sweeps.length, 1);
    const [sweep] = data.sweeps;
    assert.deepEqual([sweep.id, sweep.name, sweep.preset, sweep.seeds, sweep.generations, sweep.population, sweep.generationSeconds], [lab.id, "smoke", "smoke", 3, GENERATIONS, 8, 8]);
    assert.deepEqual(sweep.strategies, ["ALLC", "ALLD", "TFT", "BETRAYER"]);
    assert.deepEqual([sweep.killGains, sweep.meanPartnerships], [[0, 1], [15, 240]]);
    assert.deepEqual([sweep.progress.runs, sweep.progress.runsComplete, sweep.progress.generations, sweep.progress.generationsPlanned], [12, 4, 4 * 4 + 8, 48]);
    assert.equal(sweep.progress.running, false);
    assert.equal(sweep.baseline, 0.25);
    assert.equal(sweep.gitCommit, "e".repeat(40));
    assert.deepEqual(sweep.window, { start: 3, generations: 1 });
    assert.deepEqual(sweep.gift, { benefit: 24, cost: 12 });
    assert.deepEqual(sweep.roles, { reciprocator: 2, betrayer: 3 });
  } finally {
    await s.close();
    lab.clean();
  }
});

test("a sweep: its measures with their units and a summary of every cell", async () => {
  const lab = makeLab({ upTo: (run) => (run.cell === 3 && run.seed === 3 ? 2 : GENERATIONS) });
  const s = await serve(lab.dbPath);
  try {
    const { status, data } = await s.get(`/api/lab/sweeps/${lab.id}`);
    assert.equal(status, 200);
    assert.deepEqual(data.metrics.map((m) => m.id), ["share:ALLC", "share:ALLD", "share:TFT", "share:BETRAYER", "gift_rate", "betrayal_rate", "mean_fitness", "gift_income_share"]);
    for (const m of data.metrics) assert.ok(m.label && m.unit, m.id);
    assert.deepEqual(data.metrics[2].scale, [0, 1]);
    assert.equal(data.metrics.find((m) => m.id === "gift_rate").scale, null);
    assert.deepEqual(data.metrics.map((m) => m.baseline), [0.25, 0.25, 0.25, 0.25, undefined, undefined, undefined, undefined], "only the shares have a neutral level");
    assert.equal(data.cells.length, 4);
    assert.deepEqual(data.cells.map((c) => [c.killerGain, c.meanPartnership]), [[0, 15], [0, 240], [1, 15], [1, 240]]);
    const [first, , , last] = data.cells;
    assert.equal(first.complete, true);
    assert.equal(first.seeds, 3);
    const share = first.metrics["share:TFT"];
    assert.ok(share.value > 0 && share.value < 1 && share.lo <= share.value && share.value <= share.hi && share.n === 3);
    assert.equal(last.complete, false, "a cell with a run still going is marked incomplete");
    assert.deepEqual([last.seeds, last.progress.runs, last.progress.complete], [2, 3, 2]);
    assert.ok(Math.abs(first.w.value - 2 / 5) < 1e-12);
    assert.equal(first.meanMass, 300);
    assert.ok(first.threshold !== null && first.margin !== null);
    assert.equal(data.sweep.id, lab.id);
  } finally {
    await s.close();
    lab.clean();
  }
});

test("progress alone, and one cell in detail", async () => {
  const lab = makeLab();
  const s = await serve(lab.dbPath);
  try {
    const progress = await s.get(`/api/lab/sweeps/${lab.id}/progress`);
    assert.equal(progress.status, 200);
    assert.equal(progress.data.sweep.progress.runsComplete, 12);
    assert.equal(progress.data.cells, undefined, "no cells: it is for polling");

    const { status, data } = await s.get(`/api/lab/sweeps/${lab.id}/cells/2`);
    assert.equal(status, 200);
    const d = data.detail;
    assert.deepEqual([d.cell, d.killerGain, d.meanPartnership], [2, 1, 15]);
    assert.deepEqual(d.seedList, [1, 2, 3]);
    assert.deepEqual(d.sharesOver.map((x) => x.strategy), ["ALLC", "ALLD", "TFT", "BETRAYER"]);
    assert.equal(d.sharesOver[2].mean.length, GENERATIONS);
    assert.equal(d.sharesOver[2].runs.length, 3);
    assert.deepEqual(d.configured, { meanPartnership: 15, pairSeparation: 7.5 });
    assert.equal(d.partnerships.total, 4 * 3 * GENERATIONS);
    assert.equal(d.income.length, 4);
    assert.equal(d.baseline, 0.25);
  } finally {
    await s.close();
    lab.clean();
  }
});

test("a request for something that is not there is a 404 with a message, whatever it looks like", async () => {
  const lab = makeLab();
  const s = await serve(lab.dbPath);
  try {
    for (const url of [
      "/api/lab/sweeps/99",
      "/api/lab/sweeps/0",
      "/api/lab/sweeps/abc",
      "/api/lab/sweeps/1.5",
      "/api/lab/sweeps/-1",
      "/api/lab/sweeps/1e3",
      `/api/lab/sweeps/${"9".repeat(30)}`,
      `/api/lab/sweeps/${lab.id}/cells/9`,
      `/api/lab/sweeps/${lab.id}/cells/-1`,
      `/api/lab/sweeps/${lab.id}/cells/x`,
      `/api/lab/sweeps/${lab.id}/cells/0;drop`,
      "/api/lab/sweeps/99/progress",
      "/api/lab/nothing",
    ]) {
      const res = await s.get(url);
      assert.equal(res.status, 404, url);
      assert.equal(typeof res.data?.error, "string", url);
    }
  } finally {
    await s.close();
    lab.clean();
  }
});

test("it is read only: GET and nothing else, and the file is not touched", async () => {
  const lab = makeLab();
  const s = await serve(lab.dbPath);
  try {
    const routes = s.lab.stack.filter((layer) => layer.route).map((layer) => layer.route);
    assert.ok(routes.length >= 4);
    for (const route of routes) assert.deepEqual(Object.keys(route.methods), ["get"], route.path);

    const before = fs.statSync(lab.dbPath);
    const bytes = fs.readFileSync(lab.dbPath);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const url of ["/api/lab/sweeps", `/api/lab/sweeps/${lab.id}`, `/api/lab/sweeps/${lab.id}/cells/0`]) {
        const res = await s.call(url, { method, body: method === "DELETE" ? undefined : "{}", headers: { "content-type": "application/json" } });
        assert.equal(res.status, 404, `${method} ${url}`);
      }
    }
    await s.get(`/api/lab/sweeps/${lab.id}`);
    await s.get(`/api/lab/sweeps/${lab.id}/cells/1`);
    const after = fs.statSync(lab.dbPath);
    assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
    assert.ok(fs.readFileSync(lab.dbPath).equals(bytes));
    assert.equal(lab.store.progress(lab.id).runsComplete, 12, "and the results are as they were");
  } finally {
    await s.close();
    lab.clean();
  }
});

test("while a sweep is running the answers follow it, and it is reported as running only while it is being heard from", async () => {
  const lab = makeLab({ upTo: (run) => (run.seed === 1 ? GENERATIONS : 0) });
  let clock = 1_000_000;
  const s = await serve(lab.dbPath, { now: () => clock });
  try {
    lab.store.beginSession(lab.id, { workers: 2, now: clock, staleMs: 10_000 });
    const first = await s.get(`/api/lab/sweeps/${lab.id}`);
    assert.equal(first.data.sweep.progress.running, true);
    assert.equal(first.data.cells[0].seeds, 1);
    assert.equal(first.data.computedAt, clock, "it says when the numbers were worked out");
    const again = await s.get(`/api/lab/sweeps/${lab.id}`);
    assert.deepEqual(again.data.cells, first.data.cells);

    // the sweep goes on in another process: the writer stores two more runs of the first cell
    const writer = new LabStore(lab.dbPath);
    for (const run of writer.runs(lab.id).filter((r) => r.cell === 0 && r.done === 0)) for (let g = 0; g < GENERATIONS; g++) writer.saveGeneration(run.id, g, record({ counts: [2, 2, 3, 1] }));
    writer.heartbeat(lab.id, clock + 1000);
    clock += 2000;
    const later = await s.get(`/api/lab/sweeps/${lab.id}`);
    assert.equal(later.data.cells[0].seeds, 3, "the new runs are in");
    assert.equal(later.data.computedAt, clock);
    assert.equal(later.data.cells[0].complete, true);
    assert.ok(later.data.sweep.progress.rate > 0);

    // no heartbeat for a long time: it is not running any more
    clock += 600_000;
    assert.equal((await s.get(`/api/lab/sweeps/${lab.id}/progress`)).data.sweep.progress.running, false);
    writer.close();
  } finally {
    await s.close();
    lab.clean();
  }
});

test("a database that appears later, or is replaced, is picked up; one that cannot be read is a 503, and then it recovers", async () => {
  const dir = tmp();
  const file = path.join(dir, "lab.sqlite");
  const s = await serve(file);
  try {
    assert.deepEqual((await s.get("/api/lab/sweeps")).data, { exists: false, sweeps: [] });

    const one = makeLab({ file });
    assert.equal((await s.get("/api/lab/sweeps")).data.sweeps.length, 1, "it appeared");
    one.store.close();

    fs.rmSync(file);
    fs.rmSync(`${file}-wal`, { force: true });
    fs.rmSync(`${file}-shm`, { force: true });
    assert.deepEqual((await s.get("/api/lab/sweeps")).data, { exists: false, sweeps: [] }, "and it went");

    fs.writeFileSync(file, "this is not a database, only a file that is in the way");
    const broken = await s.get("/api/lab/sweeps");
    assert.equal(broken.status, 503);
    assert.match(broken.data.error, /cannot be read right now/);

    fs.rmSync(file);
    const two = makeLab({ file });
    const back = await s.get("/api/lab/sweeps");
    assert.equal(back.status, 200);
    assert.equal(back.data.sweeps.length, 1);
    two.store.close();
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an endless partnership is sent as null, which the page reads as never", async () => {
  const lab = makeLab({
    tweak: (plan) => {
      plan.cells = [[0, 15], [0, Infinity]];
      plan.axes = { killGains: [0], meanPartnerships: [15, Infinity] };
    },
  });
  const s = await serve(lab.dbPath);
  try {
    const res = await s.get(`/api/lab/sweeps/${lab.id}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.cells.map((c) => c.meanPartnership), [15, null]);
    assert.deepEqual(res.data.sweep.meanPartnerships, [15, null]);
    const detail = await s.get(`/api/lab/sweeps/${lab.id}/cells/1`);
    assert.equal(detail.data.detail.meanPartnership, null);
    assert.equal(detail.data.detail.configured.pairSeparation, null);
  } finally {
    await s.close();
    lab.clean();
  }
});

test("through the whole server: public, not cached, read only, and the file is the one in the environment", { timeout: 60_000 }, async () => {
  const lab = makeLab();
  const srv = await startTestServer({ env: { labDbPath: lab.dbPath } });
  try {
    const res = await fetch(`${srv.url}/api/lab/sweeps`);
    assert.equal(res.status, 200, "no login is needed to read results");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const data = await res.json();
    assert.equal(data.sweeps[0].name, "smoke");
    assert.equal((await fetch(`${srv.url}/api/lab/sweeps/${lab.id}/cells/0`)).status, 200);
    for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await fetch(`${srv.url}/api/lab/sweeps`, { method })).status, 404, method);
  } finally {
    await srv.close();
    lab.clean();
  }
});

test("with no results database the server still starts, and says that there is nothing", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.url}/api/lab/sweeps`);
    assert.deepEqual(await res.json(), { exists: false, sweeps: [] });
  } finally {
    await srv.close();
  }
});

// ---- the thread that reads the results ------------------------------------------------------------------------------

// How long the thread that has the arena in it is kept from doing anything, by a request for the numbers of a sweep
// that take a good while to work out (made so by a great many resamples).
async function stallOf(inProcess) {
  const lab = makeLab({ tweak: (plan) => (plan.config.lab.stats.bootstrapResamples = 200_000) });
  const s = await serve(lab.dbPath, { inProcess });
  try {
    await s.get("/api/lab/sweeps"); // a thread that is going is not what is measured
    const delay = monitorEventLoopDelay({ resolution: 1 });
    delay.enable();
    const started = performance.now();
    const res = await s.get(`/api/lab/sweeps/${lab.id}`);
    const took = performance.now() - started;
    delay.disable();
    assert.equal(res.status, 200);
    return { took, stall: delay.max / 1e6 };
  } finally {
    await s.close();
    lab.clean();
  }
}

test("the numbers are worked out in a thread of their own, so that what else the server does (the arena) does not wait for them", { timeout: 60_000 }, async () => {
  const here = await stallOf(true);
  assert.ok(here.took > 80, `the request has to be a slow one for this to mean anything (${here.took.toFixed(0)} ms)`);
  assert.ok(here.stall > here.took / 2, `worked out in this thread, this thread is kept from anything else (${here.stall.toFixed(0)} of ${here.took.toFixed(0)} ms)`);
  const apart = await stallOf(false);
  assert.ok(apart.took > 80, `${apart.took.toFixed(0)} ms`);
  assert.ok(apart.stall < apart.took / 2, `worked out in a thread of its own, this one is free (${apart.stall.toFixed(0)} of ${apart.took.toFixed(0)} ms)`);
});

test("a request that waits too long for the numbers is answered with an error, and the answer that comes later does no harm", async () => {
  const lab = makeLab({ tweak: (plan) => (plan.config.lab.stats.bootstrapResamples = 200_000) });
  const s = await serve(lab.dbPath, { timeoutMs: 20 });
  try {
    const slow = await s.get(`/api/lab/sweeps/${lab.id}`);
    assert.equal(slow.status, 503);
    assert.match(slow.data.error, /taking too long/);
    await new Promise((resolve) => setTimeout(resolve, 600)); // the thread finishes, and what it says is not wanted
    assert.equal((await s.get(`/api/lab/sweeps/${lab.id}/progress`)).status, 200, "and it goes on: what is quick is answered");
  } finally {
    await s.close();
    lab.clean();
  }
});

test("a thread that dies is a 503 for the request it was working on, and the next request has a new one", async () => {
  const dir = tmp();
  const s = await serve(path.join(dir, "lab.sqlite"), { workerFile: new URL("./lab-dying-worker.js", import.meta.url) });
  try {
    const died = await s.get("/api/lab/sweeps");
    assert.equal(died.status, 503);
    assert.match(died.data.error, /cannot be read right now/);
    const again = await s.get("/api/lab/sweeps");
    assert.equal(again.status, 200);
    assert.deepEqual(again.data, { exists: false, sweeps: [] });
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the numbers the page falls back on until the server has told it are the server's", () => {
  const { dashboard } = CONFIG.lab;
  for (const [key, value] of Object.entries(DASHBOARD_DEFAULTS)) assert.equal(dashboard[key], value, key);
  assert.ok(dashboard.maxDutyCycle > 0 && dashboard.maxDutyCycle <= 1);
  assert.ok(dashboard.requestTimeoutSeconds > 0);
});
