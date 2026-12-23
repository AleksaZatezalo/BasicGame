import test from "node:test";
import assert from "node:assert/strict";
import { attrsOf, circle, escapeXml, group, hatch, line, path, polyline, rect, sceneTexts, text, toSvgString, withHeading } from "../src/lab/svg.js";
import { textWidth } from "../src/lab/scale.js";
import { THEME } from "../src/lab/palette.js";
import { wellFormed } from "./xml.js";

test("text is escaped for XML", () => {
  assert.equal(escapeXml(`a < b && "c" > 'd'`), "a &lt; b &amp;&amp; &quot;c&quot; &gt; &apos;d&apos;");
});

test("a line of points has a gap wherever a value is missing", () => {
  assert.equal(polyline([[0, 1], [1, 2], [2, 3]]), "M0 1L1 2L2 3");
  assert.equal(polyline([[0, 1], [1, null], [2, 3], [3, 4]]), "M0 1M2 3L3 4");
  assert.equal(polyline([[0, null], [1, 2]]), "M1 2");
  assert.equal(polyline([[0, NaN]]), "");
  assert.equal(polyline([[0.123456, 1.987654]]), "M0.12 1.99", "and coordinates are rounded to a hundredth");
});

test("an item's attributes use React's names and leave out what it does not set", () => {
  assert.deepEqual(attrsOf(rect(1, 2, 3, 4, { fill: "#fff", sw: 2, dash: "4 2" })), { x: 1, y: 2, width: 3, height: 4, fill: "#fff", strokeWidth: 2, strokeDasharray: "4 2" });
  assert.deepEqual(attrsOf(rect(0, 0, 1, 1)), { x: 0, y: 0, width: 1, height: 1, fill: "none" });
  assert.deepEqual(attrsOf(line(0, 0, 5, 5, { stroke: "#000" })), { x1: 0, y1: 0, x2: 5, y2: 5, stroke: "#000", strokeWidth: 1 });
  assert.deepEqual(attrsOf(circle(5, 6, 3, { fill: "#f00" })), { cx: 5, cy: 6, r: 3, fill: "#f00" });
  assert.deepEqual(attrsOf(path("M0 0", { stroke: "#0f0", join: "round" })), { d: "M0 0", fill: "none", stroke: "#0f0", strokeLinejoin: "round" });
  const t = attrsOf(text(10, 20, "hi", { anchor: "middle", rotate: -90, italic: true, weight: 600 }));
  assert.equal(t.textAnchor, "middle");
  assert.equal(t.transform, "rotate(-90 10 20)");
  assert.equal(t.fontStyle, "italic");
  assert.equal(t.fontSize, 11);
  assert.equal(t.fill, THEME.text);
});

test("a scene becomes a self-contained SVG file with a title, a description and an opaque background", () => {
  const scene = {
    width: 200,
    height: 100,
    title: "Shares <by> generation",
    desc: "Four lines & a band",
    defs: [hatch("h1", { color: "#fff" })],
    items: [
      rect(10, 10, 50, 20, { fill: "#440154", title: "a cell" }),
      group([text(20, 30, "0.12 & more", { size: 14, anchor: "middle", fill: "#fff" }), line(0, 0, 10, 10, { stroke: "#fff", sw: 2, dash: "3 2" })], { hit: { id: "x", label: "cell x" }, title: "group tip" }),
      path("M0 0L10 10", { stroke: "#abc", sw: 1.5 }),
      circle(5, 5, 2, { fill: "#fff" }),
      rect(0, 0, 5, 5, { fill: "url(#h1)" }),
    ],
  };
  const svg = toSvgString(scene);
  wellFormed(svg);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="200" height="100" viewBox="0 0 200 100"/);
  assert.match(svg, /<title>Shares &lt;by&gt; generation<\/title><desc>Four lines &amp; a band<\/desc>/);
  assert.ok(svg.includes('<defs><pattern id="h1" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="#fff" stroke-width="1.6" opacity="0.5"/></pattern></defs>'), "a pattern's attributes keep the names SVG gives them: in a file patternUnits is not pattern-units");
  assert.match(svg, /<rect width="200" height="100" fill="#151b27"\/>/);
  assert.match(svg, /stroke-width="2" stroke-dasharray="3 2"/, "other attributes are kebab-case");
  assert.match(svg, /text-anchor="middle"/);
  assert.match(svg, /<rect x="10" y="10" width="50" height="20" fill="#440154"><title>a cell<\/title><\/rect>/);
  assert.match(svg, />0\.12 &amp; more</);
  assert.ok(!/class=|var\(--/.test(svg), "nothing relies on the page's CSS");
  assert.equal(toSvgString(scene, { background: "#ffffff" }).includes('fill="#ffffff"/>'), true);
  assert.equal(toSvgString({ width: 1, height: 1, items: [] }).includes("<defs>"), false);
});

test("an item of an unknown kind is an error, not a silent gap", () => {
  assert.throws(() => toSvgString({ width: 1, height: 1, items: [{ t: "blob" }] }), /unknown scene item blob/);
});

