import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_METRIC,
  chooseMetric,
  closeCell,
  decodeOpen,
  describeCell,
  describeSeeds,
  describeShares,
  cellShares,
  encodeOpen,
  endingsCsv,
  existingCells,
  fileName,
  findCell,
  formatCell,
  giftShareCsv,
  hasHistory,
  heatmapCsv,
  heatmapTable,
  incomeCsv,
  incomeTable,
  intervalClause,
  intervalKinds,
  intervalName,
  keyOf,
  labSearch,
  lengthCsv,
  lengthRows,
  lengthTable,
  openCell,
  parseCellKey,
  pickSweep,
  pollDelayMs,
  progressState,
  progressText,
  readLabState,
  refreshDue,
  sharedKind,
  cellStatus,
  cellValue,
  seedsText,
  sharesCsv,
  sharesGridTable,
  sharesTable,
  sweepRef,
  tableCsv,
  theoryRows,
} from "../src/lab/model.js";
import { CONCLUSION_WORDS } from "./xml.js";
import { NAMES_WITH_PREDATOR, makeDetail, makeSummary } from "./fixture.js";

// A CSV read back, as a spreadsheet would: rows of fields, with quotes undone.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"', i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") (row.push(field), (field = ""));
    else if (c === "\n") (row.push(field), rows.push(row), (row = []), (field = ""));
    else field += c;
  }
  assert.equal(field, "", "ends with a line break");
  return rows;
}
const table = (csv) => {
  const [head, ...rows] = parseCsv(csv);
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
};

const summary = makeSummary(); // 4 seeds planned, 3 finished in each cell: too few for a bootstrap
const detail = makeDetail(0.5, 60);
const six = makeSummary({ seeds: 6, finished: 6, partial: 0 }); // enough for one
const sixDetail = makeDetail(0.5, 60, { seeds: 6, finished: 6, partial: 0 });
const STATS = { confidence: 0.95, minBootstrapSeeds: 5 };

test("a cell's key reads back into its two values, 'never' included, and anything else is refused", () => {
  assert.deepEqual(parseCellKey("0.25:60"), { killerGain: 0.25, meanPartnership: 60 });
  assert.deepEqual(parseCellKey("1:never"), { killerGain: 1, meanPartnership: "never" });
  assert.deepEqual(parseCellKey("0:15"), { killerGain: 0, meanPartnership: 15 });
  for (const bad of ["", "1", "1:", ":1", "a:1", "1:b", "-1:15", "1:0", "1:-5", "1:15:3", "1:Infinity", "Infinity:15", "NaN:1", null, undefined]) assert.equal(parseCellKey(bad), null, String(bad));
  assert.equal(keyOf({ killerGain: 0.5, meanPartnership: "never" }), "0.5:never");
});

test("the open cells survive the address: kept in order, each once, no more than fit, bad ones dropped", () => {
  assert.deepEqual(decodeOpen("0:15,1:never"), ["0:15", "1:never"]);
  assert.deepEqual(decodeOpen(encodeOpen(["0.5:60", "1:240"])), ["0.5:60", "1:240"]);
  assert.deepEqual(decodeOpen("0:15,0:15,1:60"), ["0:15", "1:60"], "once each");
  assert.deepEqual(decodeOpen("0:15,junk,1:60"), ["0:15", "1:60"]);
  assert.deepEqual(decodeOpen("0:15,0.5:60,1:240"), ["0.5:60", "1:240"], "the latest two");
  assert.deepEqual(decodeOpen(""), []);
  assert.deepEqual(decodeOpen(null), []);
  assert.equal(encodeOpen([]), "");
});

test("opening a cell puts it beside the ones open, and when there is no room the one open longest goes", () => {
  assert.deepEqual(openCell([], "a"), ["a"]);
  assert.deepEqual(openCell(["a"], "b"), ["a", "b"]);
  assert.deepEqual(openCell(["a", "b"], "c"), ["b", "c"]);
  assert.deepEqual(openCell(["a", "b"], "a"), ["a", "b"], "opening one that is open changes nothing");
  assert.deepEqual(openCell(["a", "b"], "c", 3), ["a", "b", "c"]);
  assert.deepEqual(closeCell(["a", "b"], "a"), ["b"]);
  assert.deepEqual(closeCell(["a"], "z"), ["a"]);
});

test("open cells that the sweep does not have are dropped, and cells are found by key", () => {
  assert.deepEqual(existingCells(summary, ["0:15", "9:9", "1:240"]), ["0:15", "1:240"]);
  assert.equal(findCell(summary, "0.5:60").killerGain, 0.5);
  assert.equal(findCell(summary, "9:9"), null);
});

