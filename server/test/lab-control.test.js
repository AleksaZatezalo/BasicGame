// Running the experiment from the website: who may, what is refused, what the server keeps of the runner, how it ends,
// and one real sweep. Most of these start a stand-in for the runner (fake-lab-runner.js) that ends in whichever way the
// sweep's name says; the real one is tested in experiments/test/runner.test.js, and once here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXPERIMENT } from "@arena/shared";
import { client, register, sleep, startTestServer, until } from "./helpers.js";
import { makeLabFile, storeGeneration } from "./labfixture.js";

const FAKE = fileURLToPath(new URL("./fake-lab-runner.js", import.meta.url));
const LOCKER = fileURLToPath(new URL("../../experiments/test/lock-runner.js", import.meta.url));
const fake = (control = {}) => ({ entry: FAKE, experiment: { ...EXPERIMENT, control: { ...EXPERIMENT.control, startSeconds: 10, stopSeconds: 5, ...control } } });

const RUNNER = "/api/admin/lab/runner";
const START = "/api/admin/lab/start";
const STOP = "/api/admin/lab/stop";
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const runner = async (c) => (await c.get(RUNNER)).data;
const idle = (c, message = "the runner to be idle") => until(async () => {
  const data = await runner(c);
  return data.state === "idle" ? data : null;
}, { timeout: 30_000, message });

test("only the admin can look at the runner, start a sweep or stop one, and a request from another site is refused", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  try {
    const anon = client(srv.url);
    const boss = await register(srv.url, "boss");
    const guest = await register(srv.url, "guest");
    for (const [method, url] of [["GET", RUNNER], ["POST", START], ["POST", STOP]]) {
      const body = method === "POST" ? { preset: "smoke", name: "echo" } : undefined;
      assert.equal((await anon.call(method, url, { body })).status, 401, `${method} ${url} when logged out`);
      assert.equal((await guest.c.call(method, url, { body })).status, 403, `${method} ${url} as a guest`);
      const token = await anon.call(method, url, { body, headers: { authorization: `Bearer ${boss.account.apiToken}` } });
      assert.equal(token.status, 401, `${method} ${url} with the admin's API token, which is for uploads`);
    }
    const forged = await boss.c.post(START, { preset: "smoke", name: "echo" }, { headers: { origin: "https://evil.example" } });
    assert.equal(forged.status, 403);
    assert.match(forged.data.error, /Cross-site/);
    const forgedStop = await boss.c.post(STOP, {}, { headers: { origin: "https://evil.example" } });
    assert.equal(forgedStop.status, 403);
    assert.equal((await runner(boss.c)).state, "idle", "none of it started anything");
    assert.equal(srv.logs.some((l) => /lab:/.test(l)), false);
  } finally {
    await srv.close();
  }
});

test("the runner tells the admin what it may be asked for: the presets as they run, the limits, the machine", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  try {
    const { c } = await register(srv.url, "boss");
    const res = await c.get(RUNNER);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(Object.keys(res.data), ["state", "sweep", "external", "last", "log", "options", "live"]);
    assert.deepEqual(res.data.live, EXPERIMENT.live, "and how often to ask again, as the results do");
    assert.deepEqual([res.data.state, res.data.sweep, res.data.external, res.data.last, res.data.log], ["idle", null, null, null, []]);
    const o = res.data.options;
    assert.deepEqual(o.presets.map((p) => p.name), ["smoke", "pilot", "full", "longterm"]);
    assert.deepEqual(o.presets[0], { name: "smoke", seeds: 2, generations: 5, axes: { killerGain: [0, 1], meanPartnershipSeconds: [15, 240] } });
    assert.deepEqual(o.presets[1], { name: "pilot", seeds: 10, generations: 100, axes: { killerGain: [0, 0.05, 1], meanPartnershipSeconds: [15, 240] } });
    assert.deepEqual(o.presets[3], { name: "longterm", seeds: 10, generations: 100, axes: { killerGain: [0, 1], meanPartnershipSeconds: [2400] } });
    assert.deepEqual(o.grid, { killerGain: EXPERIMENT.sweep.grid.killerGain, meanPartnershipSeconds: EXPERIMENT.sweep.grid.meanPartnershipSeconds });
    assert.deepEqual(o.limits, { nameLength: 40, maxSeeds: 100, maxGenerations: 1000, maxAxisValues: 9, maxTotalGenerations: 300000 });
    assert.equal(o.cores, os.availableParallelism());
    assert.equal(o.defaultProcs, Math.max(1, os.availableParallelism() - EXPERIMENT.control.spareCores));
    assert.equal(JSON.stringify(res.data).includes(srv.env.labDbPath), false, "no path of the server's is in what it says");
  } finally {
    await srv.close();
  }
});

