// The heatmap's axes are drawn to scale: where the values of a control are evenly spaced the cells are of one size, as they always
// were, and where they are not, a cell is as wide as the stretch of the axis nearest to its value.
import test from "node:test";
import assert from "node:assert/strict";
import { cellText, gridLayout, heatmapScene } from "../src/lab/heatmap.js";
import { sceneTexts, toSvgString } from "../src/lab/svg.js";
import { makeSummary } from "./fixture.js";
import { CONCLUSION_WORDS, wellFormed } from "./xml.js";

const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-9, `${message ?? ""} ${a} against ${b}`);
const walk = (items) => items.flatMap((i) => (i.t === "g" ? walk(i.items) : [i]));
const textItems = (scene) => walk(scene.items).filter((i) => i.t === "text");
const cellOf = (r, key) => r.cells.find((c) => c.key === key);
const groupFor = (scene, key) => scene.items.find((i) => i.t === "g" && i.hit && i.hit.id === key);
const sentences = (scene) => sceneTexts(scene).join(" ");

const PILOT = { gains: [0, 0.05, 1], lengths: [15, 240] };

test("evenly spaced values give cells of one size, laid out exactly as they were before the axes were to scale", () => {
  for (const [gains, lengths, cellW, cellH] of [
    [[0, 0.5, 1], [15, 60, 240], 168, 112],
    [[0, 0.25, 0.5, 0.75, 1], [15, 30, 60, 120, 240], 124, 84],
    [[0, 1], [15, 240], 168, 112],
  ]) {
    const r = heatmapScene({ summary: makeSummary({ gains, lengths }), metric: "tftShare" });
    gains.forEach((g, c) => lengths.forEach((l, i) => {
      const cell = cellOf(r, `${g}:${l}`);
      assert.deepEqual([cell.x, cell.y, cell.w, cell.h], [104 + c * cellW, 16 + (lengths.length - 1 - i) * cellH, cellW, cellH], `${g}:${l}`);
    }));
    assert.deepEqual(r.ticks.x.map((t) => t.at), gains.map((_, c) => 104 + c * cellW + cellW / 2), "and the labels are at their centres");
    const { across, up } = gridLayout(makeSummary({ gains, lengths }));
    assert.equal(across.toScale || up.toScale, false);
  }
  const even = sentences(heatmapScene({ summary: makeSummary({ gains: [0, 0.5, 1], lengths: [15, 60, 240] }), metric: "tftShare", showBoundary: true }).scene);
  assert.doesNotMatch(even, /to scale|log scale|halfway to its neighbours/, "and there is nothing to say about the axes");
});

test("killerGain is laid out as it is: a cell is as wide as the stretch of the axis nearest its value", () => {
  const s = makeSummary(PILOT);
  const r = heatmapScene({ summary: s, metric: "tftShare" });
  const layout = gridLayout(s);
  const [a, b, c] = ["0", "0.05", "1"].map((g) => cellOf(r, `${g}:240`));
  const unit = layout.gridW / 1.5; // from 0.025 before the first value to 0.475 beyond the last
  close(a.w, 0.05 * unit, "the first reaches as far beyond 0 as 0.05 is from it");
  close(b.w, 0.5 * unit, "the middle one is halfway to each neighbour");
  close(c.w, 0.95 * unit, "the last reaches as far beyond 1 as 0.05 is from 1");
  close(a.x, 104);
  close(a.x + a.w, b.x, "no gap");
  close(b.x + b.w, c.x);
  close(c.x + c.w, 104 + layout.gridW, "and they fill the grid");
  const [x0, x1, x2] = r.ticks.x.map((t) => t.at);
  close(x1 - x0, 0.05 * unit, "0.05 is a twentieth of the way from 0 to 1");
  close(x2 - x1, 0.95 * unit);
  r.ticks.x.forEach((t, i) => assert.ok(t.at > [a, b, c][i].x && t.at < [a, b, c][i].x + [a, b, c][i].w, "each value is inside its cell"));
  assert.equal(new Set(["0:15", "0.05:15", "1:15"].map((k) => cellOf(r, k).y)).size, 1, "the rows are of the same height, as the lengths are evenly spaced in logarithm");
});

