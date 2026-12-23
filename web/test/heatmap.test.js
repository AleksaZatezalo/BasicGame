import test from "node:test";
import assert from "node:assert/strict";
import { colorDomain, heatmapScene } from "../src/lab/heatmap.js";
import { describeCell, describeShares } from "../src/lab/model.js";
import { STRATEGY_COLORS, THEME, textOn, viridis } from "../src/lab/palette.js";
import { formatMetric, formatValue, textWidth } from "../src/lab/scale.js";
import { sceneTexts, toSvgString, withHeading } from "../src/lab/svg.js";
import { crossingsAlongRow, gainAt } from "../src/lab/boundary.js";
import { NAMES_WITH_PREDATOR, makeSummary, withMeasured } from "./fixture.js";
import { CONCLUSION_WORDS, pathPoints, wellFormed } from "./xml.js";

const summary = makeSummary(); // 3 x 3 cells, 4 seeds planned and 3 finished in each
const complete = makeSummary({ seeds: 3, finished: 3, partial: 0 });
const six = makeSummary({ seeds: 6, finished: 6, partial: 0 }); // from five seeds on, an interval is a bootstrap
const groups = (scene) => scene.items.filter((i) => i.t === "g" && i.hit);
const groupFor = (scene, key) => groups(scene).find((g) => g.hit.id === key);
const textsOf = (g) => g.items.filter((i) => i.t === "text").map((i) => i.text);
// a cell's colour and marks are a layer of their own, under the boundary; its text and click target are over it
const underFor = (scene, key) => scene.items.find((i) => i.t === "g" && !i.hit && i.cell === key);
const fillOf = (scene, key) => underFor(scene, key).items[0].fill;
const top = (scene) => scene.items.filter((i) => i.t !== "g");
// The key wraps its sentences over several lines of text, so they are read joined
const sentences = (scene) => sceneTexts(scene).join(" ");

test("one cell for every pair of values: gains across, lengths up, the longest at the top", () => {
  const { scene, cells } = heatmapScene({ summary, metric: "tftShare" });
  assert.equal(groups(scene).length, 9);
  const at = (g, l) => cells.find((c) => c.key === `${g}:${l}`);
  assert.ok(at(0, 15).x < at(0.5, 15).x && at(0.5, 15).x < at(1, 15).x, "the gain grows to the right");
  assert.ok(at(0, 15).y > at(0, 60).y && at(0, 60).y > at(0, 240).y, "and the length upwards");
  assert.equal(at(0, 15).x, at(0, 240).x);
  assert.equal(at(0, 15).y - at(0, 60).y, at(0, 15).h);
  for (const c of cells) assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= scene.width && c.y + c.h <= scene.height);
  const labelsAt = scene.items.filter((i) => i.t === "text");
  for (const g of [0, 0.5, 1]) assert.ok(labelsAt.some((t) => t.text === String(g) && Math.abs(t.x - (at(g, 15).x + at(g, 15).w / 2)) < 1e-9), `a label for gain ${g}, centred under its column`);
  for (const l of [15, 60, 240]) assert.ok(labelsAt.some((t) => t.text === String(l) && t.anchor === "end"), `a label for length ${l}`);
  assert.ok(labelsAt.some((t) => t.text === "How much a killer gains"));
  assert.ok(labelsAt.some((t) => t.text === "How long partnerships last"));
  assert.ok(labelsAt.some((t) => /configured mean, in seconds/.test(t.text)), "with its unit");
});

test("a cell is coloured by its mean on viridis, over a fixed 0 to 1 for a share, and its text is readable on that colour", () => {
  const { scene, domain } = heatmapScene({ summary, metric: "tftShare" });
  assert.deepEqual(domain, { lo: 0, hi: 1, fixed: true });
  for (const cell of summary.cells) {
    const key = `${cell.killerGain}:${cell.meanPartnership}`;
    const g = groupFor(scene, key);
    const want = viridis(cell.metrics.tftShare.mean);
    assert.equal(fillOf(scene, key), want, `cell ${key}`);
    const value = g.items.find((i) => i.t === "text");
    assert.equal(value.text, formatMetric(summary.metrics.tftShare, cell.metrics.tftShare.mean));
    assert.equal(value.fill, textOn(want));
  }
  const colours = new Set(summary.cells.map((c) => viridis(c.metrics.tftShare.mean)));
  assert.ok(colours.size >= 5, "the fixture's cells differ, and so do their colours");
});

test("each cell shows its value, its interval and how many seeds it is from", () => {
  const { scene } = heatmapScene({ summary: complete, metric: "tftShare" });
  const cell = complete.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60);
  const texts = textsOf(groupFor(scene, "0.5:60"));
  const f = (x) => formatMetric(complete.metrics.tftShare, x);
  assert.deepEqual(texts, [f(cell.metrics.tftShare.mean), `min-max [${f(cell.metrics.tftShare.lo)}, ${f(cell.metrics.tftShare.hi)}]`, "3 seeds"], "three seeds: their range, and it says so");
});

test("a range says min-max in its cell where there is room, and is otherwise the same two numbers in brackets; a bootstrap interval is only the brackets", () => {
  const f = (summary, x) => formatMetric(summary.metrics.tftShare, x);
  const interval = (summary, key) => textsOf(groupFor(heatmapScene({ summary, metric: "tftShare" }).scene, key))[1];
  const at = (summary) => summary.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60).metrics.tftShare;
  assert.equal(interval(complete, "0.5:60"), `min-max [${f(complete, at(complete).lo)}, ${f(complete, at(complete).hi)}]`);
  assert.equal(interval(six, "0.5:60"), `[${f(six, at(six).lo)}, ${f(six, at(six).hi)}]`, "no word: the heading and the label say what it is");
  const alone = makeSummary({ seeds: 1, finished: 1, partial: 0 });
  assert.equal(interval(alone, "0.5:60"), "one seed");

  // six columns are 103 wide: "min-max [0.xxx, 0.xxx]" would not fit in them, and the brackets do
  const narrow = makeSummary({ gains: [0, 0.2, 0.4, 0.6, 0.8, 1], lengths: [15, 60], seeds: 3, finished: 3, partial: 0 });
  const { scene, cells } = heatmapScene({ summary: narrow, metric: "tftShare" });
  const box = cells.find((c) => c.key === "0.4:60");
  const value = narrow.cells.find((c) => c.killerGain === 0.4 && c.meanPartnership === 60).metrics.tftShare;
  const brackets = `[${f(narrow, value.lo)}, ${f(narrow, value.hi)}]`;
  assert.ok(textWidth(`min-max ${brackets}`, 10.5) + 12 > box.w && textWidth(brackets, 10.5) + 12 <= box.w, "the room is between the two");
  assert.deepEqual(textsOf(groupFor(scene, "0.4:60")), [f(narrow, value.mean), brackets, "3 seeds"], "all three lines are kept, with the shorter interval");
  assert.match(groupFor(scene, "0.4:60").hit.label, /min-max 0\.\d{3} to 0\.\d{3}/, "and the label, which has all the room it needs, says min-max");
});