test("the results are read afresh once a sweep has begun and once its runner has gone, whatever was kept of them a moment before", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  try {
    const { c } = await register(srv.url, "boss");
    const file = srv.env.labDbPath;
    makeLabFile(file, { finished: 1, partial: 0 });
    const done = async () => (await c.get("/api/lab/sweeps")).data.sweeps[0].progress.generationsDone;
    const before = await done();
    storeGeneration(file, 0);
    assert.equal(await done(), before, "a reader is given what was kept for a moment, for the page's sake");
    assert.equal((await c.post(START, { preset: "smoke", name: "waits" })).status, 202);
    assert.equal(await done(), before + 1, "but not once the runner has begun: what it makes in the file is to be seen");
    storeGeneration(file, 1);
    assert.equal(await done(), before + 1, "and then it is kept again");
    assert.equal((await c.post(STOP, {})).status, 200);
    await idle(c);
    assert.equal(await done(), before + 2, "not once the runner has gone either: the last of what it stored is on the page at once");
  } finally {
    await srv.close();
  }
});

test("a request that is not acceptable is refused with the reason and the field, and starts nothing", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  try {
    const { c } = await register(srv.url, "boss");
    const refused = async (body, field, message) => {
      const res = await c.post(START, body);
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.equal(res.data.field, field, JSON.stringify(body));
      assert.match(res.data.error, message);
    };
    await refused({}, "preset", /preset, or axes of your own/);
    await refused({ preset: "huge" }, "preset", /one of smoke, pilot, full, longterm/);
    await refused({ preset: "smoke", seeds: 101 }, "seeds", /at most 100 from the website \(the command line has no such limit\)/);
    await refused({ preset: "smoke", generations: 0 }, "generations", /whole number/);
    await refused({ preset: "smoke", name: "../etc" }, "name", /start with a letter or a digit/);
    await refused({ preset: "smoke", name: "12345" }, "name", /only digits/);
    await refused({ preset: "smoke", procs: os.availableParallelism() + 1 }, "procs", /whole number from 1 to/);
    await refused({ preset: "smoke", killerGain: [0, 1] }, "killerGain", /Unknown field/);
    await refused({ name: "own", seeds: 1, generations: 1, axes: { killerGain: [2] } }, "axes.killerGain", /from 0 to 1/);
    await refused({ name: "own", seeds: 100, generations: 1000, axes: { killerGain: [0, 0.5, 1], meanPartnershipSeconds: [15, 60, "never"] } }, "generations", /in all; at most 300000/);
    await refused({ resume: "x", seeds: 2 }, "seeds", /needs only its name/);
    for (const raw of ["not json at all", "[1]", "null", "7"]) {
      const res = await c.post(START, raw, { raw: true, headers: { "content-type": "application/json" } });
      assert.ok([400, 422].includes(res.status), `${raw}: ${res.status}`);
    }
    assert.equal((await c.post(START, "preset=smoke", { raw: true, headers: { "content-type": "application/x-www-form-urlencoded" } })).status, 422, "a form is not a request");
    assert.equal((await c.post(START, "smoke", { raw: true, headers: { "content-type": "text/plain" } })).status, 422);
    assert.equal((await runner(c)).state, "idle");
    assert.equal(srv.logs.some((l) => /lab:/.test(l)), false, "no runner was started");
  } finally {
    await srv.close();
  }
});

