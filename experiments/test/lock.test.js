// One sweep at a time on a results file.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acquireLock, holderOf, LockHeld, lockPath } from "../src/lock.js";

const HELPER = fileURLToPath(new URL("./lock-runner.js", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-lock-"));
let counter = 0;
const fresh = () => path.join(dir, `lab${++counter}.db`);
const read = (db) => JSON.parse(fs.readFileSync(lockPath(db), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A process that stays alive until it is killed, with `args` in its command line (where a holder's name is looked for). */
function idle(...args) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ...args], { stdio: "ignore" });
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  return { pid: child.pid, kill: () => new Promise((resolve) => (gone() ? resolve() : (child.once("exit", resolve), child.kill("SIGKILL")))) };
}
/** Run lock-runner.js; resolves with what it printed once it has said so, and a way to let it go. */
function tryLock(db, hold = 300) {
  const child = spawn(process.execPath, [HELPER, db, String(hold)], { stdio: ["ignore", "pipe", "inherit"] });
  const said = new Promise((resolve) => child.stdout.once("data", (d) => resolve(String(d).trim())));
  const done = new Promise((resolve) => child.once("exit", resolve));
  return { pid: child.pid, said, done };
}

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the lock says who holds it, and is gone when it is let go", () => {
  const db = fresh();
  assert.equal(lockPath(db), `${db}.lock`);
  assert.equal(holderOf(db), null);
  const lock = acquireLock(db, { via: "command line", sweep: "pilot" });
  const body = read(db);
  assert.deepEqual([body.pid, body.via, body.sweep], [process.pid, "command line", "pilot"]);
  assert.match(body.startedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(holderOf(db), { pid: process.pid, via: "command line", sweep: "pilot", startedAt: body.startedAt }, "a reader is not given the token");
  lock.release();
  assert.equal(fs.existsSync(lockPath(db)), false);
  assert.equal(holderOf(db), null);
  lock.release();
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(path.basename(db))), [], "nothing else is left beside it");
});

