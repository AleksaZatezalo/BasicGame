import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { main } from "../src/cli.js";
import { tiny } from "./helpers.js";

function session() {
  const out = [];
  const err = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-cli-"));
  return {
    out,
    err,
    db: path.join(dir, "lab.sqlite"),
    io: { out: (s) => out.push(String(s)), err: (s) => err.push(String(s)), progressEveryMs: 1e12 },
    text: () => out.join("\n"),
    clean: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const config = tiny();

test("presets lists what each preset is, from the config", async () => {
  const s = session();
  assert.equal(await main(["presets"], s.io), 0);
  const rows = s.text().split("\n").map((l) => l.trim().split(/\s{2,}/));
  assert.deepEqual(rows[1], ["smoke", "4 (corners)", "2", "5", "40"]);
  assert.deepEqual(rows[2], ["pilot", "4 (corners)", "10", "50", "2000"]);
  assert.deepEqual(rows[3], ["full", "25 (all)", "30", "200", "150000"]);
  s.clean();
});

test("with nothing to do it says how to use it, and an unknown command is an error", async () => {
  const s = session();
  assert.equal(await main([], s.io), 1);
  assert.match(s.text(), /Usage: node experiments\/src\/cli\.js <command>/);
  assert.match(s.text(), /run <preset>/);
  const h = session();
  assert.equal(await main(["run", "--help"], h.io), 0);
  const u = session();
  assert.equal(await main(["jump"], u.io), 1);
  assert.match(u.err.join("\n"), /unknown command "jump"/);
  for (const x of [s, h, u]) x.clean();
});

test("a run needs a preset that exists, and a sweep with a changed preset needs a name of its own", async () => {
  const s = session();
  const fails = async (argv, pattern) => {
    s.err.length = 0;
    assert.equal(await main([...argv, "--db", s.db], s.io, config), 1, argv.join(" "));
    assert.match(s.err.join("\n"), pattern, argv.join(" "));
  };
  await fails(["run"], /run needs a preset: smoke, pilot, full/);
  await fails(["run", "huge"], /unknown preset "huge"/);
  await fails(["run", "smoke", "--seeds", "3"], /needs a name of its own: add --name/);
  await fails(["run", "smoke", "--generations", "3"], /add --name/);
  await fails(["run", "smoke", "--name", "x", "--seeds", "0"], /--seeds must be a whole number of at least 1/);
  await fails(["run", "smoke", "--name", "x", "--workers", "many"], /--workers must be a whole number/);
  await fails(["run", "smoke", "--name"], /--name needs a value/);
  await fails(["run", "smoke", "--name", "x", "--cells", "some"], /"all" or "corners"/);
  assert.equal(fs.existsSync(s.db), false, "nothing was created for a command that could not run");
  s.clean();
});

test("run, status and report: a sweep played, listed and read back", async () => {
  const s = session();
  try {
    assert.equal(await main(["run", "smoke", "--workers", "2", "--db", s.db], s.io, config), 0);
    assert.match(s.text(), /sweep "smoke": 4 cells x 2 seeds = 8 runs of 3 generations \(24 generations\), 2 workers, commit [0-9a-f]{10}/);
    assert.match(s.text(), /finished: 8\/8 runs complete, 0 errors/);

    s.out.length = 0;
    assert.equal(await main(["run", "smoke", "--db", s.db], s.io, config), 0);
    assert.match(s.text(), /continuing sweep "smoke"/);
    assert.match(s.text(), /finished: 8\/8 runs complete, 0 errors/);

    s.out.length = 0;
    assert.equal(await main(["status", "--db", s.db], s.io), 0);
    const [header, row] = s.text().split("\n").map((l) => l.trim().split(/\s+/));
    assert.deepEqual(header.slice(0, 5), ["name", "preset", "runs", "generations", "state"]);
    assert.deepEqual(row.slice(0, 5), ["smoke", "smoke", "8/8", "24/24", "idle"]);

    s.out.length = 0;
    assert.equal(await main(["report", "--db", s.db], s.io), 0);
    const text = s.text();
    assert.match(text, /neutral baseline: 0\.250/);
    assert.match(text, /95% percentile bootstrap over seeds/);
    assert.match(text, /TFT share, mean \[95% CI over seeds\]/);
    const lines = text.split("\n");
    assert.equal(lines.filter((l) => /^(0|1)\s+(15|240)\s/.test(l)).length, 4, "a row for each of the four cells");
    assert.ok(lines.every((l) => !/predict|conclu|survives|cooperation (is|will)/i.test(l)), "numbers, not conclusions");

    s.out.length = 0;
    assert.equal(await main(["report", "--format", "csv", "--db", s.db], s.io), 0);
    const csv = s.text().split("\n").map((l) => l.split(","));
    assert.equal(csv.length, 5);
    const head = csv[0];
    for (const col of ["kill_gain", "mean_partnership_s", "share:TFT", "share:TFT_lo", "share:TFT_hi", "w", "threshold", "w_minus_threshold", "ended_betrayal", "gift_rate", "mean_fitness"]) assert.ok(head.includes(col), col);
    assert.ok(csv.every((r) => r.length === head.length), "every row has every column");
    const at = (r, col) => csv[r][head.indexOf(col)];
    assert.deepEqual(csv.slice(1).map((r) => [r[1], r[2]]), [["0", "15"], ["0", "240"], ["1", "15"], ["1", "240"]]);
    assert.equal(at(1, "runs_complete"), "2");
    assert.ok(Number(at(1, "share:TFT")) >= 0 && Number(at(1, "share:TFT")) <= 1);

    s.out.length = 0;
    assert.equal(await main(["report", "--format", "json", "--db", s.db], s.io), 0);
    const json = JSON.parse(s.text());
    assert.equal(json.cells.length, 4);
    assert.equal(json.sweep.progress.runsComplete, 8);
    assert.equal(json.sweep.baseline, 0.25);
  } finally {
    s.clean();
  }
});

test("a report of a sweep that is not there is an error that says what is", async () => {
  const s = session();
  try {
    assert.equal(await main(["status", "--db", s.db], s.io), 1, "no database yet: it cannot be read");
    assert.equal(await main(["run", "smoke", "--name", "first", "--seeds", "1", "--generations", "1", "--workers", "1", "--db", s.db], s.io, config), 0);
    s.err.length = 0;
    assert.equal(await main(["report", "--sweep", "second", "--db", s.db], s.io), 1);
    assert.match(s.err.join("\n"), /no sweep called "second" .*there are: first/);
    s.out.length = 0;
    assert.equal(await main(["report", "--db", s.db], s.io), 0, "the only one, or the latest, if none is named");
    assert.match(s.text(), /sweep "first"/);
  } finally {
    s.clean();
  }
});

test("the real presets are what the cli runs: the smoke preset's plan is four cells, two seeds, five generations", async () => {
  const s = session();
  assert.equal(await main(["presets"], s.io, CONFIG), 0);
  assert.match(s.text(), /smoke\s+4 \(corners\)\s+2\s+5\s+40/);
  s.clean();
});