test("a cell is complete, partial or without a finished seed, and says how many seeds its number is from", () => {
  const cell = summary.cells[0];
  assert.deepEqual([cell.seedsDone, cell.seedsPlanned, cellStatus(cell)], [3, 4, "partial"]);
  assert.equal(seedsText(cell), "3 of 4 seeds");
  assert.equal(seedsText({ ...cell, seedsDone: 4 }), "4 seeds");
  assert.equal(cellStatus({ ...cell, seedsDone: 4 }), "complete");
  assert.equal(cellStatus({ ...cell, seedsDone: 0 }), "none");
  assert.equal(seedsText({ ...cell, seedsDone: 0, seedsStarted: 2 }), "none finished, 2 started");
  assert.equal(seedsText({ ...cell, seedsDone: 0, seedsStarted: 0 }), "not started");
  assert.equal(cellStatus({ seedsDone: 0, seedsPlanned: 0 }), "none", "no seeds planned is not complete");
  assert.equal(cellValue(cell, "tftShare").n, 3);
  assert.equal(cellValue({ metrics: {} }, "tftShare"), null);
});

test("a cell is described in words, with the numbers its colour and its text give", () => {
  const cell = summary.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60);
  const text = describeCell(summary, cell, "tftShare");
  const v = cell.metrics.tftShare;
  assert.equal(v.kind, "range", "three seeds are too few for a bootstrap");
  assert.equal(text, `Killer gain 0.5, partnerships last 60 s: TFT share ${v.mean.toFixed(3)}, min-max ${v.lo.toFixed(3)} to ${v.hi.toFixed(3)}, from 3 of 4 seeds, not complete. w minus its threshold \u22120.${Math.round(-cell.theory.margin.value * 1000)}.`);
  assert.match(describeCell(summary, cell, "meanFitness"), /Mean fitness \d+, min-max \d+ to \d+/);
  assert.doesNotMatch(text, /bootstrap|95%/, "and it is not called an interval of any level");
  const boot = six.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60);
  const b = boot.metrics.tftShare;
  assert.equal(b.kind, "bootstrap");
  assert.equal(describeCell(six, boot, "tftShare"), `Killer gain 0.5, partnerships last 60 s: TFT share ${b.mean.toFixed(3)}, 95% bootstrap interval ${b.lo.toFixed(3)} to ${b.hi.toFixed(3)}, from 6 seeds. w minus its threshold \u2212${(-boot.theory.margin.value).toFixed(3)}.`);
  assert.match(describeCell(six, boot, "meanFitness"), /Mean fitness \d+, 95% bootstrap interval \d+ to \d+/);
  const bare = { ...cell, seedsDone: 0, seedsStarted: 0, metrics: { tftShare: null }, theory: null };
  assert.equal(describeCell(summary, bare, "tftShare"), "Killer gain 0.5, partnerships last 60 s: no seed has finished (not started).");
  const single = { ...cell, metrics: { tftShare: { mean: 0.2, lo: 0.2, hi: 0.2, n: 1 } }, theory: null };
  assert.equal(describeCell(summary, single, "tftShare"), "Killer gain 0.5, partnerships last 60 s: TFT share 0.200, from 3 of 4 seeds, not complete.");
  const never = { ...cell, meanPartnership: "never" };
  assert.match(describeCell(summary, never, "tftShare"), /partnerships last never:/);
  for (const c of summary.cells) for (const m of Object.keys(summary.metrics)) assert.ok(!CONCLUSION_WORDS.test(describeCell(summary, c, m)));
});

test("an interval is named for how it was made: min-max for a range, the level for a bootstrap, and nothing grander than 'interval' for what is not said", () => {
  assert.equal(intervalName("range", STATS), "min-max");
  assert.equal(intervalName("bootstrap", STATS), "95% bootstrap interval");
  assert.equal(intervalName("bootstrap", { confidence: 0.9 }), "90% bootstrap interval", "the level is the API's");
  assert.equal(intervalName(undefined, STATS), "interval");
  assert.equal(intervalName(null, STATS), "interval");
});

test("the kinds of interval among some numbers leave out what has none: one seed, no ends, nothing", () => {
  const range = { n: 3, lo: 1, hi: 2, kind: "range" };
  const boot = { n: 6, lo: 1, hi: 2, kind: "bootstrap" };
  assert.deepEqual([...intervalKinds([range, boot, range])].sort(), ["bootstrap", "range"]);
  assert.deepEqual([...intervalKinds([{ n: 1, lo: 1, hi: 1, kind: "range" }, null, undefined, { n: 4, lo: null, hi: null, kind: "range" }])], []);
  assert.equal(sharedKind([range, range]), "range");
  assert.equal(sharedKind([boot]), "bootstrap");
  assert.equal(sharedKind([range, boot]), "mixed");
  assert.equal(sharedKind([null, { n: 1, lo: 1, hi: 1, kind: "range" }]), null);
  assert.equal(sharedKind([]), null);
});

