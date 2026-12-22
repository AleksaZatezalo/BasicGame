import test from "node:test";
import assert from "node:assert/strict";
import { REASON_LABELS, endingsScene, giftShareScene, incomeScene, lengthScene, lineChartScene, shareSeries, sharesScene, spreadLabels } from "../src/lab/charts.js";
import { lengthRows } from "../src/lab/model.js";
import { ENDING_COLORS, INCOME_COLORS, STRATEGY_COLORS } from "../src/lab/palette.js";
import { sceneTexts, toSvgString, withHeading } from "../src/lab/svg.js";
import { makeDetail } from "./fixture.js";
import { CONCLUSION_WORDS, pathPoints, wellFormed } from "./xml.js";

const detail = makeDetail(0.5, 60); // 4 seeds planned, 3 finished and one 3 generations in
const paths = (scene) => scene.items.filter((i) => i.t === "path");
const rects = (scene) => scene.items.filter((i) => i.t === "rect");
const texts = (scene) => scene.items.filter((i) => i.t === "text");
const lines = (scene) => scene.items.filter((i) => i.t === "line");

test("labels are moved apart, keep their order and stay inside the space they have", () => {
  const out = spreadLabels([100, 102, 104, 300], 13, 0, 400);
  for (let i = 1; i < out.length; i++) assert.ok(out[i] - out[i - 1] >= 13 - 1e-9, `${out}`);
  assert.ok(out[3] === 300 && out[0] < 100 + 1e-9 + 13 && out.every((v) => v >= 0 && v <= 400));
  assert.deepEqual(spreadLabels([10, 200], 13, 0, 400), [10, 200], "labels that are far apart do not move");
  const crowded = spreadLabels([395, 396, 397, 398], 13, 0, 400);
  assert.ok(crowded.at(-1) <= 400 && crowded[0] >= 0, `${crowded}`);
  for (let i = 1; i < crowded.length; i++) assert.ok(crowded[i] - crowded[i - 1] >= 13 - 1e-9);
  assert.deepEqual(spreadLabels([300, 100], 13, 0, 400), [300, 100], "and they come back in the order they were given");
  assert.deepEqual(spreadLabels([2, 3, 4], 13, 0, 400), [2, 15, 28], "labels at the top are pushed down, not out of the space");
  assert.deepEqual(spreadLabels([395, 396, 397, 398], 13, 0, 400), [361, 374, 387, 400], "and at the bottom pushed up");
  assert.deepEqual(spreadLabels([], 13, 0, 400), []);
});

// a chart with lines whose values are known: the means 0, .5 and 1 at generations 0, 1 and 2
const known = (extra = {}) =>
  lineChartScene({
    heading: { title: "T", subtitle: "S" },
    desc: "D",
    xMax: 2,
    xLabel: "generation",
    yLabel: "share",
    yTicks: [0, 0.25, 0.5, 0.75, 1],
    series: [
      { name: "A", color: "#56B4E9", mean: [{ x: 0, y: 0, lo: 0, hi: 0.1 }, { x: 1, y: 0.5, lo: 0.4, hi: 0.6 }, { x: 2, y: 1, lo: 0.9, hi: 1 }], seeds: [{ seed: 1, values: [0, 0.4, 1] }, { seed: 2, values: [0, null, 1] }] },
      { name: "B", color: "#F0E442", mean: [{ x: 0, y: 1, lo: null, hi: null }, { x: 1, y: null, lo: null, hi: null }, { x: 2, y: 0, lo: null, hi: null }], seeds: [] },
    ],
    baseline: { value: 0.25, label: "baseline 0.25" },
    ...extra,
  });

