import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { SandboxPool, strategyKey } from "../src/sandbox/pool.js";
import { faulting, poisoner, rejected, victim, victimMem, working } from "./fixtures.js";
import { callLate, checkLate, retryLate } from "./helpers.js";

const matches = (pattern, text) => new RegExp(pattern).test(text);

const view = (over = {}) => ({
  t: 0,
  world: { width: 3000, height: 3000 },
  me: { id: "a1b2c3d", x: 1500, y: 1500, mass: 100, cells: [{ id: 1, x: 1500, y: 1500, mass: 100, vx: 0, vy: 0 }] },
  blobs: [],
  food: [],
  events: [],
  ...over,
});

const call = (source, { mem = "{}", seed = 1, v = view() } = {}) => ({ key: strategyKey(source), source, view: v, mem, seed });
const runOne = async (pool, source, opts) => (await pool.run([call(source, opts)]))[0];
// for tests that expect the call to succeed: a call that merely ran late on a busy machine is repeated
const runOk = (pool, source, opts) => retryLate(() => runOne(pool, source, opts), callLate);
const checkOk = (pool, source) => retryLate(() => pool.check(source), checkLate);

const spin = 'NAME = "spin"\ndef tick(view, mem, rng):\n    while True:\n        pass\n';
// sum() over a huge range is C code that never checks for interrupts: only the pool can stop it
const stuck = 'NAME = "stuck"\ndef tick(view, mem, rng):\n    sum(range(10 ** 12))\n    return None\n';
const fine = 'import math\nNAME = "fine"\ndef tick(view, mem, rng):\n    mem["n"] = mem.get("n", 0) + 1\n    return {"move": math.pi}\n';

let pool;
before(async () => {
  pool = new SandboxPool({ size: 2 });
  await pool.start();
  // both processes, so tests that rely on two are not racing a boot
  while (pool.stats().ready < 2) await new Promise((r) => setTimeout(r, 100));
});
after(() => pool.close());

test("every hostile strategy is rejected at upload, with a useful message", async () => {
  for (const c of rejected) {
    const res = await pool.validate(c.source);
    assert.equal(res.ok, false, `${c.name} was accepted`);
    const text = res.errors.map((e) => e.message).join(" | ");
    assert.ok(matches(c.match, text), `${c.name}: wanted /${c.match}/ but got ${text}`);
    assert.ok(res.errors.every((e) => Number.isInteger(e.line) && Number.isInteger(e.col)));
  }
});

test("strategies that pass upload but misbehave fail the dry run with a clear error", async () => {
  for (const c of faulting) {
    const res = await pool.check(c.source);
    assert.equal(res.ok, false, `${c.name} passed`);
    assert.equal(res.errors.length, 0, `${c.name} should pass the static checks: ${JSON.stringify(res.errors)}`);
    assert.equal(res.run.ok, false);
    assert.ok(matches(c.match, res.run.error), `${c.name}: wanted /${c.match}/ but got ${res.run.error}`);
  }
});

test("legitimate strategies work and produce the expected results", async () => {
  for (const c of working) {
    const res = await checkOk(pool, c.source);
    assert.equal(res.ok, true, `${c.name}: ${JSON.stringify(res)}`);
    const r = await runOk(pool, c.source);
    assert.equal(r.ok, true, `${c.name}: ${JSON.stringify(r)}`);
    if (c.mem) assert.deepEqual(JSON.parse(r.mem), c.mem, c.name);
    if (c.prints) assert.deepEqual(r.prints, c.prints, c.name);
    if ("action" in c) assert.deepEqual(r.action, c.action, c.name);
  }
});

test("spare takes the owner ids a strategy was shown, exactly as they were", async () => {
  const blob = (owner, mass) => ({ owner, x: 1600, y: 1500, mass, vx: 0, vy: 0 });
  const v = view({ blobs: [blob("o1abcde", 10), blob("o2fghij", 500), blob("o3klmno", 12)] });
  const source = 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"move": 0.5, "spare": [b.owner for b in view.blobs if b.mass < 100]}\n';
  const r = await runOk(pool, source, { v });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.action, { move: 0.5, spare: ["o1abcde", "o3klmno"] });
});