test("the heading says what the brackets in the cells are, from the cells that have them: a bootstrap interval, the range, or both", () => {
  const subtitle = (summary, metric = "tftShare") => heatmapScene({ summary, metric }).scene.heading.subtitle;
  const unit = "share of the population. Each cell is the mean over the seeds that have finished";
  assert.equal(subtitle(complete), `${unit}, with the range of the seeds (min-max), as fewer than 5 have finished.`);
  assert.equal(subtitle(six), `${unit}, with a 95% bootstrap interval over seeds.`);
  const mixed = structuredClone(six);
  mixed.cells[0].metrics.tftShare = { ...mixed.cells[0].metrics.tftShare, n: 4, kind: "range" };
  assert.equal(subtitle(mixed), `${unit}, with a 95% bootstrap interval over seeds where 5 or more have finished, and the range of the seeds (min-max) where fewer have.`);
  const intervalText = (summary, key) => textsOf(groupFor(heatmapScene({ summary, metric: "tftShare" }).scene, key))[1];
  assert.match(intervalText(mixed, `${mixed.cells[0].killerGain}:${mixed.cells[0].meanPartnership}`), /^min-max \[/);
  assert.match(intervalText(mixed, `${mixed.cells[1].killerGain}:${mixed.cells[1].meanPartnership}`), /^\[/);
  assert.equal(subtitle(makeSummary({ seeds: 1, finished: 1, partial: 0 })), `${unit}.`, "one seed has no interval to describe");
  assert.equal(subtitle(makeSummary({ skip: () => true })), `${unit}.`, "and neither has a grid in which no seed has finished");
  assert.equal(subtitle(complete, "giftRate"), "gifts delivered per player per minute. Each cell is the mean over the seeds that have finished, with the range of the seeds (min-max), as fewer than 5 have finished.", "the same for every metric");
  const odd = structuredClone(complete);
  odd.stats = { ...odd.stats, minBootstrapSeeds: 9 };
  assert.match(subtitle(odd), /as fewer than 9 have finished\.$/, "and the number is the API's");
  for (const s of [complete, six, mixed]) assert.ok(!CONCLUSION_WORDS.test(subtitle(s)));
});

test("a cell that is not complete is marked by hatching, a dashed outline and its count, never only by colour", () => {
  const partial = heatmapScene({ summary, metric: "tftShare" }).scene;
  const done = heatmapScene({ summary: complete, metric: "tftShare" }).scene;
  const g = groupFor(partial, "0:15");
  const under = underFor(partial, "0:15");
  assert.ok(under.items.some((i) => i.t === "rect" && i.fill === "url(#heat-hatch)"), "hatched");
  assert.ok(under.items.some((i) => i.t === "rect" && i.dash), "outlined with dashes");
  assert.ok(textsOf(g).includes("3 of 4 seeds"), "says how many");
  assert.ok(g.items.find((i) => i.t === "text" && i.text === "3 of 4 seeds").italic);
  assert.deepEqual(partial.defs.map((d) => d.id), ["heat-hatch"]);
  for (const key of done.items.filter((i) => i.t === "g" && !i.hit).map((i) => i.cell)) {
    assert.ok(!underFor(done, key).items.some((i) => (i.t === "rect" && i.fill === "url(#heat-hatch)") || i.dash), "complete cells have neither");
  }
  assert.match(sentences(partial), /fewer seeds have finished than are planned/, "and the key says what it means");
  assert.doesNotMatch(sentences(done), /fewer seeds/, "which a complete grid does not need");
});

test("a cell with no finished seed has no value, no colour from the scale, and says where it stands", () => {
  const sparse = makeSummary({ skip: (g, l) => g === 1 && l === 240 });
  const { scene } = heatmapScene({ summary: sparse, metric: "tftShare" });
  const g = groupFor(scene, "1:240");
  assert.equal(fillOf(scene, "1:240"), THEME.panel3);
  assert.deepEqual(textsOf(g), ["\u2013", "not started"]);
  assert.ok(underFor(scene, "1:240").items.some((i) => i.fill === "url(#heat-hatch)"));
  assert.match(g.hit.label, /no seed has finished \(not started\)/);
  const running = makeSummary({ finished: 0, partial: 2 });
  const [run] = groups(heatmapScene({ summary: running, metric: "tftShare" }).scene);
  assert.ok(textsOf(run).join(" ").includes("none finished,"), textsOf(run).join("|"));
});

test("cells that are open are outlined and lettered in the order they were opened", () => {
  const { scene } = heatmapScene({ summary, metric: "tftShare", opened: ["0.5:60", "1:240"] });
  const letters = (key) => groupFor(scene, key).items.filter((i) => i.t === "text" && /^[AB]$/.test(i.text)).map((i) => i.text);
  assert.deepEqual(letters("0.5:60"), ["A"]);
  assert.deepEqual(letters("1:240"), ["B"]);
  assert.deepEqual(letters("0:15"), []);
  assert.ok(groupFor(scene, "0.5:60").items.some((i) => i.t === "rect" && i.sw === 3), "with a heavy outline, over the boundary and the text");
  assert.match(groupFor(scene, "0.5:60").hit.label, / Open as A\.$/, "and for anyone who cannot see the outline, the label says so");
  assert.match(groupFor(scene, "1:240").hit.label, / Open as B\.$/);
  assert.doesNotMatch(groupFor(scene, "0:15").hit.label, /Open as/);
});

test("every cell can be reached by keyboard and says everything its colour and text do", () => {
  const { scene } = heatmapScene({ summary, metric: "tftShare" });
  for (const cell of summary.cells) {
    const g = groupFor(scene, `${cell.killerGain}:${cell.meanPartnership}`);
    assert.equal(g.hit.label, describeCell(summary, cell, "tftShare"));
    assert.equal(g.title, g.hit.label, "and it is the tooltip as well");
  }
  assert.match(groupFor(scene, "0.5:60").hit.label, /^Killer gain 0\.5, partnerships last 60 s: TFT share 0\.\d{3}, min-max 0\.\d{3} to 0\.\d{3}, from 3 of 4 seeds, not complete\. w minus its threshold \u22120\.\d{3}\.$/);
  const enough = heatmapScene({ summary: six, metric: "tftShare" }).scene;
  assert.match(groupFor(enough, "0.5:60").hit.label, /^Killer gain 0\.5, partnerships last 60 s: TFT share 0\.\d{3}, 95% bootstrap interval 0\.\d{3} to 0\.\d{3}, from 6 seeds\. w minus its threshold \u22120\.\d{3}\.$/);
});

test("the colour bar has the neutral baseline marked for a share, and none for a rate", () => {
  const shares = heatmapScene({ summary, metric: "tftShare" }).scene;
  const rate = heatmapScene({ summary, metric: "giftRate" });
  const t = (scene) => sceneTexts(scene);
  assert.ok(t(shares).includes("neutral baseline"));
  assert.ok(t(shares).includes("0.25"));
  assert.ok(!t(rate.scene).includes("neutral baseline"));
  const bar = shares.items.filter((i) => i.t === "rect" && i.w === 16 && i.fill);
  assert.ok(bar.length >= 60, "drawn as slices, which an exported file needs no gradient for");
  assert.equal(bar[0].fill, viridis(1 - 0.5 / bar.length), "the top is the high end");
  assert.equal(bar.at(-1).fill, viridis(0.5 / bar.length));
  assert.ok(t(shares).includes("share of the population"), "and its unit is written");
});

test("a rate is coloured over zero to a round number above its largest mean", () => {
  const { domain } = heatmapScene({ summary, metric: "giftRate" });
  const max = Math.max(...summary.cells.map((c) => c.metrics.giftRate.mean));
  assert.equal(domain.fixed, false);
  assert.equal(domain.lo, 0);
  assert.ok(domain.hi >= max && domain.hi <= 1.5 * max + 1e-9, `${domain.hi} for a largest mean of ${max}`);
  assert.deepEqual(colorDomain(undefined, [], "x"), { lo: 0, hi: 1, fixed: false }, "with nothing to go on, 0 to 1");
  assert.deepEqual(colorDomain({ scale: [0, 1] }, [], "x"), { lo: 0, hi: 1, fixed: true });
});

test("the predicted boundary is drawn only when asked", () => {
  assert.equal(top(heatmapScene({ summary, metric: "tftShare", showBoundary: false }).scene).filter((i) => i.t === "path").length, 0);
  const on = heatmapScene({ summary, metric: "tftShare", showBoundary: true });
  assert.ok(on.boundary.lines.length >= 1);
  assert.equal(on.boundary.squares, 4);
  assert.equal(top(on.scene).filter((i) => i.t === "path").length, on.boundary.lines.length * 2, "an outline and a dashed line for each");
  const off = heatmapScene({ summary, metric: "tftShare", showBoundary: false });
  assert.deepEqual(off.boundary, { shown: false, lines: [], squares: 0 });
});

// The real smoke sweep (npm run lab -- sweep --preset smoke, at commit ce73226, config ebfe457b7efe4763): two seeds, five
// generations, the corners of the grid. What each cell measured, pooled over its seeds. The gifts' rules are the fixture's: 24 and 12.
const SMOKE = {
  "0:15": { w: 0.3779527559055118, mass: 349.1839751961672 },
  "1:15": { w: 0.3952254641909814, mass: 362.50295931271006 },
  "0:240": { w: 0.8187951807228916, mass: 371.5168624034034 },
  "1:240": { w: 0.8142493638676844, mass: 351.50273403495515 },
};
const smoke = () => withMeasured(makeSummary({ gains: [0, 1], lengths: [15, 240] }), (g, l) => SMOKE[`${g}:${l}`]);

// the two ends of the boundary's first line, the one higher on the page first
const ends = (r) => {
  const line = r.boundary.lines[0];
  return [line[0], line.at(-1)].sort((p, q) => p[1] - q[1]);
};

// how far along from the first gain's place to the last gain's a pixel is, which for gains that are 0 and 1 is the gain itself
const gainOfPixel = (r, x) => (x - r.ticks.x[0].at) / (r.ticks.x.at(-1).at - r.ticks.x[0].at);

test("with the smoke data at 240 s the boundary crosses near killerGain 0.12, not 0.68", () => {
  const s = smoke();
  const r = heatmapScene({ summary: s, metric: "tftShare", showBoundary: true });
  assert.equal(r.boundary.lines.length, 1);
  const [topEnd] = ends(r);
  const topRow = r.ticks.y.find((t) => t.value === 240).at;
  assert.ok(Math.abs(topEnd[1] - topRow) < 1e-9, "one end of the line is on the top row, which is the 240 s row");
  const g = gainOfPixel(r, topEnd[0]);
  assert.ok(Math.abs(g - 0.12) < 0.02, `crosses at killerGain ${g.toFixed(4)}`);
  assert.ok(Math.abs(g - 0.68) > 0.5, "and not where a straight line through the margins at the two cells would put it");

  // the margins at the two cells, which the cells say and which are not what is interpolated: they are +0.319 and -0.154
  const margins = s.cells.filter((c) => c.meanPartnership === 240).map((c) => c.theory.margin.value);
  assert.ok(margins[0] > 0 && margins[1] < 0);
  assert.ok(Math.abs(margins[0] / (margins[0] - margins[1]) - 0.675) < 0.01, "(which would have given 0.67)");

  // it is the row's own crossing, found from the measured numbers alone
  const row = [SMOKE["0:240"], SMOKE["1:240"]];
  const [crossing] = crossingsAlongRow({ gains: [0, 1], cells: row, benefit: 24, cost: 12, gainStep: s.boundary.gainStep });
  assert.ok(Math.abs(g - crossing) < 1e-6, `${g} against ${crossing}`);
});

test("at 15 s the smoke data never reaches its threshold, so the line leaves the first column between the rows", () => {
  const r = heatmapScene({ summary: smoke(), metric: "tftShare", showBoundary: true });
  const [, bottomEnd] = ends(r);
  assert.ok(Math.abs(bottomEnd[0] - r.ticks.x[0].at) < 1e-9, "on the first gain's place");
  const [low, high] = [r.ticks.y.find((t) => t.value === 15).at, r.ticks.y.find((t) => t.value === 240).at];
  assert.ok(bottomEnd[1] < low && bottomEnd[1] > high, "between the two rows' places");
});

test("on gains that are not evenly spaced the boundary is where its gain is on the axis, not where its cell is", () => {
  // 0, 0.05 and 1: three cells in a row at 240 s, with w and M that bring w to its threshold between 0.05 and 1
  const measured = { 0: { w: 0.82, mass: 370 }, 0.05: { w: 0.82, mass: 369 }, 1: { w: 0.81, mass: 351 } };
  const s = withMeasured(makeSummary({ gains: [0, 0.05, 1], lengths: [15, 240] }), (g, l) => (l === 240 ? measured[g] : { w: 0.3, mass: 350 }));
  const r = heatmapScene({ summary: s, metric: "tftShare", showBoundary: true });
  const [crossing] = crossingsAlongRow({ gains: [0, 0.05, 1], cells: [measured[0], measured[0.05], measured[1]], benefit: 24, cost: 12, gainStep: s.boundary.gainStep });
  assert.ok(crossing > 0.05 && crossing < 0.5, `${crossing}`);
  const [topEnd] = ends(r);
  const [x0, x1, x2] = r.ticks.x.map((t) => t.at);
  assert.ok(Math.abs(topEnd[0] - (x0 + crossing * (x2 - x0))) < 0.01, `at ${topEnd[0]}, the gain ${crossing} on an axis from ${x0} (0) to ${x2} (1)`);
  assert.ok(topEnd[0] > x1 && topEnd[0] < x1 + (x2 - x1) * 0.4, "so a little past the second cell's place, as 0.1 is a little past 0.05, and not halfway to the third");
  assert.ok(Math.abs(gainAt([0, 0.05, 1], 1 + (topEnd[0] - x1) / (x2 - x1)) - crossing) < 0.01, "in proportion between the two places it is between");
});

test("the boundary at a length is where the interpolated w meets the threshold, with the longest partnerships at the top", () => {
  // no mass to gain from, so the threshold is 1/2 whatever the gain, and a line where w is 1/2: w goes from 0.3 at 15 s to 0.9 at 60 s,
  // so it is a third of the way from the 15 s row's place to the 60 s one's
  const s = withMeasured(makeSummary({ gains: [0, 1], lengths: [15, 60, 240] }), (g, l) => ({ w: l === 15 ? 0.3 : 0.9, mass: 0 }));
  const r = heatmapScene({ summary: s, metric: "tftShare", showBoundary: true });
  const y = (l) => r.ticks.y.find((t) => t.value === l).at;
  assert.equal(r.boundary.lines.length, 1);
  const [a, b] = ends(r);
  assert.ok(Math.abs(a[1] - b[1]) < 1e-9, "level, as the threshold does not depend on the gain");
  assert.ok(Math.abs(a[1] - (y(15) + (y(60) - y(15)) / 3)) < 0.5, `${a[1]} for rows at ${y(15)} and ${y(60)}: a third of the way up from the shortest`);
  assert.ok(y(15) > y(240), "(and the shortest is the bottom row)");
});

test("a summary that does not say how fine to look has no boundary rather than a wrong one", () => {
  const s = smoke();
  delete s.boundary.gainStep;
  const r = heatmapScene({ summary: s, metric: "tftShare", showBoundary: true });
  assert.deepEqual(r.boundary.lines, []);
  assert.equal(r.boundary.squares, 0);
  assert.doesNotThrow(() => toSvgString(r.scene));
});

test("the cell's colours are under the boundary, and its text and click target are over it, in an outline that keeps it readable", () => {
  const on = heatmapScene({ summary, metric: "tftShare", showBoundary: true }).scene;
  const off = heatmapScene({ summary, metric: "tftShare", showBoundary: false }).scene;
  const at = (scene, pred) => scene.items.findIndex(pred);
  const lastFill = on.items.map((i, k) => (i.t === "g" && !i.hit && i.cell ? k : -1)).filter((k) => k >= 0).at(-1);
  const firstLine = at(on, (i) => i.t === "path");
  const firstTop = at(on, (i) => i.t === "g" && i.hit);
  assert.ok(lastFill < firstLine && firstLine < firstTop, "colours, then the line, then the cells' text");
  const g = groupFor(on, "0.5:60");
  const target = g.items[0];
  const cell = heatmapScene({ summary, metric: "tftShare", showBoundary: true }).cells.find((c) => c.key === "0.5:60");
  assert.deepEqual([target.t, target.x, target.y, target.w, target.h, target.opacity], ["rect", cell.x, cell.y, cell.w, cell.h, 0], "an invisible rectangle over the whole cell takes the clicks");
  assert.notEqual(target.fill, "none", "and is painted, which is what makes it take them");
  const withText = g.items.filter((i) => i.t === "text");
  assert.ok(withText.length >= 4 && withText.every((t) => typeof t.halo === "string"), "with the boundary on, every piece of text has an outline");
  for (const t of withText) assert.notEqual(t.halo, t.fill, "in the colour the text is not");
  assert.ok(groupFor(off, "0.5:60").items.filter((i) => i.t === "text").every((t) => t.halo === undefined), "and with it off, none");
  const file = toSvgString(on);
  assert.match(file, /paint-order="stroke"/);
  assert.match(file, /stroke-linejoin="round"/);
  wellFormed(file);
});

test("the neutral baseline is marked on the colour bar at its own value, and is the summary's", () => {
  for (const baseline of [0.25, 0.2]) {
    const s = structuredClone(summary);
    s.baseline = baseline;
    const { scene } = heatmapScene({ summary: s, metric: "tftShare" });
    const bar = scene.items.find((i) => i.t === "rect" && i.stroke === "#34415a" && i.w === 16);
    const mark = scene.items.find((i) => i.t === "line" && i.sw === 2.2);
    assert.ok(Math.abs(mark.y1 - (bar.y + bar.h * (1 - baseline))) < 1e-9, `${baseline}: ${mark.y1} on a bar from ${bar.y} to ${bar.y + bar.h}`);
    assert.ok(scene.items.some((i) => i.t === "text" && i.text === String(baseline)), "with its value written");
  }
});

test("with five strategies the baseline is 0.20, and the colour bar's 0.25 tick gives way to its label rather than lie on it", () => {
  const five = makeSummary({ names: NAMES_WITH_PREDATOR });
  assert.equal(five.baseline, 0.2, "one in five, from the number of strategies the sweep was made with");
  const { scene } = heatmapScene({ summary: five, metric: "tftShare" });
  const bar = scene.items.find((i) => i.t === "rect" && i.stroke === "#34415a" && i.w === 16);
  const labels = scene.items.filter((i) => i.t === "text" && i.x > bar.x + bar.w && i.y >= bar.y - 12 && i.y <= bar.y + bar.h + 12);
  const written = labels.map((t) => t.text);
  assert.deepEqual(written.filter((t) => /^[01]?\.?\d*$/.test(t)).sort(), ["0", "0.2", "0.5", "0.75", "1"], "0.25 is left out: it is 5% of the bar from 0.2, a dozen pixels");
  assert.ok(written.includes("neutral baseline"));
  const mark = scene.items.find((i) => i.t === "line" && i.sw === 2.2);
  assert.ok(Math.abs(mark.y1 - (bar.y + bar.h * 0.8)) < 1e-9, "the mark is a fifth of the way up");
  for (const a of labels) for (const b of labels) if (a !== b) assert.ok(Math.abs(a.y - b.y) >= 10 || Math.abs(a.x - b.x) > 60, `"${a.text}" and "${b.text}" are ${Math.abs(a.y - b.y).toFixed(1)} apart`);

  // the four-strategy sweeps of before have their quarter, where the tick is the mark
  const four = heatmapScene({ summary, metric: "tftShare" }).scene;
  const fourBar = four.items.find((i) => i.t === "rect" && i.stroke === "#34415a" && i.w === 16);
  const fourLabels = four.items.filter((i) => i.t === "text" && i.x > fourBar.x + fourBar.w && i.y >= fourBar.y - 12 && i.y <= fourBar.y + fourBar.h + 12).map((t) => t.text);
  assert.equal(fourLabels.filter((t) => t === "0.25").length, 1, "once, as the baseline's");
  for (const t of ["0", "0.5", "0.75", "1"]) assert.ok(fourLabels.includes(t), t);
});

test("with the boundary on, each cell says its margin, and the key says what the line is, or why there is none", () => {
  const on = heatmapScene({ summary, metric: "tftShare", showBoundary: true }).scene;
  const cell = summary.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60);
  assert.ok(textsOf(groupFor(on, "0.5:60")).some((t) => t === `margin \u22120.${String(Math.abs(Math.round(cell.theory.margin.value * 100))).padStart(2, "0")}`), textsOf(groupFor(on, "0.5:60")).join("|"));
  assert.match(sentences(on), /predicted boundary: w equals its threshold/);
  assert.match(sentences(on), /w and M are interpolated between the cells/, "and says what is interpolated, which is not the margin");
  assert.doesNotMatch(sentences(on), /straight lines|margins? (is|are) interpolated/);
  const off = heatmapScene({ summary, metric: "tftShare" }).scene;
  assert.doesNotMatch(sentences(off), /predicted boundary|margin/);
  assert.match(sentences(on), /margin: w minus its threshold, in each cell/, "and the key says what a margin is");
  const none = makeSummary({ gains: [0, 1], lengths: [15, 240], finished: 0, partial: 0 });
  assert.match(sentences(heatmapScene({ summary: none, metric: "tftShare", showBoundary: true }).scene), /needs theory values in four neighbouring cells/);
  const one = withMeasured(makeSummary({ gains: [0, 1], lengths: [15, 240] }), () => ({ w: 0.99, mass: 300 }));
  assert.match(sentences(heatmapScene({ summary: one, metric: "tftShare", showBoundary: true }).scene), /no crossing inside the grid/);
});

test("a grid with one value on an axis cannot have a boundary, and says so in either view, with each cell still saying its margin", () => {
  const shapes = {
    "one row": makeSummary({ gains: [0, 1], lengths: [2400], seeds: 3, finished: 3, partial: 0 }),
    "one column": makeSummary({ gains: [0.5], lengths: [15, 240], seeds: 3, finished: 3, partial: 0 }),
    "one cell": makeSummary({ gains: [1], lengths: [240], seeds: 3, finished: 3, partial: 0 }),
  };
  for (const [name, s] of Object.entries(shapes)) {
    for (const options of [{ metric: "tftShare" }, { view: "shares" }]) {
      const { scene, boundary } = heatmapScene({ summary: s, showBoundary: true, ...options });
      const text = sentences(scene);
      assert.match(text, /needs two values on each axis/, `${name}: ${options.view ?? options.metric}`);
      assert.doesNotMatch(text, /four neighbouring|no crossing|interpolated/, name);
      assert.equal(boundary.lines.length, 0, name);
      assert.match(text, /predicted boundary: w equals its threshold/, "the key still says what the line would be");
      assert.match(text, /margin: w minus its threshold, in each cell/);
      assert.doesNotMatch(sentences(heatmapScene({ summary: s, ...options }).scene), /needs two values/, "and it says nothing of the sort while the boundary is off");
    }
  }
  const margins = textsOf(groupFor(heatmapScene({ summary: shapes["one row"], metric: "tftShare", showBoundary: true }).scene, "0:2400")).filter((t) => t.startsWith("margin"));
  assert.equal(margins.length, 1, "the cells of a single row say theirs");
  // a grid of two by two keeps the notes it had
  assert.doesNotMatch(sentences(heatmapScene({ summary: makeSummary({ gains: [0, 1], lengths: [15, 240] }), metric: "tftShare", showBoundary: true }).scene), /needs two values/);
});

test("a grid of one column, or of one cell, keeps all of its text inside the figure, by the width the words take", () => {
  // the generous bound of the test below (0.6 em a letter) is wider than the words are: the longest line under the axis is 321 px in the page's
  // font at 10.5 px, which textWidth puts at 356, and a grid of one column is 168 px wide, with 104 of margin on its left
  const walk = (items) => items.flatMap((i) => (i.t === "g" ? walk(i.items) : [i]));
  const reachByWidth = (t) => {
    const size = t.size ?? 11;
    const w = textWidth(t.text, size, t.weight ?? 400);
    if (t.rotate) return { x0: t.x - size, x1: t.x + size, y0: t.y - w / 2, y1: t.y + w / 2 };
    const x0 = t.anchor === "middle" ? t.x - w / 2 : t.anchor === "end" ? t.x - w : t.x;
    return { x0, x1: x0 + w, y0: t.y - size, y1: t.y + 3 };
  };
  for (const s of [makeSummary({ gains: [1], lengths: [240] }), makeSummary({ gains: [0.5], lengths: [15, 60, 240] })]) {
    for (const view of ["metric", "shares"]) {
      for (const showBoundary of [false, true]) {
        const { scene } = heatmapScene({ summary: s, metric: "tftShare", view, showBoundary, opened: ["0.5:15", "1:240"] });
        for (const t of walk(scene.items).filter((i) => i.t === "text")) {
          const r = reachByWidth(t);
          const where = `${s.sweep.axes.meanPartnershipSeconds.length} rows ${view} boundary=${showBoundary}: "${t.text}" reaches x ${r.x0.toFixed(0)}..${r.x1.toFixed(0)}, y ${r.y0.toFixed(0)}..${r.y1.toFixed(0)} in ${scene.width} x ${scene.height}`;
          assert.ok(r.x0 >= 0 && r.x1 <= scene.width, where);
          assert.ok(r.y0 >= 0 && r.y1 <= scene.height, where);
        }
      }
    }
  }
});

test("a grid is never shorter than the title of its vertical axis, so that the title is not cut off: a row of one cell, or two rows of narrow ones, is made taller", () => {
  const titleLength = textWidth("How long partnerships last", 13, 600);
  const heights = {};
  for (const [gains, lengths] of [[[0, 1], [2400]], [[1], [240]], [[0, 1], [15, 240]], [[0, 0.25, 0.5, 0.75, 1], [15, 240]], [[0, 0.2, 0.4, 0.6, 0.8, 1], [15, 240]], [[0, 0.5, 1], [15, 60, 240]]]) {
    const { scene, cells } = heatmapScene({ summary: makeSummary({ gains, lengths }), metric: "tftShare" });
    const rows = lengths.length;
    const gridH = Math.max(...cells.map((c) => c.y + c.h)) - Math.min(...cells.map((c) => c.y));
    const title = scene.items.find((i) => i.t === "text" && i.text === "How long partnerships last");
    assert.ok(gridH >= titleLength + 24 - 1e-9, `${gains.length}x${rows}: a grid ${gridH} px tall has a title ${titleLength.toFixed(0)} px long`);
    assert.ok(title.y - titleLength / 2 >= 16 - 1e-9 && title.y + titleLength / 2 <= 16 + gridH + 1e-9, "centred on the grid, and inside its height");
    heights[`${gains.length}x${rows}`] = gridH / rows;
  }
  assert.ok(heights["2x1"] > 112 && heights["1x1"] > 112, "a single row is taller than a cell of a larger grid is");
  assert.equal(heights["2x2"], 112, "a grid that was tall enough is as it was");
  assert.equal(heights["3x3"], 112);
});

test("a partnership length of never is a row like any other", () => {
  const s = makeSummary({ lengths: [15, 240, Infinity] });
  assert.equal(s.sweep.axes.meanPartnershipSeconds[2], "never");
  const { scene, cells } = heatmapScene({ summary: s, metric: "tftShare" });
  assert.equal(groups(scene).length, 9);
  assert.ok(cells.some((c) => c.key === "0:never"));
  assert.ok(scene.items.some((i) => i.t === "text" && i.text === "never" && i.anchor === "end"));
  assert.match(groupFor(scene, "0:never").hit.label, /partnerships last never/);
});

// How far a piece of text reaches, with a generous width for each letter
const reach = (t) => {
  const w = t.text.length * (t.size ?? 11) * 0.6 * (t.weight >= 600 ? 1.1 : 1);
  if (t.rotate) return { x0: t.x - (t.size ?? 11), x1: t.x + (t.size ?? 11), y0: t.y - w / (t.anchor === "middle" ? 2 : 1), y1: t.y + w / 2 };
  const x0 = t.anchor === "middle" ? t.x - w / 2 : t.anchor === "end" ? t.x - w : t.x;
  return { x0, x1: x0 + w, y0: t.y - (t.size ?? 11), y1: t.y + 3 };
};

test("everything drawn is inside the scene, the key under a small grid and its longest line included", () => {
  const grids = [
    makeSummary({ gains: [0, 1], lengths: [15, 240] }),
    makeSummary({ gains: [0, 1], lengths: [15, 240], skip: (g, l) => g === 1 && l === 240 }),
    makeSummary({ gains: [0, 1], lengths: [2400] }), // one row: shorter than the title of its vertical axis is long
    makeSummary({ gains: [0, 0.2, 0.4, 0.6, 0.8, 1], lengths: [15, 240] }), // narrow cells, two rows
    summary,
    makeSummary({ gains: [0, 0.25, 0.5, 0.75, 1], lengths: [15, 30, 60, 120, 240] }),
    makeSummary({ gains: [0, 0.5, 1], lengths: [15, 60, Infinity] }),
  ];
  for (const s of grids) {
    for (const view of ["metric", "shares"]) {
    for (const metric of view === "shares" ? ["tftShare"] : Object.keys(s.metrics)) {
      for (const showBoundary of [false, true]) {
        const { scene } = heatmapScene({ summary: s, metric, view, showBoundary, opened: ["0:15"] });
        const walk = (items) => items.flatMap((i) => (i.t === "g" ? walk(i.items) : [i]));
        for (const t of walk(scene.items).filter((i) => i.t === "text")) {
          const r = reach(t);
          const where = `${s.sweep.axes.killerGain.length}x${s.sweep.axes.meanPartnershipSeconds.length} ${view} ${metric} boundary=${showBoundary}: "${t.text}" reaches x ${r.x0.toFixed(0)}..${r.x1.toFixed(0)}, y ${r.y0.toFixed(0)}..${r.y1.toFixed(0)} in ${scene.width} x ${scene.height}`;
          assert.ok(r.x0 >= -1 && r.x1 <= scene.width + 1, where);
          assert.ok(r.y0 >= -1 && r.y1 <= scene.height + 1, where);
        }
      }
    }
    }
  }
});

test("the scene reads without conclusions, for every metric, and its file is well formed with its heading above it", () => {
  for (const metric of Object.keys(summary.metrics)) {
    for (const showBoundary of [false, true]) {
      const { scene } = heatmapScene({ summary, metric, showBoundary, opened: ["0:15"] });
      for (const t of [...sceneTexts(scene), scene.heading.title, scene.heading.subtitle]) assert.ok(!CONCLUSION_WORDS.test(t), `"${t}"`);
      const file = toSvgString(withHeading(scene));
      wellFormed(file);
      assert.ok(file.includes(`<title>`), metric);
    }
  }
  const { scene } = heatmapScene({ summary, metric: "tftShare" });
  assert.equal(scene.heading.title, "Reciprocity survival: mean TFT share over the last 2 of 8 generations");
  assert.match(scene.heading.subtitle, /^share of the population\. Each cell is the mean over the seeds that have finished, with the range of the seeds \(min-max\), as fewer than 5 have finished\.$/);
  const titled = withHeading(scene);
  assert.ok(titled.height > scene.height);
  assert.equal(titled.items.at(-1).t, "g", "the chart itself is moved down as one group");
  assert.ok(titled.items.at(-1).dy > 0);
  assert.ok(sceneTexts(titled).includes("Reciprocity survival: mean TFT share over the last 2 of 8 generations"));
  assert.equal(withHeading({ width: 1, height: 1, items: [] }).items.length, 0, "no heading, no change");
  assert.match(heatmapScene({ summary, metric: "betrayalRate" }).scene.heading.title, /^Betrayal rate: mean over the last 2 of 8 generations$/);
});

test("the cells are the same whichever metric is shown, and only their numbers and colours change", () => {
  const a = heatmapScene({ summary, metric: "tftShare" });
  const b = heatmapScene({ summary, metric: "meanFitness" });
  assert.deepEqual(a.cells, b.cells);
  const fills = (r) => groups(r.scene).map((g) => fillOf(r.scene, g.hit.id));
  assert.notDeepEqual(fills(a), fills(b));
  assert.equal(a.scene.width, b.scene.width);
});

// ---- the view of every strategy's share ---------------------------------------------------------------------------

const five = makeSummary({ names: NAMES_WITH_PREDATOR, seeds: 3, finished: 3, partial: 0 });
const sharesOf = (cell, names) => names.map((n) => cell.tailShares[n].mean);
// the bands of a cell: the rectangles under its text with a strategy's colour, from the top down
const bandsOf = (scene, key) => underFor(scene, key).items.filter((i) => i.t === "rect" && Object.values(STRATEGY_COLORS).includes(i.fill));
const bandLabels = (scene, key) => groupFor(scene, key).items.filter((i) => i.t === "text");
const FRAME = 3;

test("in the view of every strategy's share each cell is cut into a band for each strategy, from the top in the sweep's order, as tall as its share", () => {
  const { scene, domain } = heatmapScene({ summary: five, view: "shares" });
  assert.equal(domain, null, "there is no colour scale: the colours are the strategies'");
  assert.equal(groups(scene).length, 9);
  for (const cell of five.cells) {
    const key = `${cell.killerGain}:${cell.meanPartnership}`;
    const box = underFor(scene, key).items[0];
    const bands = bandsOf(scene, key);
    assert.equal(bands.length, 5, key);
    assert.deepEqual(bands.map((b) => b.fill), NAMES_WITH_PREDATOR.map((n) => STRATEGY_COLORS[n]), "ALLC at the top, PREDATOR at the bottom");
    const inner = box.h - 2 * FRAME;
    const shares = sharesOf(cell, NAMES_WITH_PREDATOR);
    bands.forEach((b, i) => {
      assert.ok(Math.abs(b.h - shares[i] * inner) < 1e-9, `${key} ${NAMES_WITH_PREDATOR[i]}: ${b.h} high for a share of ${shares[i]}`);
      assert.ok(b.x === box.x + FRAME && Math.abs(b.w - (box.w - 2 * FRAME)) < 1e-9, "as wide as the cell inside its frame");
      if (i > 0) assert.ok(Math.abs(b.y - (bands[i - 1].y + bands[i - 1].h)) < 1e-9, "each starts where the one above ends");
    });
    assert.ok(Math.abs(bands[0].y - (box.y + FRAME)) < 1e-9);
    assert.ok(Math.abs(bands[4].y + bands[4].h - (box.y + box.h - FRAME)) < 1e-6, "and together they fill the cell");
  }
});

const WORDS = /^[A-Z]/; // a label that starts with a strategy's name
test("the bands that are tall enough say their share, with their strategy's name where every one of them has the room for it, and nothing where a share does not fit", () => {
  const { scene } = heatmapScene({ summary: five, view: "shares" });
  for (const cell of five.cells) {
    const key = `${cell.killerGain}:${cell.meanPartnership}`;
    const bands = bandsOf(scene, key);
    const labels = bandLabels(scene, key);
    NAMES_WITH_PREDATOR.forEach((name, i) => {
      const value = formatValue(cell.tailShares[name].mean, 3);
      const label = labels.find((t) => t.text === `${name} ${value}` || t.text === value);
      if (bands[i].h < 12) assert.equal(label, undefined, `${key} ${name}: a band ${bands[i].h.toFixed(1)} high is not named`);
      else {
        assert.ok(label, `${key} ${name} (${bands[i].h.toFixed(1)} high) has its label`);
        assert.equal(label.text, `${name} ${value}`, "a wide cell has the room for both");
        assert.ok(Math.abs(label.y - 4 - (bands[i].y + bands[i].h / 2)) < 0.6, "in the middle of its band");
        assert.equal(label.fill, textOn(bands[i].fill), "in the ink that reads on its colour");
      }
    });
  }

  // narrower cells have the room for a share but not for the longest name with it: every band of a cell then says only its share
  const narrow = makeSummary({ names: NAMES_WITH_PREDATOR, gains: [0, 0.2, 0.4, 0.6, 0.8, 1], lengths: [15, 240], seeds: 3, finished: 3, partial: 0 });
  const { scene: thin, cells } = heatmapScene({ summary: narrow, view: "shares" });
  const box = cells.find((c) => c.key === "0.4:240");
  assert.ok(textWidth("ALLC 0.000", 10.5, 600) + 12 <= box.w - 6, "the shortest name and a share would fit, which is the case that must not be mixed with the others");
  assert.ok(textWidth("PREDATOR 0.000", 10.5, 600) + 12 > box.w - 6, "the longest would not");
  const shown = bandLabels(thin, "0.4:240").map((t) => t.text);
  assert.ok(shown.length >= 3 && shown.every((t) => /^[01]\.\d{3}$/.test(t)), `only shares, for every band: ${shown}`);
  for (const key of cells.map((c) => c.key)) {
    const forms = new Set(bandLabels(thin, key).map((t) => WORDS.test(t.text)));
    assert.ok(forms.size <= 1, `${key}: one form in a cell, not ${[...bandLabels(thin, key).map((t) => t.text)]}`);
  }

  // a cell narrower than a share has none, and its bands are there all the same
  const uneven = makeSummary({ names: NAMES_WITH_PREDATOR, gains: [0, 0.05, 1], lengths: [15, 240], seeds: 3, finished: 3, partial: 0 });
  const { scene: pilot, cells: pilotCells } = heatmapScene({ summary: uneven, view: "shares" });
  const sliver = pilotCells.find((c) => c.key === "0:15");
  assert.ok(sliver.w - 6 < textWidth("0.000", 10.5, 600) + 12, `a cell ${sliver.w.toFixed(1)} px across has no room for a share`);
  assert.equal(bandLabels(pilot, "0:15").length, 0);
  assert.equal(bandsOf(pilot, "0:15").length, 5);
  assert.ok(bandLabels(pilot, "1:240").length >= 3, "and the wide cells say theirs");
  assert.ok(bandLabels(pilot, "1:240").every((t) => WORDS.test(t.text)));
});

test("a cell in the view of every strategy's share says all of the shares for anyone who cannot see them, and is as easy to open", () => {
  const { scene } = heatmapScene({ summary: five, view: "shares", opened: ["0.5:60"] });
  for (const cell of five.cells) {
    const g = groupFor(scene, `${cell.killerGain}:${cell.meanPartnership}`);
    const open = cell.killerGain === 0.5 && cell.meanPartnership === 60;
    assert.equal(g.hit.label, describeShares(five, cell) + (open ? " Open as A." : ""));
    assert.equal(g.title, g.hit.label);
  }
  const cell = five.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60);
  const expected = `Killer gain 0.5, partnerships last 60 s: share of the population, ${NAMES_WITH_PREDATOR.map((n) => `${n} ${cell.tailShares[n].mean.toFixed(3)}`).join(", ")}, from 3 seeds. w minus its threshold \u2212${(-cell.theory.margin.value).toFixed(3)}.`;
  assert.equal(describeShares(five, cell), expected);
  assert.match(expected, /ALLC 0\.\d{3}, ALLD 0\.\d{3}, TFT 0\.\d{3}, BETRAYER 0\.\d{3}, PREDATOR 0\.\d{3}, from 3 seeds/);
  assert.ok(groupFor(scene, "0.5:60").items.some((i) => i.t === "rect" && i.sw === 3), "an open cell has its heavy outline");
  assert.ok(groupFor(scene, "0.5:60").items.some((i) => i.t === "text" && i.text === "A"), "and its letter");
  assert.equal(describeShares(five, { ...cell, tailShares: {}, seedsDone: 0, seedsStarted: 0 }), "Killer gain 0.5, partnerships last 60 s: no seed has finished (not started).");
  const part = describeShares(summary, summary.cells[0]);
  assert.match(part, /, from 3 of 4 seeds, not complete\./);
  for (const c of five.cells) assert.ok(!CONCLUSION_WORDS.test(describeShares(five, c)));
});

