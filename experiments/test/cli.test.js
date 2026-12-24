// The command line, run as a user would run it, with a database of its own.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXPERIMENT } from "@arena/shared";
import { LabStore } from "../src/store.js";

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
    assert.match(r.stdout, /sweep\s+--preset smoke\|pilot\|full\|longterm /);
    assert.deepEqual(Object.keys(EXPERIMENT.sweep.presets), ["smoke", "pilot", "full", "longterm"], "the line above is the config's presets, in order");
    assert.match(r.stdout, /smoke \(corners, 2 seeds, 5 generations\)/);
    assert.match(r.stdout, /full \(grid, 30 seeds, 200 generations\)/);
    assert.match(r.stdout, /pilot \(killerGain \[0, 0\.05, 1\] x meanPartnershipSeconds \[15, 240\], 10 seeds, 100 generations\)/);
    assert.match(r.stdout, /longterm \(killerGain \[0, 1\] x meanPartnershipSeconds \[2400\], 10 seeds, 100 generations\)/);
    assert.doesNotMatch(r.stdout, /\[object Object\]/);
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
  assert.match(csv[0], /^killerGain,meanPartnership,seedsDone,seedsPlanned,interval,tftShare,tftShareLo,tftShareHi/);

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

// ---- what an interval is called ------------------------------------------------------------------------

const NAMES = Object.keys(EXPERIMENT.strategies);

// A sweep of made-up numbers with 5 seeds planned in each cell, for the words of the report. `finished` says how many seeds of each
// cell ("gain|length") have stored both their generations. Each seed's TFT share is different, so that a range has some width.
function madeUpSweep(store, name, finished) {
  const cells = Object.keys(finished).map((key) => key.split("|").map(Number));
  const config = {
    axes: { killerGain: [...new Set(cells.map(([g]) => g))], meanPartnershipSeconds: [...new Set(cells.map(([, l]) => l))] },
    seeds: 5,
    generations: 2,
    engine: { eject: { giftBenefit: 24, giftCost: 12 } },
    experiment: { strategies: NAMES.map((n) => ({ name: n })), population: 100, generationSeconds: 300, timeoutSeconds: 30 },
  };
  const id = store.createSweep({ name, preset: null, config, git: { commit: "c0ffee", dirty: false } });
  store.ensureRuns(id, cells.flatMap(([g, l]) => [1, 2, 3, 4, 5].map((seed) => ({ killerGain: g, meanPartnership: l, seed, generations: 2, config: {}, labels: [0] }))), "c0ffee");
  for (const run of store.pendingRuns(id)) {
    if (run.seed > finished[`${run.killerGain}|${run.meanPartnership}`]) continue;
    const tft = 14 + 2 * run.seed;
    const rest = 100 - tft;
    for (let g = 0; g < 2; g++) {
      const strategies = NAMES.map((n, k) => ({
        count: n === "TFT" ? tft : Math.floor(rest / (NAMES.length - 1)) + (k === 0 ? rest % (NAMES.length - 1) : 0),
        fitness: 100 + k,
        deaths: 0,
        kills: 0,
        betrayals: 0,
        giftsGiven: 10,
        giftsRepaid: 5,
        ejects: 10,
        foodIncome: 100,
        giftIncome: 50,
        killIncome: 0,
      }));
      store.recordGeneration(run.id, g, { strategies, partnerships: [{ reason: "separation", betrayer: 0, n: 4, durSum: 100, exchSum: 12, massSum: 2400, massN: 12 }], separations: 1, ms: 1 }, [0]);
    }
  }
}