test("a length is laid out by its logarithm, so ratios are what is spaced, with the longest at the top", () => {
  const s = makeSummary({ gains: [0, 1], lengths: [15, 60, 480] });
  const r = heatmapScene({ summary: s, metric: "tftShare" });
  const [y15, y60, y480] = [15, 60, 480].map((l) => r.ticks.y.find((t) => t.value === l).at);
  assert.ok(y15 > y60 && y60 > y480, "up is longer");
  close((y15 - y60) / (y60 - y480), Math.log(4) / Math.log(8), "a factor of four, then a factor of eight");
  const cells = [15, 60, 480].map((l) => cellOf(r, `0:${l}`));
  close(cells[0].y, cells[1].y + cells[1].h, "no gap between rows");
  close(cells[1].y, cells[2].y + cells[2].h);
  assert.ok(cells[2].h > cells[1].h && cells[1].h > cells[0].h, "the stretch nearest a longer length is the longer one here");
  assert.match(sentences(r.scene), /lengths are on a log scale/);
  assert.doesNotMatch(sentences(r.scene), /killerGain is to scale/);
});

test("a length that never ends is a place after the last, as far on as the last two are apart", () => {
  const r = heatmapScene({ summary: makeSummary({ gains: [0, 1], lengths: [15, 60, 480, Infinity] }), metric: "tftShare" });
  const y = (l) => r.ticks.y.find((t) => t.value === l).at;
  close(y(480) - y("never"), y(60) - y(480), "(as 480 is from 60)");
  assert.ok(y("never") < y(480), "at the top");
  assert.ok(textItems(r.scene).some((t) => t.text === "never" && t.anchor === "end"));
});

test("a boundary and the cells that surround it share one scale: the tiling has no gaps and no overlaps", () => {
  for (const s of [makeSummary(PILOT), makeSummary({ gains: [0, 0.05, 0.1, 1], lengths: [15, 30, 480] }), makeSummary({ gains: [0, 0.5, 1], lengths: [15, 60, 240] })]) {
    const r = heatmapScene({ summary: s, metric: "tftShare", showBoundary: true });
    const { gridW, gridH, left, top } = gridLayout(s);
    const area = r.cells.reduce((sum, c) => sum + c.w * c.h, 0);
    close(area, gridW * gridH, "the cells cover the grid exactly");
    for (const c of r.cells) assert.ok(c.x >= left - 1e-9 && c.y >= top - 1e-9 && c.x + c.w <= left + gridW + 1e-9 && c.y + c.h <= top + gridH + 1e-9, c.key);
    for (const [i, p] of r.cells.entries()) for (const q of r.cells.slice(i + 1)) {
      const overlapX = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
      const overlapY = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
      assert.ok(overlapX < 1e-9 || overlapY < 1e-9, `${p.key} and ${q.key} overlap`);
    }
  }
});

test("a position among the values goes between their places in proportion", () => {
  const { point, across, up, left, top, gridH } = gridLayout(makeSummary(PILOT));
  const [x, y] = point([0, 0]);
  close(x, left + across.centres[0]);
  close(y, top + gridH - up.centres[0], "the shortest length is at the bottom");
  const [x2, y2] = point([2, 1]);
  close(x2, left + across.centres[2]);
  close(y2, top + gridH - up.centres[1]);
  const [xm] = point([0.5, 0]);
  close(xm, left + (across.centres[0] + across.centres[1]) / 2, "halfway between two values is halfway between their places");
  const [xq] = point([1.25, 0]);
  close(xq, left + across.centres[1] + 0.25 * (across.centres[2] - across.centres[1]));
});

test("labels are at their values' places, and where two would touch the second goes a lane lower, with a line to it", () => {
  const r = heatmapScene({ summary: makeSummary(PILOT), metric: "tftShare" });
  const labels = (scene) => textItems(scene).filter((t) => ["0", "0.05", "1"].includes(t.text) && t.anchor === "middle");
  const [zero, five, one] = ["0", "0.05", "1"].map((t) => labels(r.scene).find((l) => l.text === t));
  r.ticks.x.forEach((t, i) => close([zero, five, one][i].x, t.at, `label ${t.value}`));
  assert.equal(zero.y, one.y, "0 and 1 are in the first lane");
  assert.ok(five.y > zero.y + 10, "0.05 is in the second, being 17 px from 0");
  const lead = walk(r.scene.items).find((i) => i.t === "line" && Math.abs(i.x1 - five.x) < 1e-9 && i.x2 === i.x1 && i.y2 > i.y1 + 10);
  assert.ok(lead, "a line leads from the grid down to it");
  assert.ok(lead.y2 < five.y && lead.y2 > zero.y, "and stops short of the label");
  const title = textItems(r.scene).find((t) => t.text === "How much a killer gains");
  assert.ok(title.y > five.y + 10, "the title is below both lanes");
  for (const t of textItems(r.scene)) assert.ok(t.y <= r.scene.height, `"${t.text}" is inside the scene`);
  const ticks = walk(r.scene.items).filter((i) => i.t === "line" && i.stroke === "#7d889d");
  assert.ok(ticks.length >= 3, "the values are marked on the axis, as it is to scale");
});