test("a line chart puts values where the axis says: the scale is fixed, up is more, and the baseline is a quarter of the way up", () => {
  const scene = known();
  const mean = paths(scene).find((p) => p.title === "A");
  const [p0, p1, p2] = pathPoints(mean.d);
  assert.ok(p0[0] < p1[0] && p1[0] < p2[0], "later generations are to the right");
  assert.ok(p0[1] > p1[1] && p1[1] > p2[1], "and higher values higher up (smaller y)");
  assert.ok(Math.abs((p0[1] - p1[1]) - (p1[1] - p2[1])) < 0.02, "evenly");
  assert.ok(Math.abs(p1[0] - (p0[0] + p2[0]) / 2) < 0.02, "and the generation 1 is halfway along");
  const baseline = lines(scene).find((l) => l.dash === "6 4");
  assert.ok(Math.abs((p0[1] - baseline.y1) / (p0[1] - p2[1]) - 0.25) < 1e-3, "the baseline is at 0.25 of the way from 0 to 1");
  assert.equal(baseline.y1, baseline.y2);
  const label = texts(scene).find((t) => t.text === "baseline 0.25");
  assert.ok(label, "the baseline is named");
  assert.ok(label.y < baseline.y1 && label.y > baseline.y1 - 12, "just above its line");
  assert.equal(label.anchor, "end", "at the right, where the lines have spread out from where they all start");
  const backing = rects(scene).find((r) => r.fill === "#151b27" && r.x < label.x && r.x + r.w >= label.x && r.y < label.y && r.y + r.h > label.y - 8);
  assert.ok(backing, "on a backing, so that a line behind it does not make it unreadable");
  const order = scene.items;
  assert.ok(order.indexOf(backing) > order.indexOf(paths(scene).find((p) => p.title === "A")), "which is drawn over the lines");
  for (const label of ["0.00", "0.25", "0.50", "0.75", "1.00"]) assert.ok(texts(scene).some((t) => t.text === label && t.anchor === "end"), `a tick labelled ${label}`);
  const grid = lines(scene).filter((l) => l.x1 !== l.x2 && !l.dash && l.stroke === "#263044");
  assert.equal(grid.length, 5, "a gridline for each tick");
});

test("the generations along the bottom are whole numbers, whatever the length of the run", () => {
  for (const xMax of [1, 4, 9, 49, 199]) {
    const scene = known({ xMax });
    const ticks = lines(scene).filter((l) => l.y2 - l.y1 === 4).map((l) => l.x1);
    const labels = texts(scene).filter((t) => t.anchor === "middle" && /^\d+(\.\d+)?$/.test(t.text)).map((t) => t.text);
    assert.ok(labels.length >= 2 && labels.every((l) => /^\d+$/.test(l)), `${xMax}: ${labels}`);
    assert.equal(ticks.length, labels.length, "a tick for each label");
  }
});

test("the band follows the interval, and the line breaks where a value is missing", () => {
  const scene = known();
  const band = paths(scene).find((p) => p.fill === "#56B4E9" && p.d.endsWith("Z"));
  const pts = pathPoints(band.d);
  assert.equal(pts.length, 6, "up along the upper edge and back along the lower");
  assert.deepEqual(pts.slice(0, 3).map((p) => p[0]), pts.slice(3).map((p) => p[0]).reverse(), "the same x");
  assert.ok(pts[0][1] < pts[5][1] && pts[1][1] < pts[4][1], "upper edge above lower edge");
  const b = paths(scene).find((p) => p.title === "B");
  assert.equal((b.d.match(/M/g) ?? []).length, 2, "two pieces, with nothing drawn at generation 1");
  assert.ok(!paths(scene).some((p) => p.fill === "#F0E442"), "no band without an interval");
  const seeds = paths(scene).filter((p) => p.opacity === 0.22 && p.stroke === "#56B4E9");
  assert.equal(seeds.length, 2, "a faint line for each seed");
  assert.equal((seeds[1].d.match(/M/g) ?? []).length, 2, "that breaks at its own gap");
  assert.equal(paths(known({ seedLines: false })).filter((p) => p.stroke === "#56B4E9" && p.opacity === 0.22).length, 0);
  assert.equal(paths(known({ bands: false })).filter((p) => p.fill === "#56B4E9").length, 0);
});