test("a report says what its brackets are: a 95% bootstrap interval from five seeds, the range of the seeds, min-max, below that, and both where a sweep has both", async () => {
  const file = path.join(dir, "words.db");
  const store = new LabStore(file);
  madeUpSweep(store, "five", { "0|60": 5, "1|60": 5 });
  madeUpSweep(store, "three", { "0|60": 3, "1|60": 3 });
  madeUpSweep(store, "mixed", { "0|60": 5, "1|60": 3 });
  madeUpSweep(store, "single", { "0|60": 1, "1|60": 1 });
  store.close();
  const report = async (name, ...more) => (await exec(["report", "--db", file, "--name", name, ...more])).stdout;

  const five = await report("five");
  assert.match(five, /generations, with a 95% bootstrap interval over seeds; neutral baseline/);
  assert.doesNotMatch(five, /min-max/);
  const dataRows = (text) => text.split("\n").filter((l) => /^\d/.test(l));
  assert.equal(dataRows(five).length, 2);
  assert.ok(dataRows(five).every((row) => / 95% bootstrap interval /.test(row)), "and each row says so");

  const three = await report("three");
  assert.match(three, /generations, with the range of the seeds \(min-max\), as fewer than 5 seeds have finished; neutral baseline/);
  assert.doesNotMatch(three, /bootstrap/);
  assert.equal(dataRows(three).length, 2);
  assert.ok(dataRows(three).every((row) => / min-max /.test(row)));

  const mixed = await report("mixed");
  assert.match(mixed, /with a 95% bootstrap interval over seeds where 5 or more seeds have finished and the range of the seeds \(min-max\) where fewer have; neutral baseline/);
  const rows = dataRows(mixed);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /5\/5.* 95% bootstrap interval /);
  assert.match(rows[1], /3\/5.* min-max /);
  assert.doesNotMatch(rows[0], /min-max/);
  assert.doesNotMatch(rows[1], /bootstrap/);

  const single = await report("single");
  assert.match(single, /generations; neutral baseline/, "one seed has no interval to describe");
  assert.doesNotMatch(single, /bootstrap|min-max/);

  const cells = JSON.parse(await report("mixed", "--format", "json")).cells;
  assert.deepEqual(cells.map((c) => c.interval), ["bootstrap", "range"]);
  assert.deepEqual(JSON.parse(await report("single", "--format", "json")).cells.map((c) => c.interval), [null, null]);
  const three3 = JSON.parse(await report("three", "--format", "json")).cells[0];
  assert.ok(three3.tftShareLo < three3.tftShare && three3.tftShare < three3.tftShareHi);
  assert.equal(three3.tftShareLo, Math.min(...[1, 2, 3].map((seed) => (14 + 2 * seed) / 100)), "the smallest of the three seeds");
  assert.equal(three3.tftShareHi, Math.max(...[1, 2, 3].map((seed) => (14 + 2 * seed) / 100)), "and the largest");
  const csv = (await report("mixed", "--format", "csv")).trim().split("\n");
  const column = csv[0].split(",").indexOf("interval");
  assert.ok(column > 0);
  assert.deepEqual(csv.slice(1).map((line) => line.split(",")[column]), ["bootstrap", "range"]);
});

test("the settings of a sweep can be given, are reported, and sweeps can be put side by side", async () => {
  const file = path.join(dir, "settings.db");
  const common = ["--killer-gain", "0", "--mean-partnership", "2400", "--seeds", "2", "--generations", "1", "--procs", "2", "--db", file];
  const ran = await exec(["sweep", "--name", "a", "--killing", "off", "--gift-benefit", "48", "--starting-shares", "ALLC=45,ALLD=45,TFT=10", ...common]);
  assert.equal(ran.code, 0, ran.stderr);
  const report = await exec(["report", "--name", "a", "--db", file]);
  assert.match(report.stdout, /settings: killing off, starting shares ALLC 45%, ALLD 45%, TFT 10%, gift benefit 48/);
  assert.match(report.stdout, /neutral baseline 0\.333/);
  const out = path.join(dir, "side");
  const compared = await exec(["compare", "--names", "a", "--out", out, "--db", file]);
  assert.equal(compared.code, 0, compared.stderr);
  for (const end of [".svg", "-seeds.csv", "-pairs.csv"]) assert.ok(fs.existsSync(`${out}${end}`), end);

  assert.match((await exec(["sweep", "--name", "b", "--killing", ...common])).stderr, /--killing must be on or off/);
  assert.match((await exec(["sweep", "--name", "b", "--gift-benefit", "lots", ...common])).stderr, /--gift-benefit must be a number/);
  assert.match((await exec(["sweep", "--name", "b", "--starting-shares", "TFT", ...common])).stderr, /--starting-shares must be like/);
});