test("what the intervals on show are is said from the kinds among them, with the least number of seeds from the API", () => {
  const kinds = (...k) => new Set(k);
  assert.equal(intervalClause(kinds("bootstrap"), STATS), "a 95% bootstrap interval over seeds");
  assert.equal(intervalClause(kinds("range"), STATS), "the range of the seeds (min-max), as fewer than 5 have finished");
  assert.equal(intervalClause(kinds("bootstrap", "range"), STATS), "a 95% bootstrap interval over seeds where 5 or more have finished, and the range of the seeds (min-max) where fewer have");
  assert.equal(intervalClause(kinds(), STATS), null);
  const label = { reached: "reached the generation", article: false };
  assert.equal(intervalClause(kinds("bootstrap"), STATS, label), "95% bootstrap interval over seeds");
  assert.equal(intervalClause(kinds("range"), STATS, label), "range of the seeds (min-max), as fewer than 5 have reached the generation");
  assert.equal(intervalClause(kinds("range", "bootstrap"), STATS, label), "95% bootstrap interval over seeds where 5 or more have reached the generation, and the range of the seeds (min-max) where fewer have");
  assert.equal(intervalClause(kinds("range"), { ...STATS, minBootstrapSeeds: 8 }), "the range of the seeds (min-max), as fewer than 8 have finished", "the number is not written here");
  for (const k of [kinds("bootstrap"), kinds("range"), kinds("bootstrap", "range")]) assert.ok(!CONCLUSION_WORDS.test(intervalClause(k, STATS)));
});

test("progress is a line of counts and a state, and says what it does not know", () => {
  const p = { runs: 750, runsDone: 412, runsStarted: 426, generationsDone: 90000, generationsTotal: 150000, complete: false, active: true, generationsPerMinute: 14.25, secondsRemaining: 14000 };
  assert.equal(progressText(p), "412 of 750 runs finished · 90,000 of 150,000 generations (60%) · 14.3 generations per minute · about 3.9 h to go");
  assert.equal(progressState(p), "running");
  assert.equal(progressText({ ...p, active: false, generationsPerMinute: null, secondsRemaining: null }), "412 of 750 runs finished · 90,000 of 150,000 generations (60%) · not running");
  assert.equal(progressState({ ...p, active: false }), "stopped");
  assert.equal(progressText({ ...p, complete: true, active: false, runsDone: 750, generationsDone: 150000 }), "750 of 750 runs finished · 150,000 of 150,000 generations (100%) · complete");
  assert.equal(progressState({ ...p, complete: true }), "complete");
  assert.equal(progressText({ ...p, generationsPerMinute: null, secondsRemaining: null }), "412 of 750 runs finished · 90,000 of 150,000 generations (60%)", "running, but with no rate yet");
  assert.equal(progressText({ runs: 0 }), "No runs yet.");
  assert.equal(progressText(null), "No runs yet.");
  assert.equal(progressState(null), "empty");
  assert.equal(progressState({ runs: 0 }), "empty");
});

test("the heatmap's CSV has every cell with every metric, its interval and the theory's numbers", () => {
  const rows = table(heatmapCsv(summary));
  assert.equal(rows.length, 9);
  assert.deepEqual(Object.keys(rows[0]).slice(0, 5), ["killerGain", "meanPartnershipSeconds", "seedsFinished", "seedsPlanned", "interval"]);
  for (const m of Object.keys(summary.metrics)) for (const suffix of ["", "Lo", "Hi"]) assert.ok(`${m}${suffix}` in rows[0], `${m}${suffix}`);
  for (const k of ["w", "wLo", "wHi", "margin", "marginLo", "marginHi", "partnerMass", "threshold", "partnershipsWithoutBetrayer"]) assert.ok(k in rows[0], k);
  summary.cells.forEach((cell, i) => {
    assert.equal(Number(rows[i].killerGain), cell.killerGain);
    assert.equal(Number(rows[i].meanPartnershipSeconds), cell.meanPartnership);
    assert.equal(Number(rows[i].tftShare), cell.metrics.tftShare.mean, "every digit");
    assert.equal(Number(rows[i].tftShareLo), cell.metrics.tftShare.lo);
    assert.equal(Number(rows[i].margin), cell.theory.margin.value);
    assert.equal(Number(rows[i].threshold), cell.theory.threshold);
    assert.equal(Number(rows[i].seedsFinished), 3);
    assert.equal(rows[i].interval, "min-max", "what lo and hi are in this row: three seeds give their range");
  });
  const enough = table(heatmapCsv(six));
  assert.ok(enough.every((r) => r.interval === "95% bootstrap interval"));
  const alone = table(heatmapCsv(makeSummary({ seeds: 1, finished: 1, partial: 0 })));
  assert.ok(alone.every((r) => r.interval === ""), "one seed has no interval to name");
  // the numbers of one cell are from the same seeds and so have the same kind; if they ever did not, the row says that and does not pick one
  const odd = structuredClone(summary);
  odd.cells[0].metrics.giftRate = { ...odd.cells[0].metrics.giftRate, n: 6, kind: "bootstrap" };
  assert.deepEqual(heatmapTable(odd).rows.map((r) => r.interval).slice(0, 2), ["mixed", "min-max"]);
  const oneMetric = heatmapTable(summary, "tftShare");
  assert.ok(oneMetric.columns.some((c) => c.key === "interval"), "the table under the heatmap says it too");
  assert.ok(oneMetric.rows.every((r) => r.interval === "min-max"));
});