test("a second sweep in the same process is refused with the first's details, and can have the lock once it is released", () => {
  const db = fresh();
  const first = acquireLock(db, { via: "website", sweep: "a" });
  assert.throws(
    () => acquireLock(db, { via: "command line", sweep: "b" }),
    (e) => e instanceof LockHeld && e.holder.sweep === "a" && e.holder.via === "website" && e.file === lockPath(db) && /already running on these results \("a"\) \(started from the website, process \d+, at 20/.test(e.message) && !e.message.includes(dir),
  );
  first.release();
  acquireLock(db, { sweep: "b" }).release();
});

test("a database that is not a file has no lock to take", () => {
  const a = acquireLock(":memory:", { sweep: "x" });
  const b = acquireLock(":memory:", { sweep: "y" });
  assert.equal(holderOf(":memory:"), null);
  assert.equal(lockPath(":memory:"), null);
  assert.deepEqual([lockPath(null), lockPath(undefined), lockPath("")], [null, null, null]);
  assert.equal(holderOf(null), null);
  a.release();
  b.release();
});

test("a lock held by another process of the lab refuses the second, and is taken over when that process has gone", { timeout: 20_000 }, async () => {
  const db = fresh();
  const holder = idle("some/dir/experiments/src/runner.js");
  try {
    fs.writeFileSync(lockPath(db), JSON.stringify({ pid: holder.pid, via: "command line", sweep: "theirs", startedAt: "2026-01-01T00:00:00.000Z", token: "t" }));
    assert.deepEqual(holderOf(db), { pid: holder.pid, via: "command line", sweep: "theirs", startedAt: "2026-01-01T00:00:00.000Z" });
    assert.throws(() => acquireLock(db, { sweep: "mine" }), (e) => e instanceof LockHeld && e.holder.pid === holder.pid && /"theirs"/.test(e.message));
    assert.equal(read(db).sweep, "theirs", "the lock is left alone");
    await holder.kill();
    assert.equal(holderOf(db), null, "a stale lock is not a holder");
    assert.equal(fs.existsSync(lockPath(db)), true, "and asking does not remove it");
    const mine = acquireLock(db, { sweep: "mine" });
    assert.equal(read(db).sweep, "mine");
    mine.release();
  } finally {
    await holder.kill();
  }
});

test("a process number that has been given to something else is not a holder", { skip: process.platform !== "linux" && "reads /proc", timeout: 20_000 }, async () => {
  const db = fresh();
  const other = idle("something-else.js");
  try {
    fs.writeFileSync(lockPath(db), JSON.stringify({ pid: other.pid, via: "command line", sweep: "old", startedAt: "2026-01-01T00:00:00.000Z", token: "t" }));
    assert.equal(holderOf(db), null, "alive, but not a process of the lab");
    acquireLock(db, { sweep: "new" }).release();
  } finally {
    await other.kill();
  }
});

test("a lock that names this very process, or nothing sensible, or is not even JSON, is stale", () => {
  const db = fresh();
  for (const body of [JSON.stringify({ pid: process.pid, sweep: "left over" }), JSON.stringify({ pid: "12", sweep: "x" }), JSON.stringify({ pid: -4 }), JSON.stringify({}), JSON.stringify(null), JSON.stringify([1]), "not json", "", "{"]) {
    fs.writeFileSync(lockPath(db), body);
    assert.equal(holderOf(db), null, body);
    const lock = acquireLock(db, { sweep: "fresh" });
    assert.equal(read(db).sweep, "fresh", body);
    lock.release();
  }
});

test("only a lock that is still its own is removed when it is let go", () => {
  const db = fresh();
  const lock = acquireLock(db, { sweep: "mine" });
  fs.writeFileSync(lockPath(db), JSON.stringify({ pid: 1, sweep: "taken over", token: "someone else's" }));
  lock.release();
  assert.equal(read(db).sweep, "taken over");
  fs.rmSync(lockPath(db));
});

test("where a filesystem will not make links, the lock is made by creating it, and is still never made twice", () => {
  const db = fresh();
  const refuse = () => {
    throw Object.assign(new Error("not permitted"), { code: "EPERM" });
  };
  const lock = acquireLock(db, { sweep: "no links" }, { link: refuse });
  assert.equal(read(db).sweep, "no links");
  assert.throws(() => acquireLock(db, { sweep: "second" }, { link: refuse }), LockHeld);
  lock.release();
  const exists = () => {
    throw Object.assign(new Error("exists"), { code: "EEXIST" });
  };
  const holder = idle("experiments/src/cli.js");
  try {
    fs.writeFileSync(lockPath(db), JSON.stringify({ pid: holder.pid, sweep: "theirs", token: "t" }));
    assert.throws(() => acquireLock(db, {}, { link: exists }), LockHeld);
  } finally {
    holder.kill();
    fs.rmSync(lockPath(db), { force: true });
  }
});

test("when processes ask at the same moment, exactly one gets the lock, and the others are told who has it", { timeout: 30_000 }, async () => {
  const db = fresh();
  const runners = Array.from({ length: 6 }, () => tryLock(db, 1200));
  const said = await Promise.all(runners.map((r) => r.said));
  assert.equal(said.filter((s) => s === "won").length, 1, said.join(" | "));
  const winner = runners[said.indexOf("won")];
  for (const s of said.filter((x) => x !== "won")) assert.equal(s, `held ${winner.pid}`);
  await Promise.all(runners.map((r) => r.done));
  assert.equal(fs.existsSync(lockPath(db)), false, "the winner let it go on its way out");
  const again = tryLock(db, 0);
  assert.equal(await again.said, "won", "and it can be taken again");
  await again.done;
});

test("a process that is killed leaves a lock that the next one takes over", { timeout: 30_000 }, async () => {
  const db = fresh();
  const holder = tryLock(db, 60_000);
  assert.equal(await holder.said, "won");
  process.kill(holder.pid, "SIGKILL");
  await holder.done;
  assert.equal(fs.existsSync(lockPath(db)), true, "nothing was there to clean up");
  await sleep(20);
  assert.equal(holderOf(db), null);
  const next = tryLock(db, 0);
  assert.equal(await next.said, "won");
  await next.done;
});