test("lines are named at their right-hand ends, in their colours, without overlapping", () => {
  const scene = lineChartScene({
    heading: { title: "T" },
    xMax: 4,
    xLabel: "x",
    yLabel: "y",
    series: [0.5, 0.51, 0.52, 0.53].map((v, i) => ({ name: `S${i}`, color: "#ffffff", mean: [{ x: 0, y: v }, { x: 4, y: v }], seeds: [] })),
  });
  const ends = texts(scene).filter((t) => /^S\d /.test(t.text)).sort((a, b) => a.y - b.y);
  assert.equal(ends.length, 4);
  for (let i = 1; i < ends.length; i++) assert.ok(ends[i].y - ends[i - 1].y >= 13 - 1e-9);
  assert.deepEqual(ends.map((t) => t.text), ["S3 0.53", "S2 0.52", "S1 0.51", "S0 0.50"], "from the top of the page down, the highest value first");
  const x = new Set(ends.map((t) => t.x));
  assert.equal(x.size, 1);
});

test("the tail is shaded, and says what it is", () => {
  const scene = known({ tail: { from: 1, label: "last 2 generations" } });
  const shade = rects(scene).find((r) => r.fill === "#ffffff");
  const [p0, p1, p2] = pathPoints(paths(scene).find((p) => p.title === "A").d);
  assert.ok(shade.x > p0[0] && shade.x < p2[0], "starting just before generation 1");
  assert.ok(Math.abs(shade.x - (p0[0] + p1[0]) / 2) < 0.01, "half a generation before it, so that generation 1's own point is inside it");
  assert.ok(Math.abs(shade.x + shade.w - (p2[0] + (p2[0] - p0[0]) * 0)) < 1 || shade.x + shade.w >= p2[0]);
  assert.ok(texts(scene).some((t) => t.text === "last 2 generations"));
  assert.equal(rects(known()).filter((r) => r.fill === "#ffffff").length, 0, "and without one, nothing is shaded");
});

test("a chart with a single generation or no data is still drawn, not broken", () => {
  const one = lineChartScene({ heading: { title: "T" }, xMax: 0, xLabel: "x", yLabel: "y", series: [{ name: "A", color: "#fff", mean: [{ x: 0, y: 0.3, lo: 0.3, hi: 0.3 }], seeds: [] }] });
  assert.ok(Number.isFinite(pathPoints(paths(one).concat([{ d: "M0 0" }])[0].d)[0][0]));
  assert.ok(one.items.some((i) => i.t === "circle"), "a point shows where the line would start");
  const none = lineChartScene({ heading: { title: "T" }, xMax: 5, xLabel: "x", yLabel: "y", series: [{ name: "A", color: "#fff", mean: [], seeds: [] }] });
  assert.ok(none.items.length > 5, "the axes at least");
  wellFormed(toSvgString(none));
});