test("the heatmap's CSV has the share of every strategy with its interval, for as many strategies as the sweep has", () => {
  const rows = table(heatmapCsv(summary));
  summary.cells.forEach((cell, i) => {
    for (const name of summary.sweep.strategies) {
      assert.equal(Number(rows[i][`share${name}`]), cell.tailShares[name].mean, `${name}: every digit`);
      assert.equal(Number(rows[i][`share${name}Lo`]), cell.tailShares[name].lo);
      assert.equal(Number(rows[i][`share${name}Hi`]), cell.tailShares[name].hi);
    }
    assert.equal(Number(rows[i].shareTFT), Number(rows[i].tftShare), "TFT's is the metric of that name, the same number twice");
  });
  assert.deepEqual(Object.keys(rows[0]).filter((k) => k.startsWith("share") && !k.endsWith("Lo") && !k.endsWith("Hi")), ["shareALLC", "shareALLD", "shareTFT", "shareBETRAYER"]);
  const five = makeSummary({ names: NAMES_WITH_PREDATOR });
  const fiveRows = table(heatmapCsv(five));
  assert.ok(["sharePREDATOR", "sharePREDATORLo", "sharePREDATORHi"].every((k) => k in fiveRows[0]));
  assert.ok(Math.abs(five.sweep.strategies.reduce((sum, n) => sum + Number(fiveRows[0][`share${n}`]), 0) - 1) < 1e-9, "the shares of a cell add up to the whole population");
  // a cell with no seed finished has empty fields, as its metrics have
  const blank = table(heatmapCsv(makeSummary({ gains: [0, 1], lengths: [15, 240], skip: (g, l) => g === 1 && l === 15 })));
  assert.equal(blank.find((r) => r.killerGain === "1" && r.meanPartnershipSeconds === "15").shareALLC, "");
});

test("the table under the grid of every strategy's share has each cell's share of each strategy with its interval, and the kind of interval it is", () => {
  const t = sharesGridTable(summary);
  assert.deepEqual(t.columns.map((c) => c.key), [
    "killerGain", "meanPartnershipSeconds", "seedsDone", "seedsPlanned", "interval",
    ...summary.sweep.strategies.flatMap((n) => [`share${n}`, `share${n}Lo`, `share${n}Hi`]),
  ]);
  assert.equal(t.rows.length, 9);
  assert.ok(t.columns.every((c) => typeof c.key === "string" && typeof c.label === "string"));
  summary.cells.forEach((cell, i) => {
    assert.equal(t.rows[i].shareTFT, cell.tailShares.TFT.mean);
    assert.equal(t.rows[i].shareALLDLo, cell.tailShares.ALLD.lo);
    assert.equal(t.rows[i].interval, "min-max", "three seeds give their range");
  });
  assert.ok(sharesGridTable(six).rows.every((r) => r.interval === "95% bootstrap interval"));
  assert.ok(sharesGridTable(makeSummary({ seeds: 1, finished: 1, partial: 0 })).rows.every((r) => r.interval === null), "one seed has no interval to name");
  // the shares of a cell are from the same seeds and so have the same kind; if they ever did not, the row says that, in this table and in the CSV
  const odd = structuredClone(summary);
  odd.cells[0].tailShares.ALLD = { ...odd.cells[0].tailShares.ALLD, n: 6, kind: "bootstrap" };
  assert.deepEqual(sharesGridTable(odd).rows.map((r) => r.interval).slice(0, 2), ["mixed", "min-max"]);
  assert.deepEqual(heatmapTable(odd).rows.map((r) => r.interval).slice(0, 2), ["mixed", "min-max"]);
  // the table is what its CSV would say: the columns of the full CSV that are about the shares are the same numbers
  const csv = table(heatmapCsv(summary));
  summary.cells.forEach((_, i) => {
    for (const n of summary.sweep.strategies) assert.equal(formatCell(t.rows[i][`share${n}`], { digits: 3 }), formatCell(Number(csv[i][`share${n}`]), { digits: 3 }));
  });
});

