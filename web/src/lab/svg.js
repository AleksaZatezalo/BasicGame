// Charts are built as scenes: a width, a height and a list of drawing items. The page draws a scene with React
// (components/lab/SceneSvg.jsx) and the export turns the same scene into the text of an SVG file, and from that a PNG,
// so what is downloaded is what was on the screen. Every colour and size is explicit in the items, nothing relies on CSS.
//
// Items:  rect { x, y, w, h, fill, stroke, sw, rx, dash, opacity }   line { x1, y1, x2, y2, stroke, sw, dash, opacity }
//         path { d, fill, stroke, sw, dash, join, opacity }          circle { cx, cy, r, fill, stroke, sw, opacity }
//         text { x, y, text, size, fill, anchor, weight, italic, baseline, rotate, opacity, halo }
//         g { items, hit, dx, dy }   a group, moved by (dx, dy); `hit` ({ id, label }) makes it something the page can click and focus
// Any item can have a `title`, which is its tooltip. A scene's `defs` are hatch patterns: { id, color, gap, width, opacity }.

import { THEME } from "./palette.js";
import { wrapToWidth } from "./scale.js";

export const rect = (x, y, w, h, o = {}) => ({ t: "rect", x, y, w, h, ...o });
export const line = (x1, y1, x2, y2, o = {}) => ({ t: "line", x1, y1, x2, y2, ...o });
export const path = (d, o = {}) => ({ t: "path", d, ...o });
export const circle = (cx, cy, r, o = {}) => ({ t: "circle", cx, cy, r, ...o });
export const text = (x, y, content, o = {}) => ({ t: "text", x, y, text: content, ...o });
export const group = (items, o = {}) => ({ t: "g", items, ...o });

/** A path through points, in the order given, with a gap wherever a point has no value (null for y). */
export function polyline(points) {
  let d = "";
  let pen = false;
  for (const [x, y] of points) {
    if (y === null || y === undefined || !Number.isFinite(y)) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${r2(x)} ${r2(y)}`;
    pen = true;
  }
  return d;
}

const r2 = (v) => Math.round(v * 100) / 100;
const HALO_WIDTH = 3;

export function hatch(id, { color = "#ffffff", gap = 7, width = 1.6, opacity = 0.5 } = {}) {
  return { id, color, gap, width, opacity };
}

/** The attributes of a hatch pattern and of the line it repeats. */
export const patternAttrs = (d) => ({ id: d.id, width: d.gap, height: d.gap, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
export const patternLine = (d) => ({ x1: 0, y1: 0, x2: 0, y2: d.gap, stroke: d.color, strokeWidth: d.width, opacity: d.opacity });

const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/** The SVG attributes of an item, with React's names (strokeWidth); the serializer turns them into the file's (stroke-width). */
export function attrsOf(item) {
  switch (item.t) {
    case "rect":
      return defined({ x: item.x, y: item.y, width: item.w, height: item.h, rx: item.rx, fill: item.fill ?? "none", stroke: item.stroke, strokeWidth: item.sw, strokeDasharray: item.dash, opacity: item.opacity });
    case "line":
      return defined({ x1: item.x1, y1: item.y1, x2: item.x2, y2: item.y2, stroke: item.stroke, strokeWidth: item.sw ?? 1, strokeDasharray: item.dash, opacity: item.opacity });
    case "path":
      return defined({ d: item.d, fill: item.fill ?? "none", stroke: item.stroke, strokeWidth: item.sw, strokeDasharray: item.dash, strokeLinejoin: item.join, opacity: item.opacity });
    case "circle":
      return defined({ cx: item.cx, cy: item.cy, r: item.r, fill: item.fill ?? "none", stroke: item.stroke, strokeWidth: item.sw, opacity: item.opacity });
    case "g":
      return item.dx || item.dy ? { transform: `translate(${r2(item.dx ?? 0)} ${r2(item.dy ?? 0)})` } : {};
    case "text":
      return defined({
        x: item.x,
        y: item.y,
        fontSize: item.size ?? 11,
        fill: item.fill ?? THEME.text,
        textAnchor: item.anchor,
        fontWeight: item.weight,
        fontStyle: item.italic ? "italic" : undefined,
        dominantBaseline: item.baseline,
        opacity: item.opacity,
        transform: item.rotate ? `rotate(${item.rotate} ${r2(item.x)} ${r2(item.y)})` : undefined,
        // `halo` is the colour of an outline round the letters, drawn under them
        stroke: item.halo,
        strokeWidth: item.halo ? HALO_WIDTH : undefined,
        strokeLinejoin: item.halo ? "round" : undefined,
        paintOrder: item.halo ? "stroke" : undefined,
      });
    default:
      return {};
  }
}

export const escapeXml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

// SVG's presentation attributes are hyphenated in a file (stroke-width) and camelCase in React (strokeWidth); the rest
// (viewBox, patternUnits, ...) are camelCase in both, and a file that hyphenated them would not work.
const HYPHENATED = new Set(["strokeWidth", "strokeDasharray", "strokeLinejoin", "fontSize", "fontWeight", "fontStyle", "textAnchor", "dominantBaseline", "paintOrder"]);
const kebab = (name) => (HYPHENATED.has(name) ? name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`) : name);
const attributes = (attrs) =>
  Object.entries(attrs)
    .map(([k, v]) => ` ${kebab(k)}="${escapeXml(typeof v === "number" ? r2(v) : v)}"`)
    .join("");