test("the strategy shares chart has a line for each strategy in its colour, from a fixed 0 to 1, with the tail and the baseline", () => {
  const scene = sharesScene({ detail });
  const series = shareSeries(detail);
  assert.deepEqual(series.map((s) => s.name), ["ALLC", "ALLD", "TFT", "BETRAYER"]);
  assert.deepEqual(series.map((s) => s.color), ["ALLC", "ALLD", "TFT", "BETRAYER"].map((n) => STRATEGY_COLORS[n]));
  assert.equal(series[2].mean.length, 8);
  for (const [i, s] of series.entries()) assert.deepEqual(s.mean.map((p) => p.y), detail.shares[i].series.map((p) => p.mean));
  for (const name of ["ALLC", "ALLD", "TFT", "BETRAYER"]) assert.equal(paths(scene).filter((p) => p.title === name).length, 1);
  assert.equal(paths(scene).filter((p) => p.opacity === 0.22 && p.stroke).length, 4 * 4, "every seed that has stored anything, for every strategy: faint");
  assert.ok(texts(scene).some((t) => t.text === "neutral baseline 0.25"));
  assert.ok(texts(scene).some((t) => t.text === "last 2 generations: the headline number is their mean"));
  assert.ok(texts(scene).some((t) => t.text === "generation (0 is the starting population)"));
  assert.ok(texts(scene).some((t) => t.text === "share of the population" && t.rotate === -90));
  for (const s of detail.shares) assert.ok(texts(scene).some((t) => t.text.startsWith(`${s.name} `) && t.fill === STRATEGY_COLORS[s.name]), `${s.name} is named`);
  assert.equal(scene.heading.subtitle, "Thick line: mean over seeds. Band: range of the seeds (min-max), as fewer than 5 have reached the generation. Faint lines: single seeds. Seeds that have not reached a generation are not in it.");
  assert.doesNotMatch(scene.heading.subtitle, /bootstrap/, "four seeds are too few to be called a bootstrap interval");
});

test("the band is named for what it is, from the intervals on the chart: a bootstrap interval, the range of the seeds, or both, or nothing for one seed", () => {
  const enough = makeDetail(0.5, 60, { seeds: 6, finished: 6, partial: 0 });
  assert.equal(sharesScene({ detail: enough }).heading.subtitle, "Thick line: mean over seeds. Band: 95% bootstrap interval over seeds. Faint lines: single seeds. Seeds that have not reached a generation are not in it.");
  assert.match(giftShareScene({ detail: enough }).heading.subtitle, / Line: mean over seeds\. Band: 95% bootstrap interval over seeds\.$/);

  // four seeds finished and a fifth three generations in: five have reached the first three generations, four the rest
  const both = makeDetail(0.5, 60, { seeds: 6, finished: 4, partial: 3 });
  assert.equal(sharesScene({ detail: both }).heading.subtitle, "Thick line: mean over seeds. Band: 95% bootstrap interval over seeds where 5 or more have reached the generation, and the range of the seeds (min-max) where fewer have. Faint lines: single seeds. Seeds that have not reached a generation are not in it.");
  assert.match(giftShareScene({ detail: both }).heading.subtitle, /Band: 95% bootstrap interval over seeds where 5 or more have reached the generation, and the range of the seeds \(min-max\) where fewer have\.$/);

  const alone = makeDetail(0.5, 60, { seeds: 1, finished: 1, partial: 0 });
  assert.equal(sharesScene({ detail: alone }).heading.subtitle, "Thick line: mean over seeds. Faint lines: single seeds. Seeds that have not reached a generation are not in it.", "one seed has no band to describe");
  assert.doesNotMatch(giftShareScene({ detail: alone }).heading.subtitle, /Band/);

  assert.match(sharesScene({ detail: enough }).desc, /with the mean over seeds, a band \(95% bootstrap interval over seeds\), and each seed on its own\.$/, "the description for anyone who cannot see the chart says what the band is too");
  assert.match(sharesScene({ detail }).desc, /a band \(range of the seeds \(min-max\), as fewer than 5 have reached the generation\), and each seed/);
  assert.match(giftShareScene({ detail: both }).desc, /, with a band \(95% bootstrap interval over seeds where 5 or more have reached the generation, and the range of the seeds \(min-max\) where fewer have\)\.$/);
  assert.doesNotMatch(sharesScene({ detail: alone }).desc, /band/);
  assert.doesNotMatch(giftShareScene({ detail: alone }).desc, /band/);

  const odd = structuredClone(detail);
  odd.stats.minBootstrapSeeds = 9;
  assert.match(sharesScene({ detail: odd }).heading.subtitle, /as fewer than 9 have reached the generation/, "the number is the API's");
  for (const d of [enough, both, alone, odd]) for (const scene of [sharesScene({ detail: d }), giftShareScene({ detail: d })]) assert.ok(!CONCLUSION_WORDS.test(scene.heading.subtitle));
});