test("a sweep is started, watched and stopped, and the server keeps what the runner says and how it ended", { timeout: 90_000 }, async () => {
  const pidfile = path.join(os.tmpdir(), `lab-fake-pid-${process.pid}`);
  process.env.FAKE_RUNNER_PIDFILE = pidfile;
  const srv = await startTestServer({ labRunner: fake({ logLines: 50 }) });
  try {
    const { c } = await register(srv.url, "boss");

    const started = await c.post(START, { name: "echo", axes: { killerGain: [1, 0], meanPartnershipSeconds: ["never", 30] }, seeds: 2, generations: 3, procs: 2 });
    assert.equal(started.status, 202, started.text);
    assert.equal(started.data.state, "running");
    assert.deepEqual([started.data.sweep.name, started.data.sweep.procs, started.data.sweep.resumed], ["echo", 2, false]);
    assert.match(started.data.sweep.startedAt, /^\d{4}-\d\d-\d\dT/);
    const pid = Number(fs.readFileSync(pidfile, "utf8"));
    assert.ok(pid > 0 && pid !== process.pid && alive(pid), "a process of its own");

    const status = await until(async () => {
      const data = await runner(c);
      return data.log.length >= 2 ? data : null;
    }, { message: "the runner's lines" });
    assert.equal(status.state, "running");
    const sent = JSON.parse(status.log[0]);
    assert.deepEqual(sent, { name: "echo", preset: null, seeds: 2, generations: 3, axes: { killerGain: [0, 1], meanPartnershipSeconds: [30, "never"] }, procs: 2 }, "it is given the checked request, in order, as data");
    assert.equal(status.log[1], "execArgv []", "and none of the server's own options");
    assert.ok(srv.logs.some((l) => /info: lab: sweep "echo" started from the website/.test(l)));

    const again = await c.post(START, { preset: "smoke", name: "another" });
    assert.equal(again.status, 409);
    assert.match(again.data.error, /already running. Only one runs at a time/);
    const asked = await c.post(STOP, {});
    assert.equal(asked.status, 200);
    assert.ok(["stopping", "idle"].includes(asked.data.state));
    const done = await idle(c);
    assert.equal(done.sweep, null);
    assert.equal(done.last.outcome, "stopped");
    assert.equal(done.last.sweep, "echo");
    assert.match(done.last.endedAt, /^\d{4}-/);
    assert.ok(done.log.includes("stopping: each run keeps what it has stored, and the sweep can be taken up again"));
    await until(() => !alive(pid), { message: "the process to be gone" });

    assert.equal((await c.post(STOP, {})).data.state, "idle", "stopping when nothing runs is not an error");

    const resumed = await c.post(START, { resume: "echo", procs: 1 });
    assert.equal(resumed.status, 202);
    assert.equal(resumed.data.sweep.resumed, true);
    const first = await until(async () => {
      const data = await runner(c);
      return data.log.length >= 1 ? data : null;
    });
    assert.deepEqual(JSON.parse(first.log[0]), { resume: "echo", procs: 1 }, "taking up a sweep passes on its name and nothing else, and a new run begins with a clean log");
    await c.post(STOP, {});
    await idle(c);
  } finally {
    delete process.env.FAKE_RUNNER_PIDFILE;
    fs.rmSync(pidfile, { force: true });
    await srv.close();
  }
});

test("how a runner ends is told as it was: finished, with runs that failed, refused, or lost", { timeout: 90_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  try {
    const { c } = await register(srv.url, "boss");
    await c.post(START, { preset: "smoke", name: "quick" });
    let s = await idle(c);
    assert.deepEqual([s.last.outcome, s.last.sweep, s.last.finished, s.last.failed, s.last.message], ["finished", "quick", 4, [], null]);
    assert.deepEqual(s.log, ["run 1/4 done"]);

    await c.post(START, { preset: "smoke", name: "failing" });
    s = await idle(c);
    assert.equal(s.last.outcome, "failed");
    assert.equal(s.last.finished, 3);
    assert.deepEqual(s.last.failed, [{ seed: 1, killerGain: 1, meanPartnership: "never", message: "the worker exited (SIGKILL) before the run was done" }], "a partnership that never ends is the word never, and there is nothing else in it");

    const refused = await c.post(START, { preset: "smoke", name: "reject" });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, "No: that is not allowed.");
    s = await idle(c);
    assert.equal(s.last.sweep, "failing", "a request that was refused is not the end of a sweep, so what was there stays");

    const crashed = await c.post(START, { preset: "smoke", name: "crash" });
    assert.ok([202].includes(crashed.status), crashed.text);
    s = await idle(c);
    assert.deepEqual([s.last.outcome, s.last.sweep], ["failed", "crash"]);
    assert.match(s.last.message, /ended without finishing \(code 3\)/);
    assert.ok(srv.logs.some((l) => /error: lab: the runner ended without finishing \(code 3\)/.test(l)));

    assert.equal((await c.post(START, { preset: "smoke", name: "quick" })).status, 202, "and the next sweep can begin");
    await idle(c);
  } finally {
    await srv.close();
  }
});

test("what the runner says is kept to the last lines the config allows", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake({ logLines: 40 }) });
  try {
    const { c } = await register(srv.url, "boss");
    await c.post(START, { preset: "smoke", name: "flood" });
    const s = await until(async () => {
      const d = await runner(c);
      return d.log.at(-1) === "line 500" ? d : null;
    }, { message: "the last line" });
    assert.equal(s.log.length, 40);
    assert.equal(s.log[0], "line 461");
    await c.post(STOP, {});
    await idle(c);
  } finally {
    await srv.close();
  }
});