function itemXml(item) {
  const title = item.title ? `<title>${escapeXml(item.title)}</title>` : "";
  switch (item.t) {
    case "g":
      return `<g${attributes(attrsOf(item))}>${title}${item.items.map(itemXml).join("")}</g>`;
    case "text":
      return `<text${attributes(attrsOf(item))}>${title}${escapeXml(item.text)}</text>`;
    case "rect":
    case "line":
    case "path":
    case "circle":
      return title ? `<${tag(item)}${attributes(attrsOf(item))}>${title}</${tag(item)}>` : `<${tag(item)}${attributes(attrsOf(item))}/>`;
    default:
      throw new Error(`unknown scene item ${item.t}`);
  }
}
const tag = (item) => ({ rect: "rect", line: "line", path: "path", circle: "circle" })[item.t];

/**
 * The text of an SVG file for a scene: self-contained, with a title and description for anyone who cannot see it, and an
 * opaque background (a PNG made from it is not see-through, which would leave dark text on whatever it was pasted onto).
 */
export function toSvgString(scene, { background = THEME.panel } = {}) {
  const defs = (scene.defs ?? [])
    .map((d) => `<pattern${attributes(patternAttrs(d))}><line${attributes(patternLine(d))}/></pattern>`)
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${r2(scene.width)}" height="${r2(scene.height)}" viewBox="0 0 ${r2(scene.width)} ${r2(scene.height)}" ` +
    `font-family="system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif" role="img">` +
    `<title>${escapeXml(scene.title ?? "")}</title><desc>${escapeXml(scene.desc ?? "")}</desc>` +
    (defs ? `<defs>${defs}</defs>` : "") +
    `<rect width="${r2(scene.width)}" height="${r2(scene.height)}" fill="${escapeXml(background)}"/>` +
    scene.items.map(itemXml).join("") +
    `</svg>`
  );
}

/** Every piece of text in a scene, in drawing order, an item's own text before its tooltip: what a screen reader and a test can read. */
export function sceneTexts(scene) {
  const out = [];
  const walk = (items) => {
    for (const item of items) {
      if (item.t === "text") out.push(item.text);
      if (item.t === "g" && item.hit?.label) out.push(item.hit.label);
      if (item.title) out.push(item.title);
      if (item.t === "g") walk(item.items);
    }
  };
  walk(scene.items);
  if (scene.title) out.unshift(scene.title);
  if (scene.desc) out.splice(1, 0, scene.desc);
  return out;
}

const HEADING_SIDE = 16; // the heading keeps this far from the left and right edges
const HEADING_FILL = 0.9; // and a line is wrapped to this share of the room between them: `textWidth` is an estimate, measured up to 7% short for a bold title in the page's font, and more for a line of capitals and digits

/**
 * A copy of the scene with its heading (`scene.heading`, { title, subtitle }) drawn above it, for a file. On the page the heading is
 * HTML beside the chart, so the scene itself has none.
 */
export function withHeading(scene) {
  const { title, subtitle } = scene.heading ?? {};
  if (!title) return scene;
  // by the width the words take, so that a long title on a narrow chart goes on to a second line and is not cut off at the edge
  const room = (scene.width - 2 * HEADING_SIDE) * HEADING_FILL;
  const titleLines = wrapToWidth(title, room, 15, 700);
  const subLines = subtitle ? wrapToWidth(subtitle, room, 11.5) : [];
  const shift = 16 + titleLines.length * 20 + subLines.length * 15 + 8;
  return {
    ...scene,
    height: scene.height + shift,
    items: [
      ...titleLines.map((l, i) => text(HEADING_SIDE, 24 + i * 20, l, { size: 15, weight: 700 })),
      ...subLines.map((l, i) => text(HEADING_SIDE, 24 + titleLines.length * 20 + i * 15 - 4, l, { size: 11.5, fill: THEME.dim })),
      group(scene.items, { dy: shift }),
    ],
  };
}