test("the shares chart's axes run from 0 to 1 and from the first generation to the last, and its baseline is the detail's", () => {
  const scene = sharesScene({ detail });
  const axisX = lines(scene).find((l) => l.x1 === l.x2 && l.stroke === "#34415a" && l.y2 > l.y1);
  const axisY = lines(scene).filter((l) => l.y1 === l.y2 && l.stroke === "#34415a").sort((a, b) => b.y1 - a.y1)[0];
  const top = texts(scene).find((t) => t.text === "1.00" && t.anchor === "end");
  const bottom = texts(scene).find((t) => t.text === "0.00" && t.anchor === "end");
  assert.ok(Math.abs(top.y - 4 - axisX.y1) < 1e-9, "1 is at the top of the plot");
  assert.ok(Math.abs(bottom.y - 4 - axisX.y2) < 1e-9, "and 0 at the bottom");
  const tft = pathPoints(paths(scene).find((p) => p.title === "TFT").d);
  assert.equal(tft.length, 8);
  assert.ok(Math.abs(tft[0][0] - axisY.x1) < 1e-9, "the first generation is at the left end of the axis");
  assert.ok(Math.abs(tft[7][0] - axisY.x2) < 1e-9, "and the last at its right end");

  const five = structuredClone(detail);
  five.baseline = 0.2;
  const other = sharesScene({ detail: five });
  assert.ok(texts(other).some((t) => t.text === "neutral baseline 0.20"));
  const dashed = lines(other).find((l) => l.dash === "6 4");
  const zero = texts(other).find((t) => t.text === "0.00" && t.anchor === "end").y - 4;
  const one = texts(other).find((t) => t.text === "1.00" && t.anchor === "end").y - 4;
  assert.ok(Math.abs(dashed.y1 - (zero + (one - zero) * 0.2)) < 1e-6, "drawn where the detail says");
});

test("a seed that is still running shows as far as it has got, and its line stops there", () => {
  const scene = sharesScene({ detail });
  const partialLine = paths(scene).filter((p) => p.stroke === STRATEGY_COLORS.TFT && p.opacity === 0.22).map((p) => pathPoints(p.d).length);
  assert.deepEqual(partialLine.sort(), [3, 8, 8, 8]);
});

test("the gift share chart is a single line over a fixed 0 to 1 and has no seed lines", () => {
  const scene = giftShareScene({ detail });
  assert.equal(paths(scene).filter((p) => p.title === "gifts").length, 1);
  assert.equal(paths(scene).filter((p) => p.opacity === 0.22 && p.stroke).length, 0);
  assert.ok(texts(scene).some((t) => t.text === "gift income / all income"));
  assert.ok(scene.height < sharesScene({ detail }).height);
  const mean = pathPoints(paths(scene).find((p) => p.title === "gifts").d);
  assert.equal(mean.length, 8);
});

// ---- how partnerships ended -------------------------------------------------------------------------------