test("check reports the name, timing, action and print output", async () => {
  const res = await checkOk(pool, 'NAME = "Reporter"\ndef tick(view, mem, rng):\n    print("hi", view.me.mass)\n    return {"eject": 0.5}\n');
  assert.equal(res.ok, true);
  assert.equal(res.name, "Reporter");
  assert.equal(res.run.ok, true);
  assert.ok(res.run.ms >= 0 && res.run.ms < 10);
  assert.deepEqual(res.run.action, { eject: 0.5 });
  assert.equal(res.run.prints[0], "hi 100");
  assert.equal(res.run.error, null);
});

test("mem passes from call to call as text, and is the engine's, not the strategy's", async () => {
  let mem = "{}";
  for (let n = 1; n <= 3; n++) {
    const r = await runOk(pool, fine, { mem });
    assert.equal(r.ok, true);
    assert.equal(JSON.parse(r.mem).n, n);
    mem = r.mem;
  }
  const rebinding = 'NAME = "r"\ndef tick(view, mem, rng):\n    mem = {"changed": True}\n    return None\n';
  const r = await runOne(pool, rebinding, { mem: '{"keep":1}' });
  assert.equal(r.mem, '{"keep":1}');
});

test("the same seed gives the same random numbers, and different calls differ", async () => {
  const src = 'NAME = "dice"\ndef tick(view, mem, rng):\n    return {"move": rng.random()}\n';
  const a = await runOne(pool, src, { seed: 5 });
  const b = await runOne(pool, src, { seed: 5 });
  const c = await runOne(pool, src, { seed: 6 });
  assert.equal(a.action.move, b.action.move);
  assert.notEqual(a.action.move, c.action.move);
});

test("a runaway loop is interrupted quickly and the process keeps serving", async () => {
  const before = pool.stats();
  const t0 = performance.now();
  const r = await runOne(pool, spin);
  const took = performance.now() - t0;
  assert.equal(r.ok, false);
  assert.equal(r.kind, "timeout");
  assert.ok(took < 250, `took ${took} ms`);
  const after = pool.stats();
  assert.equal(after.restarts, before.restarts, "no restart was needed");
  assert.equal((await runOk(pool, fine)).ok, true);
});

test("try/finally and except Exception can't swallow the interrupt", async () => {
  const sources = [
    'NAME = "t1"\ndef tick(view, mem, rng):\n    try:\n        while True:\n            pass\n    finally:\n        while True:\n            pass\n',
    'NAME = "t2"\ndef tick(view, mem, rng):\n    while True:\n        try:\n            while True:\n                pass\n        except Exception:\n            pass\n',
    'NAME = "t3"\ndef tick(view, mem, rng):\n    try:\n        while True:\n            pass\n    finally:\n        return {"move": 1.0}\n',
  ];
  for (const source of sources) {
    const t0 = performance.now();
    const r = await runOne(pool, source);
    assert.equal(r.ok, false, source);
    assert.equal(r.kind, "timeout");
    assert.ok(performance.now() - t0 < 400);
  }
});

test("a slow call is a fault even if it finishes", async () => {
  const slow = 'NAME = "slow"\ndef tick(view, mem, rng):\n    i = 0\n    while i < 400000:\n        i += 1\n    return None\n';
  const r = await runOne(pool, slow);
  assert.equal(r.ok, false);
  assert.equal(r.kind, "timeout");
});

test("one strategy can't damage the modules another one imports", async () => {
  const solo = new SandboxPool({ size: 1 });
  await solo.start();
  try {
    for (let i = 0; i < 2; i++) assert.equal((await runOk(solo, poisoner)).ok, true);
    const r = await runOk(solo, victim);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(JSON.parse(r.mem), victimMem);
  } finally {
    solo.close();
  }
});