test("a cell's shares are listed in the order of the sweep's strategies, and described for someone who cannot see the bands", () => {
  const cell = findCell(summary, "0.5:60");
  assert.deepEqual(cellShares(summary, cell).map((s) => s.name), ["ALLC", "ALLD", "TFT", "BETRAYER"]);
  assert.ok(cellShares(summary, cell).every((s) => s.share === cell.tailShares[s.name]));
  assert.equal(
    describeShares(summary, cell),
    `Killer gain 0.5, partnerships last 60 s: share of the population, ${summary.sweep.strategies.map((n) => `${n} ${cell.tailShares[n].mean.toFixed(3)}`).join(", ")}, from 3 of 4 seeds, not complete. w minus its threshold \u2212${(-cell.theory.margin.value).toFixed(3)}.`,
  );
  assert.equal(describeShares(summary, { ...cell, tailShares: undefined, seedsDone: 0, seedsStarted: 0 }), "Killer gain 0.5, partnerships last 60 s: no seed has finished (not started).");
  assert.ok(cellShares(summary, { ...cell, tailShares: undefined }).every((s) => s.share === null), "a cell from an older server has no shares, and the view says so rather than failing");
  const noTheory = { ...cell, theory: null };
  assert.ok(!/w minus its threshold/.test(describeShares(summary, noTheory)), "no margin to report");
});

test("a cell with nothing to report has empty fields, not zeros, and a length that never ends is the word", () => {
  const s = makeSummary({ lengths: [15, Infinity], gains: [0, 1], skip: (g, l) => g === 1 && l === 15 });
  const rows = table(heatmapCsv(s));
  const empty = rows.find((r) => r.killerGain === "1" && r.meanPartnershipSeconds === "15");
  assert.equal(empty.tftShare, "");
  assert.equal(empty.w, "");
  assert.equal(empty.seedsFinished, "0");
  assert.ok(rows.some((r) => r.meanPartnershipSeconds === "never"));
});

test("the shares CSV has a line for each generation of each strategy, with each seed's own value", () => {
  const rows = table(sharesCsv(detail));
  assert.equal(rows.length, 4 * 8);
  assert.deepEqual(Object.keys(rows[0]), ["generation", "strategy", "mean", "lo", "hi", "interval", "seeds", "seed1", "seed2", "seed3", "seed4"]);
  assert.ok(rows.every((r) => r.interval === "min-max"), "four seeds at most, so the range of the seeds that have got as far");
  const long = table(sharesCsv(sixDetail));
  assert.ok(long.every((r) => r.interval === "95% bootstrap interval"));
  const tft = detail.shares[2];
  for (const row of rows.filter((r) => r.strategy === "TFT")) {
    const g = Number(row.generation);
    assert.equal(Number(row.mean), tft.series[g].mean);
    assert.equal(Number(row.seed1), tft.perSeed[0].values[g]);
    assert.equal(Number(row.seeds), tft.series[g].n);
  }
  const late = rows.find((r) => r.strategy === "TFT" && r.generation === "5");
  assert.equal(late.seed4, "", "the seed that stopped at generation 3 has no value there");
  const early = rows.find((r) => r.strategy === "TFT" && r.generation === "1");
  assert.notEqual(early.seed4, "");
});

test("the other charts' CSVs have their rows, in the units of the chart", () => {
  const gifts = table(giftShareCsv(detail));
  assert.equal(gifts.length, 8);
  assert.deepEqual(Object.keys(gifts[0]), ["generation", "giftShareOfIncome", "lo", "hi", "interval", "seeds"]);
  assert.ok(gifts.every((r) => r.interval === "min-max"));
  const endings = table(endingsCsv(detail));
  assert.deepEqual(endings.map((e) => e.reason), ["separation", "betrayal", "killed", "inactivity", "generation_end"]);
  assert.equal(endings.reduce((s, e) => s + Number(e.partnerships), 0), detail.length.partnerships);
  const length = table(lengthCsv(detail));
  assert.deepEqual(length.map((r) => r.measure.slice(0, 12)), lengthRows(detail).map((r) => r.label.slice(0, 12)));
  assert.deepEqual(Object.keys(length[0]), ["measure", "seconds", "lo", "hi", "interval"]);
  assert.equal(length[0].seconds, "60");
  assert.equal(length[0].lo, "");
  assert.equal(length[0].interval, "", "the configured length is not a measurement");
  assert.ok(length.filter((r) => r.lo !== "").every((r) => r.interval === "min-max"));
  assert.ok(table(lengthCsv(sixDetail)).filter((r) => r.lo !== "").every((r) => r.interval === "95% bootstrap interval"));
  const income = table(incomeCsv(detail));
  assert.deepEqual(income.map((r) => r.strategy), ["ALLC", "ALLD", "TFT", "BETRAYER"]);
  assert.equal(Number(income[2].foragingPerPlayerMinute), detail.income[2].foodPerMinute);
});

