// The runner: what a request makes happen, in this process with a tiny world, and as the process the server starts.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, fork, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { CONFIG, EXPERIMENT } from "@arena/shared";
import { listSweeps } from "../src/aggregate.js";
import { acquireLock, holderOf, lockPath } from "../src/lock.js";
import { Refused, runRequest } from "../src/runner.js";
import { LabStore, openStore, SCHEMA_VERSION } from "../src/store.js";
import { planSweep, runSweep } from "../src/sweep.js";

const RUNNER = fileURLToPath(new URL("../src/runner.js", import.meta.url));
const HELPER = fileURLToPath(new URL("./lock-runner.js", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-runner-"));
let counter = 0;
const fresh = () => path.join(dir, `lab${++counter}.db`);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const ENGINE = { ...CONFIG, world: { ...CONFIG.world, width: 600, height: 600, patches: 6 } };
const TINY = { ...EXPERIMENT, population: 12, generationSeconds: 10 };
const GIT = { commit: "a".repeat(40), dirty: false };
const REQUEST = { name: "w", axes: { killerGain: [0, 1], meanPartnershipSeconds: [10, "never"] }, seeds: 2, generations: 3, procs: 4 };
const world = { cores: 8, git: GIT, experiment: TINY, engine: ENGINE };
const run = (db, request, extra = {}) => runRequest({ request, dbPath: db, ...world, ...extra });

// Everything a sweep stored, without the bookkeeping that depends on when and how fast it ran.
function dump(db) {
  const store = new LabStore(db, { readonly: true });
  const rows = (sql) => store.db.prepare(sql).all().map((r) => ({ ...r }));
  const out = {
    sweeps: rows("SELECT name, preset, config_hash FROM sweeps"),
    runs: rows("SELECT killer_gain, mean_partnership, seed, generations, completed, labels FROM runs ORDER BY killer_gain, mean_partnership, seed"),
    strategies: rows("SELECT run_id, generation, strategy, count, fitness, kills, betrayals FROM strategy_stats ORDER BY 1, 2, 3"),
  };
  store.close();
  return out;
}

function sweepsIn(db) {
  const store = openStore(db, { readonly: true });
  try {
    return listSweeps(store);
  } finally {
    store.close();
  }
}

const refused = async (promise) => {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof Refused, `Refused, not ${e?.stack ?? e}`);
    return { status: e.status, message: e.message };
  }
  assert.fail("it was not refused");
};

test("a new sweep is played and stored, and is what the plan and the sweep give when they are run directly", async () => {
  const db = fresh();
  const started = [];
  const logs = [];
  const result = await run(db, REQUEST, { onStarted: (s) => started.push(s), log: (line) => logs.push(line) });
  assert.deepEqual(result, { name: "w", finished: 8, failed: [], aborted: false });
  assert.deepEqual(started, [{ name: "w", resumed: false, runs: 8, generations: 3, totalGenerations: 24, procs: 4 }]);
  assert.ok(logs.some((l) => /w: 8 runs \(8 new\)/.test(l)) && logs.some((l) => /run 8\/8 done/.test(l)), logs.join("\n"));
  assert.equal(fs.existsSync(lockPath(db)), false, "the lock is let go");

  const direct = fresh();
  const store = openStore(direct);
  await runSweep({ store, plan: planSweep({ name: "w", axes: { killerGain: [0, 1], meanPartnershipSeconds: [10, Infinity] }, seeds: 2, generations: 3, engine: ENGINE, experiment: TINY }), procs: 4, git: GIT });
  store.close();
  assert.deepEqual(dump(db), dump(direct));
});

test("a request that cannot be accepted is refused before anything is made", async () => {
  const db = fresh();
  assert.deepEqual(await refused(run(db, { preset: "smoke", seed: 5 })), { status: 422, message: 'Unknown field: "seed"' });
  assert.equal((await refused(run(db, { preset: "smoke", seeds: 10_000 }))).status, 422);
  assert.equal((await refused(run(db, null))).status, 422);
  assert.equal(fs.existsSync(db), false, "no results file");
  assert.equal(fs.existsSync(lockPath(db)), false, "no lock");
});