test("a runner that does not answer, or does not stop, is ended, and the server does not wait for it forever", { timeout: 90_000 }, async () => {
  const pidfile = path.join(os.tmpdir(), `lab-fake-pid2-${process.pid}`);
  process.env.FAKE_RUNNER_PIDFILE = pidfile;
  const srv = await startTestServer({ labRunner: fake({ startSeconds: 1, stopSeconds: 0.4 }) });
  try {
    const { c } = await register(srv.url, "boss");
    const t0 = Date.now();
    const silent = await c.post(START, { preset: "smoke", name: "silent" });
    assert.equal(silent.status, 504);
    assert.match(silent.data.error, /did not start in time/);
    assert.ok(Date.now() - t0 >= 900 && Date.now() - t0 < 5000);
    await idle(c);

    const started = await c.post(START, { preset: "smoke", name: "deaf" });
    assert.equal(started.status, 202);
    const pid = Number(fs.readFileSync(pidfile, "utf8"));
    const t1 = Date.now();
    await c.post(STOP, {});
    assert.equal((await runner(c)).state, "stopping");
    const early = await c.post(START, { preset: "smoke", name: "next" });
    assert.equal(early.status, 409, "not while it is stopping");
    assert.match(early.data.error, /still stopping/);
    const s = await idle(c);
    assert.ok(Date.now() - t1 >= 700, "it was given the time the config says, and then ended");
    assert.deepEqual([s.last.outcome, s.last.sweep, s.last.message], ["stopped", "deaf", "The runner had to be ended by force."]);
    assert.equal(alive(pid), false);
    assert.ok(srv.logs.some((l) => /warn: lab: the runner did not stop in time/.test(l)));
  } finally {
    delete process.env.FAKE_RUNNER_PIDFILE;
    fs.rmSync(pidfile, { force: true });
    await srv.close();
  }
});

test("when the server shuts down a sweep that is running is wound up first, and no process of it is left", { timeout: 90_000 }, async () => {
  const pidfile = path.join(os.tmpdir(), `lab-fake-pid3-${process.pid}`);
  process.env.FAKE_RUNNER_PIDFILE = pidfile;
  const obedient = await startTestServer({ labRunner: fake() });
  const stubborn = await startTestServer({ labRunner: fake({ stopSeconds: 0.3 }) });
  const late = await startTestServer({ labRunner: fake() });
  try {
    for (const [srv, name, slowest] of [[obedient, "echo", 3000], [stubborn, "deaf", 4000]]) {
      const { c } = await register(srv.url, "boss");
      assert.equal((await c.post(START, { preset: "smoke", name })).status, 202);
      const pid = Number(fs.readFileSync(pidfile, "utf8"));
      assert.ok(alive(pid));
      const t0 = Date.now();
      await srv.close();
      assert.ok(Date.now() - t0 < slowest, `closing took ${Date.now() - t0} ms`);
      assert.equal(alive(pid), false, `${name}: the runner is gone with the server`);
      assert.ok(srv.logs.some((l) => /lab: stopping the sweep that is running/.test(l)));
    }
    const { c } = await register(late.url, "boss");
    await late.app.locals.stop();
    assert.equal((await c.post(START, { preset: "smoke", name: "echo" })).status, 503, "a server that is closing starts nothing");
  } finally {
    delete process.env.FAKE_RUNNER_PIDFILE;
    fs.rmSync(pidfile, { force: true });
    await Promise.allSettled([obedient.close(), stubborn.close(), late.close()]);
  }
});

test("a sweep that was started from the command line is shown, cannot be started over or stopped from the website, and is let go of when it ends", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  const holder = spawn(process.execPath, [LOCKER, srv.env.labDbPath, "60000"], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const { c } = await register(srv.url, "boss");
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const s = await runner(c);
    assert.equal(s.state, "external");
    assert.deepEqual([s.external.pid, s.external.via, s.external.sweep], [holder.pid, "test", `from ${holder.pid}`]);
    assert.equal(s.sweep, null);
    const start = await c.post(START, { preset: "smoke", name: "mine" });
    assert.equal(start.status, 409);
    assert.match(start.data.error, new RegExp(`already running on these results \\("from ${holder.pid}"\\) \\(started from the test, process ${holder.pid}`));
    const stop = await c.post(STOP, {});
    assert.equal(stop.status, 409);
    assert.match(stop.data.error, /started from the test, so it can only be stopped there/);
    assert.equal(srv.logs.some((l) => /lab:/.test(l)), false);

    holder.kill("SIGKILL");
    await idle(c, "the lock to be seen as stale");
    assert.equal((await c.post(START, { preset: "smoke", name: "echo" })).status, 202, "and the website can start one again");
    await c.post(STOP, {});
    await idle(c);
  } finally {
    holder.kill("SIGKILL");
    await srv.close();
  }
});