test("with every label in one lane the title is where it was", () => {
  const even = textItems(heatmapScene({ summary: makeSummary({ gains: [0, 0.5, 1], lengths: [15, 60, 240] }), metric: "tftShare" }).scene);
  const s = gridLayout(makeSummary({ gains: [0, 0.5, 1], lengths: [15, 60, 240] }));
  close(even.find((t) => t.text === "How much a killer gains").y, s.top + s.gridH + 44);
  close(even.find((t) => t.text === "0.5").y, s.top + s.gridH + 18);
});

test("labels on the length axis that would touch are left out, and the cells' own labels still name them", () => {
  const s = makeSummary({ gains: [0, 1], lengths: [15, 16, 240] });
  const r = heatmapScene({ summary: s, metric: "tftShare" });
  const shown = textItems(r.scene).filter((t) => t.anchor === "end" && ["15", "16", "240"].includes(t.text)).map((t) => t.text);
  assert.ok(shown.includes("240") && shown.length < 3, `${shown}`);
  assert.match(groupFor(r.scene, "0:16").hit.label, /partnerships last 16 s/);
});

test("a cell says as much as it has room for: its lines, its value, its value on its side, or nothing", () => {
  const lines = [
    { text: "0.512", size: 17, weight: 700, dy: 26 },
    { text: "[0.401, 0.623]", size: 10.5, dy: 43 },
    { text: "3 of 4 seeds", size: 10.5, dy: 58, italic: true },
    { text: "margin \u22120.12", size: 10, dy: 73 },
  ];
  const at = (w, h) => cellText(lines, { x: 100, y: 50, w, h }, { fill: "#fff" });
  const said = (items) => items.map((t) => t.text);
  assert.deepEqual(said(at(168, 112)), ["0.512", "[0.401, 0.623]", "3 of 4 seeds", "margin \u22120.12"]);
  assert.deepEqual(said(at(98, 78)), ["0.512", "[0.401, 0.623]", "3 of 4 seeds", "margin \u22120.12"], "the narrowest a grid has always made one");
  assert.deepEqual(said(at(168, 62)), ["0.512", "[0.401, 0.623]", "3 of 4 seeds"], "a short cell has fewer lines, the most important first");
  assert.deepEqual(said(at(168, 47)), ["0.512", "[0.401, 0.623]"]);
  assert.deepEqual(said(at(168, 46)), ["0.512"], "a line is shown only if its baseline and its descenders are inside");
  assert.deepEqual(said(at(168, 34)), ["0.512"], "only the value");
  const narrow = at(66, 112);
  assert.deepEqual(said(narrow), ["0.512"], "a cell too narrow for its lines has its value");
  assert.equal(narrow[0].y, 50 + 112 / 2 + 17 * 0.35, "in the middle of the cell");
  assert.equal(narrow[0].x, 100 + 33);
  assert.equal(narrow[0].rotate, undefined);
  const sliver = at(17, 112);
  assert.deepEqual(said(sliver), ["0.512"], "and in a sliver the value turns on its side");
  assert.equal(sliver[0].rotate, -90);
  assert.ok(sliver[0].size <= 17 - 5 && sliver[0].size >= 8, `${sliver[0].size}`);
  assert.ok(sliver[0].x > 100 && sliver[0].x < 117 + sliver[0].size, "inside the cell across");
  assert.deepEqual(at(10, 112), [], "narrower than that, nothing: the tooltip and the label say it all");
  assert.deepEqual(at(17, 30), [], "and a sliver too short for a turned value has none");
  assert.deepEqual(said(cellText(lines, { x: 0, y: 0, w: 17, h: 112 }, {}, { turnable: false })), [], "a dash is not turned: it would read as a bar");
});