test("all the text of a scene can be read, in order", () => {
  const scene = { width: 1, height: 1, title: "T", desc: "D", items: [text(0, 0, "a"), group([text(0, 0, "b", { title: "tip b" })], { hit: { id: "g", label: "label g" }, title: "tip g" }), rect(0, 0, 1, 1, { title: "tip r" })] };
  assert.deepEqual(sceneTexts(scene), ["T", "D", "a", "label g", "tip g", "b", "tip b", "tip r"]);
});

test("text can have an outline in another colour, drawn under the letters", () => {
  const plain = attrsOf(text(0, 0, "a", { fill: "#fff" }));
  assert.equal(plain.stroke, undefined);
  assert.equal(plain.paintOrder, undefined);
  const outlined = attrsOf(text(0, 0, "a", { fill: "#fff", halo: "#000" }));
  assert.equal(outlined.stroke, "#000");
  assert.equal(outlined.strokeWidth, 3);
  assert.equal(outlined.strokeLinejoin, "round");
  assert.equal(outlined.paintOrder, "stroke", "so that the outline does not eat into the letters");
  const file = toSvgString({ width: 10, height: 10, items: [text(1, 1, "a", { fill: "#fff", halo: "#000" })] });
  assert.match(file, /<text [^>]*paint-order="stroke"/, "and in a file it is the hyphenated name");
  assert.doesNotMatch(file, /paintOrder/);
});

test("a group's tooltip is in the file, as the group's first child", () => {
  const file = toSvgString({ width: 10, height: 10, items: [group([rect(0, 0, 5, 5, { fill: "#fff" })], { title: "the tip & more" })] });
  assert.match(file, /<g><title>the tip &amp; more<\/title><rect /);
  wellFormed(file);
});

test("a heading above a chart goes on to more lines where the chart is too narrow for it, and no line of it is wider than the chart", () => {
  const title = "Strategy shares: mean share of each strategy over the last 250 of 1000 generations";
  const subtitle = "share of the population. Each cell is cut into a band for each strategy, as tall as its mean share over the seeds that have finished. The intervals over seeds are in the table.";
  for (const width of [654, 500, 320]) {
    const scene = { width, height: 100, heading: { title, subtitle }, items: [] };
    const titled = withHeading(scene);
    const lines = titled.items.filter((i) => i.t === "text");
    const titleLines = lines.filter((l) => l.size === 15);
    const subLines = lines.filter((l) => l.size === 11.5);
    assert.equal(titleLines.map((l) => l.text).join(" "), title);
    assert.equal(subLines.map((l) => l.text).join(" "), subtitle);
    for (const l of titleLines) assert.ok(l.x + textWidth(l.text, 15, 700) <= width - 16 + 1e-9, `${width} px: "${l.text}" runs past the right margin`);
    for (const l of subLines) assert.ok(l.x + textWidth(l.text, 11.5, 400) <= width - 16 + 1e-9, `${width} px: "${l.text}" runs past the right margin`);
    // textWidth is an estimate: a bold title measured up to 7% wider in a browser (the page's font) than it says, so a line is kept short of the margin by that much
    for (const l of titleLines) assert.ok(l.x + textWidth(l.text, 15, 700) * 1.07 <= width - 16 + 1e-9, `${width} px: "${l.text}" would run past the right margin if it were 7% wider than estimated`);
    assert.ok(titled.height > scene.height, "and the chart is moved down by as much as the heading takes");
    assert.equal(titled.height - scene.height, titled.items.at(-1).dy);
  }
  assert.equal(withHeading({ width: 654, height: 1, heading: { title, subtitle }, items: [] }).items.filter((i) => i.t === "text" && i.size === 15).length, 2, "a title of 82 characters takes two lines on a scene of 654 px");
  assert.equal(withHeading({ width: 1400, height: 1, heading: { title, subtitle }, items: [] }).items.filter((i) => i.t === "text" && i.size === 15).length, 1, "and one on a wide one");
});

test("at every width of chart, a heading keeps both its margins and the estimate's error from the edge, and starts at the left margin", () => {
  const title = "Strategy shares: mean share of each strategy over the last 250 of 1000 generations";
  const subtitle = "share of the population. Each cell is cut into a band for each strategy, as tall as its mean share over the seeds that have finished. The intervals over seeds are in the table.";
  for (let width = 200; width <= 1100; width++) {
    const lines = withHeading({ width, height: 1, heading: { title, subtitle }, items: [] }).items.filter((i) => i.t === "text");
    assert.ok(lines.length >= 2, `${width} px: the title and the subtitle are both there`);
    if (textWidth(title, 15, 700) * 1.12 <= width - 32) assert.equal(lines.filter((l) => l.size === 15).length, 1, `${width} px: a title with 12% to spare between the margins is not put on two lines`);
    for (const l of lines) {
      const bold = l.size === 15;
      assert.equal(l.x, 16, `${width} px: "${l.text}" starts at the left margin`);
      const reach = l.x + textWidth(l.text, l.size, bold ? 700 : 400) * (bold ? 1.07 : 1);
      assert.ok(reach <= width - 16 + 1e-9, `${width} px: "${l.text}" reaches ${reach.toFixed(1)}, past the right margin at ${width - 16}`);
    }
  }
});