test("module-level state does not survive from one call to the next", async () => {
  const writer = 'NAME = "w"\nSECRET = []\ndef tick(view, mem, rng):\n    SECRET.append(1)\n    mem["n"] = len(SECRET)\n    return None\n';
  for (let i = 0; i < 3; i++) {
    const r = await runOne(pool, writer);
    assert.equal(JSON.parse(r.mem).n, 1, "module state is rebuilt for every call");
  }
});

test("print output is capped per call", async () => {
  const noisy = 'NAME = "noisy"\ndef tick(view, mem, rng):\n    for i in range(500):\n        print("x" * 1000)\n    return None\n';
  const r = await runOk(pool, noisy);
  assert.equal(r.ok, true);
  assert.equal(r.prints.length, 10);
  assert.ok(r.prints.every((l) => l.length <= 200));
});

test("200 calls on a packed view finish promptly across the pool", async () => {
  const packed = view({
    blobs: Array.from({ length: 100 }, (_, i) => ({ owner: `o${i % 30}`, x: 1400 + i * 3, y: 1450 + i * 2, mass: 30 + i, vx: 1, vy: -1 })),
    food: Array.from({ length: 60 }, (_, i) => ({ x: 1500 + i * 5, y: 1500 - i * 4, mass: 1 })),
  });
  const calls = Array.from({ length: 200 }, (_, i) => call(fine, { v: packed, seed: i }));
  const t0 = performance.now();
  const results = await pool.run(calls);
  const took = performance.now() - t0;
  // The 10 ms limit is wall-clock time, so on a busy machine the odd call can run late. Anything
  // other than a late call, or more than a few of them, is a real problem.
  const failed = results.filter((r) => !r.ok);
  assert.ok(failed.every((r) => r.kind === "timeout"), JSON.stringify(failed.find((r) => r.kind !== "timeout")));
  assert.ok(failed.length <= 10, `${failed.length} of 200 calls ran late`);
  assert.ok(took < 1500, `200 calls took ${took} ms (about 100 ms when the machine is idle)`);
});

test("a source evicted from a process is sent again on demand", async () => {
  const proc = pool.procs[0];
  proc.loaded.add(strategyKey(fine)); // pretend it is cached when it is not
  pool.procs[1].loaded.add(strategyKey(fine));
  const results = await pool.run(Array.from({ length: 8 }, (_, i) => call(fine, { seed: i })));
  assert.ok(results.every((r) => r.ok || callLate(r)), JSON.stringify(results.find((r) => !r.ok && !callLate(r))));
});