test("the key of the view names each strategy in its colour, in the order of the bands, and says what the bands are and what equal ones would be", () => {
  for (const [s, baseline, names] of [[five, "0.20", NAMES_WITH_PREDATOR], [summary, "0.25", ["ALLC", "ALLD", "TFT", "BETRAYER"]]]) {
    const { scene } = heatmapScene({ summary: s, view: "shares" });
    const swatches = scene.items.filter((i) => i.t === "rect" && i.w === 16 && i.h === 16 && Object.values(STRATEGY_COLORS).includes(i.fill));
    assert.deepEqual(swatches.map((r) => r.fill), names.map((n) => STRATEGY_COLORS[n]));
    assert.ok(swatches.every((r, i) => i === 0 || r.y > swatches[i - 1].y), "one under another, in order");
    const written = scene.items.filter((i) => i.t === "text" && i.x > swatches[0].x + 20 && Math.abs(i.x - (swatches[0].x + 24)) < 1);
    assert.deepEqual(written.map((t) => t.text), names, "each named beside its swatch");
    const all = sceneTexts(scene).join(" ");
    assert.match(all, /Bands, from the top/);
    assert.ok(all.includes("Each band is as tall as that strategy's mean share of the population."));
    assert.ok(all.includes(`neutral baseline, ${baseline}, the bands would be equal`), `the baseline is one over the number of strategies: ${baseline}`);
    assert.ok(!scene.items.some((i) => i.t === "text" && i.text === "neutral baseline"), "the colour bar's mark of the baseline is not there");
    assert.equal(scene.items.filter((i) => i.t === "rect" && i.w === 16 && i.fill && !Object.values(STRATEGY_COLORS).includes(i.fill)).length, 0, "and no colour bar");
  }
});