test("file names are lowercase letters, digits and hyphens", () => {
  assert.equal(fileName("Reciprocity survival", "demo sweep", "TFT share"), "reciprocity-survival-demo-sweep-tft-share");
  assert.equal(fileName("a/b\\c:d", "0.25", "never!"), "a-b-c-d-0.25-never");
  assert.equal(fileName("", "x"), "x");
  assert.equal(fileName("  --  "), "");
});

// ---- the address ---------------------------------------------------------------------------------------------

test("the state of the page is read from the address, and what it cannot use is left out", () => {
  const read = (q) => readLabState(new URLSearchParams(q));
  assert.deepEqual(read(""), { sweep: null, metric: null, view: "metric", cells: [], boundary: false });
  assert.deepEqual(read("sweep=pilot&metric=giftRate&cells=0.5:60,1:never&boundary=1"), { sweep: "pilot", metric: "giftRate", view: "metric", cells: ["0.5:60", "1:never"], boundary: true });
  assert.deepEqual(read("sweep=pilot&view=shares&cells=0:15"), { sweep: "pilot", metric: null, view: "shares", cells: ["0:15"], boundary: false });
  for (const odd of ["view=", "view=metric", "view=Shares", "view=every", "view=shares2"]) assert.equal(read(odd).view, "metric", `${odd}: only the exact word asks for the other view`);
  assert.deepEqual(read("cells=junk,0:15&boundary=yes").cells, ["0:15"]);
  assert.equal(read("boundary=yes").boundary, false, "the boundary is on only for 1");
  assert.equal(read("sweep=").sweep, null);
  assert.deepEqual(read("cells=0:15,0.25:30,0.5:60").cells, ["0.25:30", "0.5:60"], "two fit");
});

test("the address is made from a state, leaving out what is the default, and reads back the same", () => {
  assert.equal(labSearch({ sweep: null, metric: "tftShare", cells: [], boundary: false }), "");
  assert.equal(labSearch({ sweep: null, metric: null, view: "metric" }), "", "the default view is not written");
  assert.equal(labSearch({ sweep: "pilot", metric: "tftShare", view: "shares", cells: ["0:15"], boundary: true }), "?sweep=pilot&view=shares&cells=0:15&boundary=1");
  assert.equal(labSearch({ sweep: "pilot", metric: "tftShare" }), "?sweep=pilot");
  assert.equal(labSearch({ sweep: "pilot", metric: "giftRate", cells: ["0.5:60", "1:never"], boundary: true }), "?sweep=pilot&metric=giftRate&cells=0.5:60,1:never&boundary=1");
  assert.equal(labSearch({ sweep: "a b&c", metric: "tftShare" }), "?sweep=a%20b%26c", "a name is escaped");
  const state = { sweep: "my sweep&1", metric: "betrayalRate", view: "metric", cells: ["0:15", "1:never"], boundary: true };
  const back = readLabState(new URLSearchParams(labSearch(state)));
  assert.deepEqual(back, state);
  const shares = { sweep: "pilot", metric: "giftRate", view: "shares", cells: ["0:15"], boundary: false };
  assert.deepEqual(readLabState(new URLSearchParams(labSearch(shares))), shares, "the view of every strategy's share reads back too");
  assert.equal(labSearch({ sweep: 0, metric: "tftShare" }), "?sweep=0", "a sweep number is not dropped for being 0");
});

test("the lab opens on the TFT share, as colour, whatever the sweep: nothing in the address asks for anything else", () => {
  const state = readLabState(new URLSearchParams(""));
  assert.equal(state.view, "metric");
  assert.equal(chooseMetric(summary, state.metric), "tftShare");
  assert.equal(DEFAULT_METRIC, "tftShare");
  assert.deepEqual(Object.keys(summary.metrics)[0], "tftShare", "and it is the first of the metrics, so the first of the buttons");
  // a page that was opened from the nav link, or from the address with a sweep only, is on it
  assert.equal(chooseMetric(summary, readLabState(new URLSearchParams("sweep=demo")).metric), "tftShare");
  // and one asked for what the sweep has not got is too, rather than on nothing
  assert.equal(chooseMetric(summary, "nonsense"), "tftShare");
  const without = { ...summary, metrics: { giftRate: summary.metrics.giftRate, meanFitness: summary.metrics.meanFitness } };
  assert.equal(chooseMetric(without, null), "giftRate", "only a sweep that has no TFT share opens on something else");
});