test("a call that can't be interrupted is found, blamed and its process replaced", { timeout: 90_000 }, async () => {
  const p = new SandboxPool({ size: 2 });
  await p.start();
  while (p.stats().ready < 2) await new Promise((r) => setTimeout(r, 100));
  try {
    const calls = [call(fine, { seed: 1 }), call(stuck, { seed: 2 }), call(fine, { seed: 3 }), call(fine, { seed: 4 })];
    const t0 = performance.now();
    const results = await p.run(calls);
    const took = performance.now() - t0;
    assert.equal(results[1].ok, false);
    assert.equal(results[1].kind, "hang");
    assert.equal(results[1].fatal, true);
    // the blame must land on the stuck call alone; an innocent call may at worst have run late
    for (const i of [0, 2, 3]) assert.ok(results[i].ok || callLate(results[i]), `innocent call ${i}: ${JSON.stringify(results[i])}`);
    // Finding the culprit includes booting a replacement process: about 3 s on an idle machine, 6 s or
    // more on a saturated one. The point is that the stuck call can't hold the pool forever.
    assert.ok(took < 30_000, `took ${took} ms`);
    assert.ok(p.stats().hangs >= 1);

    // the pool recovers: the killed process comes back and serves
    const deadline = Date.now() + 30_000;
    while (p.stats().ready < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    assert.equal(p.stats().ready, 2);
    assert.equal((await runOk(p, fine)).ok, true);
  } finally {
    p.close();
  }
});

test("check() on an uninterruptible strategy returns instead of hanging", { timeout: 90_000 }, async () => {
  const p = new SandboxPool({ size: 1 });
  await p.start();
  try {
    const res = await p.check(stuck);
    assert.equal(res.ok, false);
    assert.equal(res.run.ok, false);
    assert.match(res.run.error, /restarted|did not finish/);
  } finally {
    p.close();
  }
});

test("a process that dies mid-call is replaced and its calls are retried", { timeout: 90_000 }, async () => {
  const p = new SandboxPool({ size: 2 });
  await p.start();
  while (p.stats().ready < 2) await new Promise((r) => setTimeout(r, 100));
  try {
    const calls = Array.from({ length: 40 }, (_, i) => call(fine, { seed: i }));
    const running = p.run(calls);
    p.procs[0].child.kill("SIGKILL");
    const results = await running;
    // no call is lost with the dead process; one that merely ran late on a busy machine doesn't count
    assert.deepEqual(results.filter((r) => !r.ok && !callLate(r)), []);
    assert.ok(results.filter((r) => r.ok).length >= 35, "nearly every call is answered");
    assert.ok(p.stats().restarts >= 1);
  } finally {
    p.close();
  }
});

test("a process that has grown past the limit is replaced after it answers", { timeout: 90_000 }, async () => {
  // a limit below the ~175 MB a fresh process needs, so the first answer triggers the replacement
  const p = new SandboxPool({ size: 1, maxRssMB: 100 });
  await p.start();
  try {
    const first = await runOk(p, fine);
    assert.equal(first.ok, true, "the answer still arrives");
    assert.ok(p.stats().recycled >= 1);
    const deadline = Date.now() + 30_000;
    while (p.stats().ready < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    assert.equal(p.stats().ready, 1, "a fresh process takes over");
    assert.equal((await runOk(p, fine)).ok, true);
  } finally {
    p.close();
  }
});

test("a call that allocates a lot is faulted, and the pool keeps answering", async () => {
  // Pointers are 4 bytes in WebAssembly: this list is about 80 MB, built in one step that can't be
  // interrupted. Normally it takes ~20 ms and the call is reported late ("timeout"). If the machine is so
  // busy that it outlasts the pool's backstop, the process is killed and reported as a "hang". Both are faults.
  const hog = 'NAME = "hog"\ndef tick(view, mem, rng):\n    x = [0] * (2 * 10 ** 7)\n    return None\n';
  const r = await runOne(pool, hog);
  assert.equal(r.ok, false);
  assert.ok(["timeout", "hang"].includes(r.kind), JSON.stringify(r));
  assert.equal((await runOk(pool, fine)).ok, true, "the other process, or the replacement, still answers");
});

test("an absurd allocation fails cleanly", async () => {
  const huge = 'NAME = "huge"\ndef tick(view, mem, rng):\n    x = [0] * (10 ** 10)\n    return None\n';
  const r = await runOne(pool, huge);
  assert.equal(r.ok, false);
  assert.match(r.error, /Error/);
  assert.equal((await runOk(pool, fine)).ok, true);
});

test("run() gives up on calls that don't finish in time and reports them as skipped", { timeout: 60_000 }, async () => {
  const p = new SandboxPool({ size: 1 });
  await p.start();
  try {
    const calls = Array.from({ length: 400 }, (_, i) => call(fine, { seed: i }));
    const results = await p.run(calls, { timeoutMs: 5 });
    assert.equal(results.length, 400);
    assert.ok(results.some((r) => r.kind === "skipped"));
    assert.ok(results.every((r) => r !== undefined));
  } finally {
    p.close();
  }
});
