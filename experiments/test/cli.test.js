// The command line, run as a user would run it, with a database of its own.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLI = new URL("../src/cli.js", import.meta.url).pathname;
const exec = (args, env = {}) =>
  new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, timeout: 120000 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-cli-"));
const db = path.join(dir, "lab.db");

test("with no command, or help, it says what it can do and what the presets are", async () => {
  for (const args of [[], ["help"]]) {
    const r = await exec(args);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /sweep\s+--preset smoke\|pilot\|full/);
    assert.match(r.stdout, /smoke \(corners, 2 seeds, 5 generations\)/);
    assert.match(r.stdout, /full \(grid, 30 seeds, 200 generations\)/);
  }
  const unknown = await exec(["dance"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stdout, /Usage/);
});

test("it refuses what it cannot do, in words", async () => {
  assert.match((await exec(["sweep", "--preset", "enormous", "--db", db])).stderr, /no preset called enormous/);
  assert.match((await exec(["sweep", "--db", db])).stderr, /preset or its own axes/);
  assert.match((await exec(["sweep", "--preset", "smoke", "--seeds", "0", "--db", db])).stderr, /--seeds must be a whole number/);
  assert.match((await exec(["sweep", "--preset", "smoke", "--procs", "many", "--db", db])).stderr, /--procs must be a whole number/);
  assert.equal((await exec(["sweep", "--preset", "smoke", "--seeds", "0", "--db", db])).code, 2);
  assert.match((await exec(["report", "--db", path.join(dir, "none.db")])).stderr, /unable to open|error/i);
});

test("a sweep runs, can be asked about while it is stored, and asking it to run again does nothing", async () => {
  const ran = await exec(["sweep", "--preset", "smoke", "--seeds", "1", "--generations", "1", "--procs", "4", "--db", db]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.match(ran.stdout, /smoke: 4 runs \(4 new\)/);
  assert.match(ran.stdout, /finished after .*: 4 runs completed in this session/);

  const status = await exec(["status", "--db", db]);
  assert.match(status.stdout, /smoke\s+complete\s+4\/4 runs, 4\/4 generations/);
  assert.match(status.stdout, /killerGain\s+meanPartnership\s+seeds done/);

  const table = await exec(["report", "--db", db]);
  assert.match(table.stdout, /reciprocity survival = mean TFT share over the last 1 of 1 generations/);
  assert.match(table.stdout, /neutral baseline 0\.200/, "one in five: the number of strategies, not a number written down");
  assert.match(table.stdout, /TFT share \(survival\)/);

  const json = JSON.parse((await exec(["report", "--db", db, "--format", "json"])).stdout);
  assert.equal(json.baseline, 0.2);
  assert.equal(json.cells.length, 4);
  assert.deepEqual(json.cells.map((c) => [c.killerGain, c.meanPartnership]), [[0, 15], [1, 15], [0, 240], [1, 240]]);
  for (const c of json.cells) {
    assert.equal(c.seedsDone, 1);
    assert.ok(c.tftShare >= 0 && c.tftShare <= 1);
    assert.ok(c.giftRate > 0);
  }

  const csv = (await exec(["report", "--db", db, "--format", "csv"])).stdout.trim().split("\n");
  assert.equal(csv.length, 5);
  assert.match(csv[0], /^killerGain,meanPartnership,seedsDone,seedsPlanned,tftShare,tftShareLo,tftShareHi/);

  const again = await exec(["sweep", "--preset", "smoke", "--seeds", "1", "--generations", "1", "--db", db]);
  assert.equal(again.code, 0);
  assert.match(again.stdout, /0 runs completed in this session/);

  const different = await exec(["sweep", "--preset", "smoke", "--seeds", "2", "--generations", "1", "--db", db]);
  assert.equal(different.code, 2);
  assert.match(different.stderr, /already exists with a different config/);
});

test("the database is where $LAB_DB_PATH says when --db is not given, and axes can be given by hand, with 'inf' for never", async () => {
  const other = path.join(dir, "other.db");
  const ran = await exec(["sweep", "--name", "custom", "--killer-gain", "0,1", "--mean-partnership", "15,inf", "--seeds", "1", "--generations", "1", "--procs", "4"], { LAB_DB_PATH: other });
  assert.equal(ran.code, 0, ran.stderr);
  const json = JSON.parse((await exec(["report", "--format", "json"], { LAB_DB_PATH: other })).stdout);
  assert.equal(json.sweep.name, "custom");
  assert.deepEqual(json.cells.map((c) => c.meanPartnership), [15, 15, "never", "never"]);
  assert.match((await exec(["status", "--name", "nothing"], { LAB_DB_PATH: other })).stdout, /no sweep called nothing/);
});

test("a sweep will not start while another holds the results file, takes the file over once that has gone, and leaves no lock behind", { timeout: 60_000 }, async () => {
  const locked = path.join(dir, "locked.db");
  const helper = new URL("./lock-runner.js", import.meta.url).pathname;
  const holder = spawn(process.execPath, [helper, locked, "60000"], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const refused = await exec(["sweep", "--preset", "smoke", "--seeds", "1", "--generations", "1", "--db", locked]);
    assert.equal(refused.code, 2);
    assert.match(refused.stderr, new RegExp(`already running on these results \\("from ${holder.pid}"\\) \\(started from the test, process ${holder.pid}`));
    assert.match(refused.stderr, /If none is, delete .*locked\.db\.lock/);
    assert.equal(fs.existsSync(locked), false, "nothing was made");
  } finally {
    holder.kill("SIGKILL");
    await new Promise((resolve) => (holder.exitCode !== null || holder.signalCode !== null ? resolve() : holder.once("exit", resolve)));
  }
  const ran = await exec(["sweep", "--preset", "smoke", "--seeds", "1", "--generations", "1", "--procs", "4", "--db", locked]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(fs.existsSync(`${locked}.lock`), false, "the lock is let go when the sweep is done");
  const failing = await exec(["sweep", "--preset", "smoke", "--seeds", "2", "--generations", "1", "--db", locked]);
  assert.equal(failing.code, 2, "a sweep that cannot continue says so");
  assert.equal(fs.existsSync(`${locked}.lock`), false, "and lets the lock go then too");
});