test("on the pilot's grid the narrow first column has its value on its side and every cell's text is inside the cell", () => {
  const s = makeSummary(PILOT);
  const r = heatmapScene({ summary: s, metric: "tftShare", showBoundary: true, opened: ["0:240", "0.05:15"] });
  for (const l of [15, 240]) {
    const cell = cellOf(r, `0:${l}`);
    assert.ok(cell.w < 20, `${cell.w} wide`);
    const texts = groupFor(r.scene, `0:${l}`).items.filter((i) => i.t === "text" && !/^[AB]$/.test(i.text));
    assert.equal(texts.length, 1);
    assert.equal(texts[0].rotate, -90);
    assert.match(texts[0].text, /^0\.\d{3}$/);
  }
  const wide = groupFor(r.scene, "1:240").items.filter((i) => i.t === "text").map((t) => t.text);
  assert.equal(wide.length, 4, "the wide cells have all four lines, margin included");
  for (const c of r.cells) {
    const g = groupFor(r.scene, c.key);
    for (const t of g.items.filter((i) => i.t === "text")) {
      const size = t.size ?? 11;
      const w = t.text.length * size * 0.5;
      // turned, a digit stands from the baseline to the left of it, and nothing of it is to the right
      if (t.rotate) assert.ok(t.x - 0.75 * size >= c.x - 0.5 && t.x + 0.05 * size <= c.x + c.w + 0.5, `"${t.text}" turned, in ${c.key} (${c.w} wide)`);
      else assert.ok(t.x - w / 2 >= c.x - 1 && t.x + w / 2 <= c.x + c.w + 1, `"${t.text}" in ${c.key} (${c.w} wide)`);
    }
  }
  for (const t of textItems(r.scene)) assert.ok(!CONCLUSION_WORDS.test(t.text), t.text);
  wellFormed(toSvgString(r.scene));
});

test("an open cell too narrow for the letter's circle is marked by its outline and the letter alone", () => {
  const r = heatmapScene({ summary: makeSummary(PILOT), metric: "tftShare", opened: ["0:240", "1:240"] });
  const sliver = groupFor(r.scene, "0:240");
  assert.ok(sliver.items.some((i) => i.t === "rect" && i.sw === 3), "the heavy outline");
  assert.ok(!sliver.items.some((i) => i.t === "circle"), "no circle, which would not fit");
  const letter = sliver.items.find((i) => i.t === "text" && i.text === "A");
  assert.ok(letter && letter.size >= 8 && letter.halo, "the letter, with an outline of its own to read on any colour");
  const cell = cellOf(r, "0:240");
  assert.ok(letter.x - letter.size / 2 >= cell.x - 1e-9 && letter.x + letter.size / 2 <= cell.x + cell.w + 1e-9, "inside the cell");
  const wide = groupFor(r.scene, "1:240");
  assert.ok(wide.items.some((i) => i.t === "circle"), "a cell with room has the circle");
  assert.match(sliver.hit.label, / Open as A\.$/, "and the label says so in words");
});

test("the key says that the axes are to scale where they are, and what a cell stands for", () => {
  const on = sentences(heatmapScene({ summary: makeSummary(PILOT), metric: "tftShare" }).scene);
  assert.match(on, /killerGain is to scale: a cell reaches halfway to its neighbours/);
  const both = sentences(heatmapScene({ summary: makeSummary({ gains: [0, 0.05, 1], lengths: [15, 60, 480] }), metric: "tftShare" }).scene);
  assert.match(both, /killerGain is to scale and lengths are on a log scale: a cell reaches halfway to its neighbours/);
});

test("nothing is drawn outside the scene on grids that are not evenly spaced, whatever is on show", () => {
  const reach = (t) => {
    const w = t.text.length * (t.size ?? 11) * 0.6 * (t.weight >= 600 ? 1.1 : 1);
    if (t.rotate) return { x0: t.x - (t.size ?? 11), x1: t.x + (t.size ?? 11), y0: t.y - w / 2, y1: t.y + w / 2 };
    const x0 = t.anchor === "middle" ? t.x - w / 2 : t.anchor === "end" ? t.x - w : t.x;
    return { x0, x1: x0 + w, y0: t.y - (t.size ?? 11), y1: t.y + 3 };
  };
  for (const spec of [PILOT, { gains: [0, 0.05, 1], lengths: [15, 240, Infinity] }, { gains: [0, 0.01, 0.02, 1], lengths: [15, 60, 480] }, { gains: [0, 0.05, 1], lengths: [15, 16, 240] }]) {
    const s = makeSummary(spec);
    for (const metric of Object.keys(s.metrics)) {
      for (const showBoundary of [false, true]) {
        const { scene } = heatmapScene({ summary: s, metric, showBoundary, opened: ["0:15"] });
        for (const t of textItems(scene)) {
          const r = reach(t);
          const where = `${JSON.stringify(spec.gains)} ${metric} boundary=${showBoundary}: "${t.text}" at x ${r.x0.toFixed(0)}..${r.x1.toFixed(0)}, y ${r.y0.toFixed(0)}..${r.y1.toFixed(0)} in ${scene.width} x ${scene.height}`;
          assert.ok(r.x0 >= -1 && r.x1 <= scene.width + 1 && r.y0 >= -1 && r.y1 <= scene.height + 1, where);
        }
        wellFormed(toSvgString(scene));
      }
    }
  }
});