test("a sweep is asked for by name or number, or by nothing, which is the newest", () => {
  const sweeps = [{ id: 3, name: "full" }, { id: 2, name: "pilot" }, { id: 1, name: "12" }];
  assert.equal(pickSweep(sweeps, null).name, "full");
  assert.equal(pickSweep(sweeps, "pilot").id, 2);
  assert.equal(pickSweep(sweeps, "2").name, "pilot", "by number");
  assert.equal(pickSweep(sweeps, "12").id, 1, "a name that is digits is found as it is written");
  assert.equal(pickSweep(sweeps, "nope"), null, "no such sweep is not the newest");
  assert.equal(pickSweep([], null), null);
  assert.equal(sweepRef({ id: 1, name: "12" }), 1, "a name that is all digits is written as the number, which is what the server reads it as");
  assert.equal(sweepRef({ id: 2, name: "pilot" }), "pilot");
  assert.equal(sweepRef({ id: 2, name: "2024-run" }), "2024-run");
});

test("the metric is the one asked for if the sweep has it, else the default, else the first", () => {
  const sum = (ids) => ({ metrics: Object.fromEntries(ids.map((i) => [i, {}])) });
  assert.equal(chooseMetric(sum(["tftShare", "giftRate"]), "giftRate"), "giftRate");
  assert.equal(chooseMetric(sum(["tftShare", "giftRate"]), "nope"), "tftShare");
  assert.equal(chooseMetric(sum(["tftShare", "giftRate"]), null), "tftShare");
  assert.equal(chooseMetric(sum(["a", "b"]), "zzz"), "a");
  assert.equal(chooseMetric(null, "x"), "tftShare");
});

test("the page asks as often as the config says while a sweep runs, and less often while none does", () => {
  const live = { pollSeconds: 5, idlePollFactor: 6 };
  const sweep = (active) => ({ progress: { active } });
  assert.equal(pollDelayMs({ live, sweeps: [sweep(false), sweep(true)] }), 5000, "one running is enough");
  assert.equal(pollDelayMs({ live, sweeps: [sweep(false)] }), 30000);
  assert.equal(pollDelayMs({ live, sweeps: [] }), 30000);
  assert.equal(pollDelayMs({ live: { pollSeconds: 2, idlePollFactor: 3 }, sweeps: [sweep(true)] }), 2000, "from the config, not from a number of the page's");
  assert.equal(pollDelayMs({ live: { pollSeconds: 2, idlePollFactor: 3 }, sweeps: [] }), 6000);
  assert.equal(pollDelayMs(null), 30000, "with nothing known, slowly");
});

test("the cells on show are fetched again when a run finishes, or when generations have come in and enough time has passed", () => {
  const live = { detailRefreshSeconds: 30 };
  const seen = { runsDone: 10, generationsDone: 500, at: 1_000_000 };
  const p = (o) => ({ runsDone: 10, generationsDone: 500, active: true, ...o });
  assert.equal(refreshDue(seen, p({}), seen.at + 99_000, live), false, "nothing has changed");
  assert.equal(refreshDue(seen, p({ runsDone: 11 }), seen.at + 1, live), true, "a run finished: at once");
  assert.equal(refreshDue(seen, p({ generationsDone: 520 }), seen.at + 29_999, live), false, "generations, but too soon");
  assert.equal(refreshDue(seen, p({ generationsDone: 520 }), seen.at + 30_000, live), true, "and when the time has passed");
  assert.equal(refreshDue(seen, p({ generationsDone: 520, active: false }), seen.at + 1, live), true, "a sweep that has stopped has nothing more to wait for");
  assert.equal(refreshDue(seen, p({ generationsDone: 500, active: false }), seen.at + 99_000, live), false, "but nothing new is nothing new");
  assert.equal(refreshDue(null, p({ runsDone: 11 }), 0, live), false, "with nothing fetched yet there is nothing to refresh");
  assert.equal(refreshDue(seen, null, 0, live), false);
  assert.equal(refreshDue(seen, p({ generationsDone: 520 }), seen.at + 2000, { detailRefreshSeconds: 1 }), true, "the wait is the config's");
});

// ---- tables --------------------------------------------------------------------------------------------------

test("a value in a table is shown as a person would write it, and a missing one as a dash", () => {
  assert.equal(formatCell(null), "\u2013");
  assert.equal(formatCell(undefined), "\u2013");
  assert.equal(formatCell(NaN), "\u2013");
  assert.equal(formatCell(Infinity), "never");
  assert.equal(formatCell("never"), "never");
  assert.equal(formatCell("TFT"), "TFT");
  assert.equal(formatCell(0.25, { digits: "raw" }), "0.25");
  assert.equal(formatCell(15, { digits: "raw" }), "15");
  assert.equal(formatCell(0.31416, { digits: 3 }), "0.314");
  assert.equal(formatCell(-0.0004, { digits: 3 }), "0.000", "no minus sign on a zero");
  assert.equal(formatCell(242.5), "243");
  assert.equal(formatCell(-0.186, { digits: 3 }), "\u22120.186");
});