test("each row of the endings chart adds up to the whole width, and each piece is its share of that row", () => {
  const scene = endingsScene({ detail });
  const pieces = rects(scene).filter((r) => r.title && Object.values(REASON_LABELS).some((l) => r.title.startsWith(l)));
  const byRow = new Map();
  for (const p of pieces) byRow.set(p.y, [...(byRow.get(p.y) ?? []), p]);
  assert.equal(byRow.size, 3, "all partnerships, those without a BETRAYER, those with one");
  const rows = [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  const barW = rows[0].reduce((s, p) => s + p.w, 0);
  for (const row of rows) assert.ok(Math.abs(row.reduce((s, p) => s + p.w, 0) - barW) < 1e-6, "every row is the same total width");
  const [all, without, withBetrayer] = rows;
  for (const [row, count] of [[all, (e) => e.n], [without, (e) => e.withoutBetrayer], [withBetrayer, (e) => e.withBetrayer]]) {
    const total = detail.endings.reduce((s, e) => s + count(e), 0);
    for (const e of detail.endings.filter((x) => count(x) > 0)) {
      const piece = row.find((p) => p.title.startsWith(REASON_LABELS[e.reason]));
      assert.ok(Math.abs(piece.w / barW - count(e) / total) < 1e-9, `${e.reason}: ${piece.w / barW} against ${count(e) / total}`);
      assert.equal(piece.fill, ENDING_COLORS[e.reason]);
    }
  }
  assert.deepEqual(without.map((p) => p.fill).includes(ENDING_COLORS.betrayal), false, "a pair with no BETRAYER in it is never ended by betrayal");
  assert.ok(withBetrayer.some((p) => p.fill === ENDING_COLORS.betrayal));
  assert.ok(texts(scene).some((t) => /^All partnerships \(\d/.test(t.text)));
  for (const l of Object.values(REASON_LABELS)) assert.ok(texts(scene).some((t) => t.text === l), `the key names "${l}"`);
});

test("a row with no partnerships in it is said to be empty rather than drawn as a bar", () => {
  const empty = structuredClone(detail);
  for (const e of empty.endings) {
    e.withBetrayer = 0;
    e.withoutBetrayer = e.n;
  }
  const scene = endingsScene({ detail: empty });
  assert.ok(texts(scene).some((t) => t.text === "none"));
  assert.ok(texts(scene).some((t) => t.text === "A BETRAYER in the pair (0)"));
});

// ---- length ------------------------------------------------------------------------------------------------

test("lengths are bars in seconds from zero, in proportion, with the interval marked where there is one", () => {
  const scene = lengthScene({ detail });
  const rows = lengthRows(detail);
  assert.deepEqual(rows.map((r) => r.id), ["configured", "expected", "measured", "withoutBetrayer", "separation", "endedMean"]);
  const bars = rects(scene).filter((r) => r.title);
  assert.equal(bars.length, rows.length);
  const unit = bars[0].w / rows[0].value;
  rows.forEach((r, i) => assert.ok(Math.abs(bars[i].w - r.value * unit) < 1e-6 || r.value * unit < 1, `${r.id}: ${bars[i].w} against ${r.value * unit}`));
  assert.equal(bars[0].x, bars[3].x, "from the same zero");
  assert.ok(lines(scene).filter((l) => l.stroke === "#ffffff" && l.y1 === l.y2).length >= 1, "an interval line for a measured length");
  assert.ok(texts(scene).some((t) => /^\d+(\.\d+)? s \[/.test(t.text)), "with its numbers written beside the bar");
});

test("the configured length and half of it are marked on the axis, and nothing is marked for a partnership that never ends", () => {
  const scene = lengthScene({ detail });
  const marks = lines(scene).filter((l) => l.dash === "5 4");
  assert.equal(marks.length, 2);
  const bars = rects(scene).filter((r) => r.title);
  const configuredEnd = bars[0].x + bars[0].w;
  assert.ok(marks.some((m) => Math.abs(m.x1 - configuredEnd) < 1e-6), "one at the end of the configured bar");
  assert.ok(marks.some((m) => Math.abs(m.x1 - (bars[0].x + bars[0].w / 2)) < 1e-6), "and one halfway");
  const named = (text) => texts(scene).find((t) => t.text === text);
  assert.ok(named("configured, 60 s") && named("half of it, 30 s"));
  assert.equal(named("configured, 60 s").anchor, "start", "the captions run away from each other,");
  assert.equal(named("half of it, 30 s").anchor, "end", "so two lines that are close do not have their captions on top of each other");
  assert.ok(named("half of it, 30 s").x < named("configured, 60 s").x);

  const forever = makeDetail(0, "never", { lengths: [15, Infinity] });
  const s2 = lengthScene({ detail: forever });
  assert.equal(lines(s2).filter((l) => l.dash === "5 4").length, 0);
  assert.ok(texts(s2).some((t) => t.text === "configured: never"));
  assert.deepEqual(lengthRows(forever).map((r) => r.id).filter((id) => id === "configured" || id === "expected"), []);
});

test("with nothing measured there is a sentence, not a chart", () => {
  const nothing = structuredClone(detail);
  nothing.length = { configured: 60, expectedFromSeparation: 30, measured: null, measuredWithoutBetrayer: null, measuredFromSeparation: null, endedMean: null, partnerships: 0 };
  const s = lengthScene({ detail: nothing });
  assert.equal(lengthRows(nothing).length, 2, "the configured ones are still there to draw");
  nothing.length.configured = "never";
  const s2 = lengthScene({ detail: nothing });
  assert.ok(texts(s2).some((t) => /never end by separation, and none has ended another way yet/.test(t.text)));
  assert.ok(s.items.length > 0);
});

// ---- income ------------------------------------------------------------------------------------------------

test("income is stacked by where it came from, in proportion, with the share that was gifts written beside it", () => {
  const scene = incomeScene({ detail });
  const tft = detail.income[2];
  const parts = rects(scene).filter((r) => r.title && r.title.startsWith("TFT,"));
  assert.equal(parts.length, tft.killPerMinute > 0 ? 3 : 2, "no piece for what a strategy never earned from");
  const unit = parts[0].w / tft.foodPerMinute;
  assert.ok(Math.abs(parts[1].w - tft.giftPerMinute * unit) < 1e-6);
  assert.equal(parts[0].fill, INCOME_COLORS.food);
  assert.equal(parts[1].fill, INCOME_COLORS.gift);
  assert.ok(Math.abs(parts[1].x - (parts[0].x + parts[0].w)) < 1e-6, "end to end");
  const share = Math.round(tft.giftShare * 100);
  assert.ok(texts(scene).some((t) => t.text === `gifts: ${share}% of it`), `${share}%`);
  const betrayer = rects(scene).filter((r) => r.title && r.title.startsWith("BETRAYER,"));
  assert.equal(betrayer.length, 3, "the one that kills has a piece for kills");
  assert.ok(texts(scene).some((t) => t.text === "mass per player per minute"));
  for (const part of ["foraging (pellets eaten)", "gifts received", "kills (mass taken from victims)"]) assert.ok(texts(scene).some((t) => t.text === part));
});

test("a strategy nobody played is said to have no players", () => {
  const d = structuredClone(detail);
  Object.assign(d.income[0], { playerMinutes: 0, foodPerMinute: null, giftPerMinute: null, killPerMinute: null, giftShare: null });
  assert.ok(texts(incomeScene({ detail: d })).some((t) => t.text === "no players of this strategy"));
});

test("every chart reads without conclusions, and its file is well formed, with and without its heading", () => {
  const scenes = { shares: sharesScene({ detail }), gifts: giftShareScene({ detail }), endings: endingsScene({ detail }), length: lengthScene({ detail }), income: incomeScene({ detail }) };
  for (const [name, scene] of Object.entries(scenes)) {
    for (const t of [...sceneTexts(scene), scene.heading.title, scene.heading.subtitle ?? ""]) assert.ok(!CONCLUSION_WORDS.test(t), `${name}: "${t}"`);
    wellFormed(toSvgString(scene));
    wellFormed(toSvgString(withHeading(scene)));
    assert.ok(scene.width > 0 && scene.height > 0, name);
    assert.ok(scene.desc.length > 20 || name === "length", `${name} has a description`);
    for (const item of scene.items) if (item.t === "text") assert.ok(item.x >= -1 && item.x <= scene.width + 1 && item.y >= -1 && item.y <= scene.height + 1, `${name}: text "${item.text}" at ${item.x}, ${item.y} is outside ${scene.width} x ${scene.height}`);
  }
});