test("starting and stopping are rate limited for each account, and looking is not limited by them", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ labRunner: fake() });
  try {
    const { c } = await register(srv.url, "boss");
    const results = [];
    for (let i = 0; i < 31; i++) results.push((await c.post(START, {})).status);
    assert.deepEqual(results.slice(0, 30), new Array(30).fill(422));
    assert.equal(results[30], 429);
    const stop = await c.post(STOP, {});
    assert.equal(stop.status, 429, "stopping shares the limit");
    assert.ok(Number(stop.headers.get("retry-after")) > 0);
    assert.equal((await c.get(RUNNER)).status, 200, "the page can go on asking how it is going");
  } finally {
    await srv.close();
  }
});

test("a real sweep started from the website is played, stored and read back by the results API, can be stopped and taken up again", { timeout: 180_000 }, async () => {
  const srv = await startTestServer();
  try {
    const { c } = await register(srv.url, "boss");
    const procs = Math.min(4, os.availableParallelism());
    const body = { preset: "smoke", name: "tiny", seeds: 1, generations: 1, procs };
    const started = await c.post(START, body);
    assert.equal(started.status, 202, started.text);
    assert.deepEqual(
      [started.data.sweep.name, started.data.sweep.runs, started.data.sweep.totalGenerations, started.data.sweep.procs],
      ["tiny", 4, 4, procs],
    );
    assert.deepEqual([started.data.state, started.data.external], ["running", null], "a sweep started here is not taken for one started from somewhere else, though it holds the lock");
    assert.deepEqual([(await runner(c)).state, (await runner(c)).external], ["running", null]);
    assert.equal((await c.post(START, { ...body, name: "second" })).status, 409, "one at a time");
    const done = await idle(c, "the sweep to end");
    assert.deepEqual([done.last.outcome, done.last.sweep, done.last.finished, done.last.failed], ["finished", "tiny", 4, []]);
    assert.ok(done.log.some((l) => /tiny: 4 runs \(4 new\)/.test(l)) && done.log.some((l) => /run 4\/4 done/.test(l)), done.log.join("\n"));

    const anon = client(srv.url);
    const list = (await anon.get("/api/lab/sweeps")).data;
    assert.equal(list.available, true);
    assert.deepEqual([list.sweeps[0].name, list.sweeps[0].progress.runsDone, list.sweeps[0].progress.complete], ["tiny", 4, true]);
    assert.equal((await anon.get("/api/lab/sweeps/tiny")).status, 200, "and anyone can read it");

    const same = await c.post(START, body);
    assert.equal(same.status, 409);
    assert.match(same.data.error, /A sweep called "tiny" already exists/);
    const complete = await c.post(START, { resume: "tiny" });
    assert.equal(complete.status, 409);
    assert.match(complete.data.error, /"tiny" is complete/);
    assert.equal((await c.post(START, { resume: "none" })).status, 404);
    assert.equal((await runner(c)).state, "idle");

    // Stopped as soon as it has begun, then taken up again by name.
    const second = await c.post(START, { preset: "smoke", name: "later", seeds: 1, generations: 1, procs });
    assert.equal(second.status, 202, second.text);
    await c.post(STOP, {});
    const stopped = await idle(c);
    assert.equal(stopped.last.outcome, "stopped");
    assert.equal(stopped.last.sweep, "later");
    const resumed = await c.post(START, { resume: "later", procs });
    assert.equal(resumed.status, 202, resumed.text);
    assert.equal(resumed.data.sweep.resumed, true);
    const end = await idle(c, "the second sweep to end");
    assert.deepEqual([end.last.outcome, end.last.sweep], ["finished", "later"]);
    const later = (await anon.get("/api/lab/sweeps")).data.sweeps.find((s) => s.name === "later");
    assert.equal(later.progress.complete, true);
    assert.equal(fs.existsSync(`${srv.env.labDbPath}.lock`), false, "nothing is left locked");
    await sleep(50);
  } finally {
    await srv.close();
  }
});