test("a new sweep does not take the name of one that exists, and leaves that one as it was", async () => {
  const db = fresh();
  await run(db, { ...REQUEST, seeds: 1, generations: 1 });
  const before = dump(db);
  const r = await refused(run(db, { ...REQUEST, seeds: 1, generations: 1 }));
  assert.equal(r.status, 409);
  assert.match(r.message, /A sweep called "w" already exists. Give this one another name, or take that one up again/);
  assert.deepEqual(dump(db), before);
  assert.equal(fs.existsSync(lockPath(db)), false);
});

test("a sweep that is stopped can be taken up again by name, and ends where it would have without the stop", async () => {
  const db = fresh();
  const stop = new AbortController();
  const first = await run(db, { ...REQUEST, procs: 1 }, { signal: stop.signal, log: (line) => /run 1\/8 done/.test(line) && stop.abort() });
  assert.equal(first.aborted, true);
  assert.equal(first.finished, 1);
  assert.equal(sweepsIn(db)[0].progress.complete, false);

  const started = [];
  const second = await run(db, { resume: "w", procs: 4 }, { onStarted: (s) => started.push(s) });
  assert.deepEqual(second, { name: "w", finished: 7, failed: [], aborted: false });
  assert.deepEqual(started.map((s) => [s.resumed, s.runs, s.totalGenerations]), [[true, 8, 24]]);

  const direct = fresh();
  await run(direct, REQUEST);
  assert.deepEqual(dump(db), dump(direct), "stopping and resuming changes nothing that was stored");
});

test("only a sweep that exists, is not complete, and was made with the settings in use can be taken up again", async () => {
  const db = fresh();
  assert.deepEqual(await refused(run(db, { resume: "nothing" })), { status: 404, message: 'There is no sweep called "nothing" to take up again.' });
  await run(db, { ...REQUEST, seeds: 1, generations: 1 });
  assert.deepEqual(await refused(run(db, { resume: "w" })), { status: 409, message: '"w" is complete: there is nothing left to run.' });

  const stop = new AbortController();
  stop.abort();
  await run(db, { ...REQUEST, name: "partial", seeds: 1, generations: 1 }, { signal: stop.signal });
  const before = dump(db);
  const changed = await refused(run(db, { resume: "partial" }, { experiment: { ...TINY, mutationRate: 0.02 } }));
  assert.equal(changed.status, 409);
  assert.match(changed.message, /"partial" was made with other settings than the ones in use now \(config [0-9a-f]{16}; now [0-9a-f]{16}\), so it cannot be taken up again. Run a new sweep under another name\./);
  assert.deepEqual(dump(db), before, "nothing was changed");
  const after = await run(db, { resume: "partial" });
  assert.equal(after.finished, 4, "with the settings it was made with, it goes on");
});