test("the view of every strategy's share has its own heading and description, which draw no conclusion, and keeps the key's notes for what a cell can be", () => {
  const { scene } = heatmapScene({ summary: summary, view: "shares", showBoundary: true });
  assert.equal(scene.heading.title, "Strategy shares: mean share of each strategy over the last 2 of 8 generations");
  assert.equal(scene.heading.subtitle, "share of the population. Each cell is cut into a band for each strategy, as tall as its mean share over the seeds that have finished. The intervals over seeds are in the table.");
  assert.match(scene.desc, /Each cell is cut into a band for each of ALLC, ALLD, TFT, BETRAYER, as tall as that strategy's share of the population\./);
  for (const t of [...sceneTexts(scene), scene.heading.title, scene.heading.subtitle, scene.desc, scene.title]) assert.ok(!CONCLUSION_WORDS.test(t), `"${t}"`);
  const all = sentences(scene);
  assert.ok(all.includes("fewer seeds have finished than are planned"), "the cells that are not complete are marked as they are in the other view");
  assert.ok(all.includes("predicted boundary: w equals its threshold"));
  assert.ok(!all.includes("to scale") && !all.includes("log scale"), "an even grid has nothing to say about its spacing");
  const uneven = sentences(heatmapScene({ summary: makeSummary({ names: NAMES_WITH_PREDATOR, gains: [0, 0.05, 1], lengths: [15, 30, 240], seeds: 3, finished: 3, partial: 0 }), view: "shares" }).scene);
  assert.ok(uneven.includes("killerGain is to scale and lengths are on a log scale: a cell reaches halfway to its neighbours"), "an uneven one says so, as it does in the other view");
  const file = toSvgString(withHeading(scene));
  wellFormed(file);
  assert.ok(file.includes("<title>"));
  // a cell that is not complete is hatched over its bands, and has the dashed outline
  const under = underFor(scene, "0:15");
  assert.ok(under.items.some((i) => i.t === "rect" && i.fill === "url(#heat-hatch)"));
  assert.ok(under.items.some((i) => i.t === "rect" && i.dash));
  const complete5 = heatmapScene({ summary: five, view: "shares" }).scene;
  assert.ok(!underFor(complete5, "0:15").items.some((i) => i.fill === "url(#heat-hatch)"));
});

test("the predicted boundary is the same line over the view of every strategy's share as over the colours, since it is made from w and M", () => {
  const colours = heatmapScene({ summary, metric: "tftShare", showBoundary: true });
  const bands = heatmapScene({ summary, view: "shares", showBoundary: true });
  assert.deepEqual(bands.boundary, colours.boundary);
  assert.ok(bands.boundary.lines.length > 0);
  assert.deepEqual(heatmapScene({ summary, view: "shares" }).boundary.lines, [], "and it is drawn only when asked");
  // the text over the bands has the outline that keeps it readable over the line, as in the other view
  const withLine = heatmapScene({ summary: five, view: "shares", showBoundary: true }).scene;
  const labels = bandLabels(withLine, "0.5:60");
  assert.ok(labels.length > 0 && labels.every((t) => t.halo), "an outline round each");
  assert.ok(bandLabels(heatmapScene({ summary: five, view: "shares" }).scene, "0.5:60").every((t) => !t.halo));
});

test("a cell with no finished seed is the same grey, saying where it stands, in the view of every strategy's share", () => {
  const s = makeSummary({ names: NAMES_WITH_PREDATOR, gains: [0, 1], lengths: [15, 240], skip: (g, l) => g === 1 && l === 15 });
  const { scene } = heatmapScene({ summary: s, view: "shares" });
  assert.equal(bandsOf(scene, "1:15").length, 0);
  assert.equal(fillOf(scene, "1:15"), THEME.panel3);
  assert.ok(textsOf(groupFor(scene, "1:15")).includes("not started"));
  assert.match(groupFor(scene, "1:15").hit.label, /no seed has finished \(not started\)\.$/);
  assert.equal(bandsOf(scene, "0:15").length, 5);
});

test("a strategy with no share has no band, and the bands of the others still fill the cell", () => {
  const s = structuredClone(five);
  const cell = s.cells.find((c) => c.killerGain === 0.5 && c.meanPartnership === 60);
  const lost = cell.tailShares.ALLD.mean;
  cell.tailShares.ALLD = { ...cell.tailShares.ALLD, mean: 0, lo: 0, hi: 0 };
  cell.tailShares.TFT = { ...cell.tailShares.TFT, mean: cell.tailShares.TFT.mean + lost };
  const { scene } = heatmapScene({ summary: s, view: "shares" });
  const bands = bandsOf(scene, "0.5:60");
  assert.deepEqual(bands.map((b) => b.fill), ["ALLC", "TFT", "BETRAYER", "PREDATOR"].map((n) => STRATEGY_COLORS[n]));
  const box = underFor(scene, "0.5:60").items[0];
  assert.ok(Math.abs(bands.reduce((sum, b) => sum + b.h, 0) - (box.h - 2 * FRAME)) < 1e-6);
});

test("the view of every strategy's share works for a sweep of any number of strategies, and for strategies it has no colour for", () => {
  const three = makeSummary({ names: ["ALLD", "TFT", "PREDATOR"], seeds: 3, finished: 3, partial: 0 });
  const { scene } = heatmapScene({ summary: three, view: "shares" });
  assert.equal(bandsOf(scene, "0:15").length, 3);
  assert.ok(sentences(scene).includes("neutral baseline, 0.33, the bands would be equal"));
  const odd = structuredClone(five);
  odd.sweep.strategies = [...odd.sweep.strategies.slice(0, 4), "WHATEVER"];
  for (const c of odd.cells) {
    c.tailShares.WHATEVER = c.tailShares.PREDATOR;
    delete c.tailShares.PREDATOR;
  }
  const fallback = heatmapScene({ summary: odd, view: "shares" }).scene;
  const colours = underFor(fallback, "0:15").items.filter((i) => i.t === "rect").slice(1, 6).map((i) => i.fill);
  assert.equal(colours.length, 5);
  assert.equal(new Set(colours).size, 5, "a strategy that has no colour of its own gets one that the others do not have");
});