test("the table under a chart and the CSV that is downloaded are the same numbers", () => {
  const same = (table, csv) => assert.equal(tableCsv(table), csv);
  same(sharesTable(detail), sharesCsv(detail));
  same(lengthTable(detail), lengthCsv(detail));
  same(incomeTable(detail), incomeCsv(detail));
  same(heatmapTable(summary), heatmapCsv(summary));
  for (const t of [sharesTable(detail), lengthTable(detail), incomeTable(detail), heatmapTable(summary)]) {
    assert.ok(t.columns.every((c) => typeof c.key === "string" && typeof c.label === "string"));
    assert.ok(t.rows.length > 0);
  }
});

test("the table under the heatmap has the metric on show and the theory, and the CSV has every metric", () => {
  const one = heatmapTable(summary, "giftRate");
  const keys = one.columns.map((c) => c.key);
  assert.ok(keys.includes("giftRate") && keys.includes("giftRateLo") && keys.includes("giftRateHi"));
  assert.ok(!keys.includes("tftShare") && !keys.includes("meanFitness"));
  for (const k of ["killerGain", "meanPartnershipSeconds", "seedsDone", "seedsPlanned", "w", "threshold", "margin"]) assert.ok(keys.includes(k), k);
  assert.equal(one.rows.length, 9);
  const all = heatmapTable(summary).columns.map((c) => c.key);
  for (const m of Object.keys(summary.metrics)) assert.ok(all.includes(m), m);
  const shown = one.rows.map((r) => [r.killerGain, formatCell(r.meanPartnershipSeconds, { digits: "raw" })]);
  assert.equal(shown.length, 9);
});

// ---- a cell's detail -----------------------------------------------------------------------------------------

test("a cell says how many of its seeds are finished, running and not started", () => {
  assert.equal(describeSeeds(detail), "3 of 4 seeds finished, 1 still running");
  const d = (seeds) => ({ seeds: seeds.map(([completed, done]) => ({ completed, done })) });
  assert.equal(describeSeeds(d([[8, true], [8, true]])), "2 of 2 seeds finished");
  assert.equal(describeSeeds(d([[8, true], [0, false], [0, false]])), "1 of 3 seeds finished, 2 not started");
  assert.equal(describeSeeds(d([[3, false], [0, false]])), "0 of 2 seeds finished, 1 still running, 1 not started");
  assert.equal(describeSeeds({ seeds: [] }), "0 of 0 seeds finished");
  assert.equal(hasHistory(detail), true);
  assert.equal(hasHistory(d([[0, false], [0, false]])), false);
  assert.equal(hasHistory(d([[0, false], [2, false]])), true, "a seed that has stored two generations has something to draw");
  assert.equal(hasHistory({ seeds: [] }), false);
});

test("the theory's quantities are listed with what each one is, and the numbers behind them", () => {
  const rows = theoryRows(detail);
  assert.deepEqual(rows.map((r) => r.id), ["w", "M", "threshold", "margin"]);
  const t = detail.theory;
  assert.equal(rows[0].value, t.w.value);
  assert.equal(rows[0].lo, t.w.lo);
  assert.equal(rows[1].value, t.partnerMass);
  assert.equal(rows[2].value, t.threshold);
  assert.equal(rows[3].value, t.margin.value);
  assert.equal(rows[3].hi, t.margin.hi);
  assert.deepEqual(rows.map((r) => [r.n, r.kind]), [[3, "range"], [null, null], [null, null], [3, "range"]], "w and the margin say what their ends are; M and the threshold have none");
  assert.deepEqual(theoryRows(sixDetail).map((r) => r.kind), ["bootstrap", null, null, "bootstrap"]);
  assert.match(rows[2].meaning, /b = 24 and cost c = 12, and the killer gain g = 0\.5/, "the rules and the control come from the sweep and the cell");
  assert.equal(rows[2].symbol, "1 \u2212 (b \u2212 c) / (b + g\u00b7M)");
  for (const r of rows) {
    assert.ok(!CONCLUSION_WORDS.test(`${r.name} ${r.meaning} ${r.symbol}`), r.id);
    assert.ok(r.meaning.length > 10, "each says what it is");
  }
  assert.deepEqual(theoryRows({ ...detail, theory: null }), [], "a cell with no theory values has no rows");
  const noPartners = theoryRows({ ...detail, theory: { ...t, partnerMass: null, threshold: null, margin: null } });
  assert.equal(noPartners[1].value, null);
  assert.equal(noPartners[3].value, null);
});