test("while another sweep holds the lock a request is refused, saying who has it, and nothing is made", async () => {
  const db = fresh();
  const lock = acquireLock(db, { via: "command line", sweep: "other" });
  try {
    const r = await refused(run(db, REQUEST));
    assert.equal(r.status, 409);
    assert.match(r.message, /already running on these results \("other"\) \(started from the command line, process \d+/);
    assert.equal(fs.existsSync(db), false);
  } finally {
    lock.release();
  }
  assert.equal((await run(db, { ...REQUEST, seeds: 1, generations: 1 })).finished, 4);
});

test("a stop that comes before the first run leaves the sweep made and nothing played, and the lock let go", async () => {
  const db = fresh();
  const stop = new AbortController();
  stop.abort();
  const result = await run(db, REQUEST, { signal: stop.signal });
  assert.deepEqual(result, { name: "w", finished: 0, failed: [], aborted: true });
  assert.equal(fs.existsSync(lockPath(db)), false);
  const { progress } = sweepsIn(db)[0];
  assert.deepEqual([progress.runs, progress.generationsDone, progress.complete], [8, 0, false]);
});

test("a results file that cannot be used stops the request where it is, and lets the lock go", async () => {
  const newer = fresh();
  const raw = new DatabaseSync(newer);
  raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  raw.close();
  await assert.rejects(run(newer, REQUEST), (e) => !(e instanceof Refused) && /made by a newer version of the lab/.test(e.message));
  assert.equal(fs.existsSync(lockPath(newer)), false, "the lock is let go");

  const blocked = path.join(newer, "inside.db"); // a file where a directory is needed
  await assert.rejects(run(blocked, REQUEST), (e) => !(e instanceof Refused) && ["EEXIST", "ENOTDIR"].includes(e.code));
});

// ---- as a process ------------------------------------------------------------------------------------

/** Start the runner the way the server does, and collect what it says. */
function start(request, dbPath, { send = true } = {}) {
  const child = fork(RUNNER, [], { serialization: "advanced", execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const messages = [];
  const listeners = new Set();
  child.on("message", (m) => {
    messages.push(m);
    for (const l of listeners) l();
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  const waitFor = (type, ms = 60_000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${type} message in ${ms} ms; got ${messages.map((m) => m.type).join(", ")}`)), ms);
      const check = () => {
        const hit = messages.find((m) => m.type === type);
        if (!hit) return;
        clearTimeout(timer);
        listeners.delete(check);
        resolve(hit);
      };
      listeners.add(check);
      check();
    });
  if (send) child.send({ type: "run", request, dbPath });
  return { child, messages, exited, waitFor };
}

const children = (pid) => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const nice = (pid) => Number(fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ")[16]); // field 19 of /proc/<pid>/stat
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
};

test("started as a process, it says that it has started, tells what it is doing, and says how it ended", { timeout: 120_000 }, async () => {
  const db = fresh();
  const r = start({ preset: "smoke", name: "real", seeds: 1, generations: 1, procs: 4 }, db);
  const began = await r.waitFor("started");
  assert.deepEqual(began.sweep, { name: "real", resumed: false, runs: 4, generations: 1, totalGenerations: 4, procs: 4 });
  assert.equal(holderOf(db).pid, r.child.pid, "it holds the lock while it runs");
  const done = await r.waitFor("done");
  assert.equal(done.outcome, "finished");
  assert.equal(done.finished, 4);
  assert.deepEqual(done.failed, []);
  assert.deepEqual(await r.exited, { code: 0, signal: null });
  const types = r.messages.map((m) => m.type);
  assert.equal(types[0], "started");
  assert.equal(types.at(-1), "done");
  assert.ok(types.filter((t) => t === "log").length >= 5, "the lines the command line would have printed");
  assert.ok(r.messages.filter((m) => m.type === "log").every((m) => typeof m.line === "string"));
  assert.equal(fs.existsSync(lockPath(db)), false);
  const [sweep] = sweepsIn(db);
  assert.deepEqual([sweep.name, sweep.progress.complete, sweep.progress.generationsDone], ["real", true, 4]);
});

test("a request it cannot carry out is answered with a status and a reason, and the process ends", { timeout: 60_000 }, async () => {
  const db = fresh();
  const r = start({ preset: "smoke", seed: 5 }, db);
  const no = await r.waitFor("rejected");
  assert.deepEqual([no.status, no.message], [422, 'Unknown field: "seed"']);
  assert.equal((await r.exited).code, 2);
  assert.equal(r.messages.length, 1);
  assert.equal(fs.existsSync(db), false);
});

test("a problem before the sweep has begun is a refusal to begin, not the end of a sweep", { timeout: 60_000 }, async () => {
  const blocker = fresh();
  fs.writeFileSync(blocker, "a file, where the results file's directory should be");
  const r = start({ preset: "smoke", name: "never", seeds: 1, generations: 1 }, path.join(blocker, "lab.db"));
  const no = await r.waitFor("rejected");
  assert.equal(no.status, 500);
  assert.match(no.message, /^The sweep could not be started: /);
  assert.equal((await r.exited).code, 1);
  assert.deepEqual(r.messages.map((m) => m.type), ["rejected"]);
});

test("a sweep that another process is running is refused, whoever started it", { timeout: 60_000 }, async () => {
  const db = fresh();
  const holder = spawn(process.execPath, [HELPER, db, "60000"], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const r = start({ preset: "smoke", name: "second", seeds: 1, generations: 1 }, db);
    const no = await r.waitFor("rejected");
    assert.equal(no.status, 409);
    assert.match(no.message, new RegExp(`already running on these results \\("from ${holder.pid}"\\) \\(started from the test, process ${holder.pid}`));
    assert.equal((await r.exited).code, 2);
    assert.equal(fs.existsSync(db), false);
  } finally {
    holder.kill("SIGKILL");
  }
});

test("asked to stop it winds up at once, keeps what is stored, leaves no process or lock, and the sweep is there to be taken up", { timeout: 120_000 }, async () => {
  const db = fresh();
  const r = start({ preset: "smoke", name: "long", seeds: 1, generations: 40, procs: 4 }, db);
  await r.waitFor("started");
  const workers = await until(() => {
    const w = children(r.child.pid);
    return w.length === 4 ? w : null;
  });
  if (process.platform === "linux") {
    for (const pid of [r.child.pid, ...workers]) assert.equal(nice(pid), EXPERIMENT.control.niceness, `process ${pid} gives way to the arena`);
  }
  const asked = Date.now();
  r.child.send({ type: "stop" });
  const done = await r.waitFor("done");
  assert.equal(done.outcome, "stopped");
  assert.deepEqual(done.failed, []);
  assert.deepEqual(await r.exited, { code: 0, signal: null });
  assert.ok(Date.now() - asked < EXPERIMENT.control.stopSeconds * 1000, "well inside the time it is allowed");
  await until(() => workers.every((pid) => !alive(pid)), 5000);
  assert.equal(fs.existsSync(lockPath(db)), false);
  const [sweep] = sweepsIn(db);
  assert.equal(sweep.name, "long");
  assert.equal(sweep.progress.complete, false);
  assert.equal(sweep.progress.runs, 4);
});

test("a signal asks it to wind up like a stop does, and the sweep is kept to be taken up again", { timeout: 120_000 }, async () => {
  const db = fresh();
  const r = start({ preset: "smoke", name: "signalled", seeds: 1, generations: 40, procs: 2 }, db);
  await r.waitFor("started");
  await until(() => children(r.child.pid).length === 2);
  r.child.kill("SIGTERM");
  const done = await r.waitFor("done");
  assert.equal(done.outcome, "stopped");
  assert.deepEqual(await r.exited, { code: 0, signal: null });
  assert.equal(fs.existsSync(lockPath(db)), false);
  assert.equal(sweepsIn(db)[0].progress.complete, false);
});

test("when the server goes away the runner stops by itself, and takes its workers and its lock with it", { timeout: 120_000 }, async () => {
  const db = fresh();
  const r = start({ preset: "smoke", name: "orphan", seeds: 1, generations: 40, procs: 4 }, db);
  await r.waitFor("started");
  const workers = await until(() => {
    const w = children(r.child.pid);
    return w.length === 4 ? w : null;
  });
  const gone = Date.now();
  r.child.disconnect();
  const { code } = await r.exited;
  assert.ok(code === 0 || code === 1, `exit code ${code}`);
  assert.ok(Date.now() - gone < EXPERIMENT.control.stopSeconds * 1000 + 2000);
  await until(() => workers.every((pid) => !alive(pid)), 5000);
  assert.equal(fs.existsSync(lockPath(db)), false);
  assert.equal(sweepsIn(db)[0].progress.complete, false);
});
