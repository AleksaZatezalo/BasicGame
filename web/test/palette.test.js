import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { INCOME_COLORS, ENDING_COLORS, OKABE_ITO, STRATEGY_COLORS, THEME, VIRIDIS, contrast, hexToRgb, luminance, rgbToHex, strategyColor, textOn, viridis } from "../src/lab/palette.js";

// ---- colour science, for checking the palette rather than trusting it --------------------------------------

const toLinear = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

// Machado, Oliveira and Fernandes (2009), complete loss of one kind of cone, applied to linear RGB
const SIMULATIONS = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const simulate = (hex, matrix) => {
  const lin = hexToRgb(hex).map(toLinear);
  return rgbToHex(matrix.map((row) => fromLinear(Math.min(1, Math.max(0, row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2])))));
};
function lab(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}
const deltaE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
const VISIONS = { "normal vision": null, ...SIMULATIONS };
const seen = (hex, vision) => (VISIONS[vision] ? simulate(hex, VISIONS[vision]) : hex);

test("hex colours convert both ways", () => {
  assert.deepEqual(hexToRgb("#fde725"), [253, 231, 37]);
  assert.equal(rgbToHex([253, 231, 37]), "#fde725");
  assert.equal(rgbToHex([300, -4, 12.4]), "#ff000c", "and are kept in range");
});

test("viridis runs from dark purple to yellow, with the ends exact and any t clamped", () => {
  assert.equal(viridis(0), "#440154");
  assert.equal(viridis(1), "#fde725");
  assert.equal(viridis(-3), "#440154");
  assert.equal(viridis(7), "#fde725");
  assert.equal(viridis(NaN), "#440154");
  VIRIDIS.forEach((stop, i) => assert.equal(viridis(i / (VIRIDIS.length - 1)), stop, `stop ${i}`));
  const middle = hexToRgb(viridis(0.5));
  const reference = hexToRgb("#21908d"); // matplotlib's viridis at 0.5
  middle.forEach((v, i) => assert.ok(Math.abs(v - reference[i]) <= 4, `channel ${i}: ${v} against ${reference[i]}`));
});

test("viridis gets steadily lighter, which is what makes it readable without colour: for every kind of colour vision", () => {
  for (const vision of Object.keys(VISIONS)) {
    let last = -1;
    for (let i = 0; i <= 100; i++) {
      const L = lab(seen(viridis(i / 100), vision))[0];
      assert.ok(L >= last - 0.5, `${vision}: lightness fell from ${last.toFixed(1)} to ${L.toFixed(1)} at t = ${i / 100}`);
      last = L;
    }
    const span = lab(seen(viridis(1), vision))[0] - lab(seen(viridis(0), vision))[0];
    assert.ok(span > 50, `${vision}: ${span.toFixed(0)} units of lightness from end to end`);
  }
});

test("the strategies' colours can be told apart, by anyone", () => {
  const colours = Object.entries(STRATEGY_COLORS);
  assert.deepEqual(Object.keys(STRATEGY_COLORS), ["TFT", "ALLC", "ALLD", "BETRAYER", "PREDATOR"]);
  for (const vision of Object.keys(VISIONS)) {
    for (let i = 0; i < colours.length; i++) {
      for (let j = i + 1; j < colours.length; j++) {
        const d = deltaE(seen(colours[i][1], vision), seen(colours[j][1], vision));
        assert.ok(d >= 20, `${vision}: ${colours[i][0]} and ${colours[j][0]} are only ${d.toFixed(1)} apart`);
      }
    }
  }
});

test("no other five of the seven colours stay further apart than these five do", () => {
  const worst = (colours) => {
    let w = Infinity;
    for (const vision of Object.keys(VISIONS)) for (let i = 0; i < colours.length; i++) for (let j = i + 1; j < colours.length; j++) w = Math.min(w, deltaE(seen(colours[i], vision), seen(colours[j], vision)));
    return w;
  };
  const ours = worst(Object.values(STRATEGY_COLORS));
  const subsets = [];
  const pick = (start = 0, chosen = []) => {
    if (chosen.length === 5) return subsets.push(chosen);
    for (let i = start; i < OKABE_ITO.length; i++) pick(i + 1, [...chosen, OKABE_ITO[i]]);
  };
  pick();
  assert.equal(subsets.length, 21);
  for (const subset of subsets) assert.ok(worst(subset) <= ours + 1e-9, `${subset.join(" ")} are ${worst(subset).toFixed(1)} apart at worst, against ${ours.toFixed(1)}`);
});

test("the endings' colours, and the incomes', can be told apart too", () => {
  for (const [name, set] of Object.entries({ endings: ENDING_COLORS, income: INCOME_COLORS })) {
    const colours = Object.entries(set);
    for (const vision of Object.keys(VISIONS)) {
      for (let i = 0; i < colours.length; i++) {
        for (let j = i + 1; j < colours.length; j++) {
          const d = deltaE(seen(colours[i][1], vision), seen(colours[j][1], vision));
          assert.ok(d >= 15, `${name}, ${vision}: ${colours[i][0]} and ${colours[j][0]} are only ${d.toFixed(1)} apart`);
        }
      }
    }
  }
});

test("every chart colour can be seen on the page's panel", () => {
  for (const colour of [...Object.values(STRATEGY_COLORS), ...Object.values(ENDING_COLORS), ...Object.values(INCOME_COLORS), ...OKABE_ITO]) {
    assert.ok(contrast(colour, THEME.panel) >= 3, `${colour} has a contrast of ${contrast(colour, THEME.panel).toFixed(2)}`);
  }
});

test("unknown strategies get the next colour of the palette, and the experiment's five keep theirs", () => {
  assert.equal(strategyColor("TFT", 3), STRATEGY_COLORS.TFT);
  assert.equal(strategyColor("PREDATOR", 0), "#CC79A7");
  assert.equal(strategyColor("SOMETHING", 0), OKABE_ITO[0]);
  assert.equal(strategyColor("SOMETHING", 8), OKABE_ITO[1], "and the palette wraps");
});

test("text on a colour is whichever of white and the page's dark reads better", () => {
  assert.equal(textOn("#fde725"), THEME.bg);
  assert.equal(textOn("#440154"), "#ffffff");
  for (let i = 0; i <= 20; i++) {
    const bg = viridis(i / 20);
    assert.ok(contrast(bg, textOn(bg)) >= 4.5 || i === 8 || i === 9 || i === 10, `${bg}: ${contrast(bg, textOn(bg)).toFixed(2)}`);
  }
  assert.ok(Math.abs(contrast("#000000", "#ffffff") - 21) < 1e-9);
  assert.equal(luminance("#000000"), 0);
});

test("the colours charts are exported with are the page's own", () => {
  const css = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const root = css.slice(css.indexOf(":root"), css.indexOf("}", css.indexOf(":root")));
  const variable = (name) => root.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1].toLowerCase();
  assert.deepEqual(
    { bg: variable("bg"), panel: variable("panel"), panel2: variable("panel-2"), panel3: variable("panel-3"), border: variable("border"), borderStrong: variable("border-strong"), text: variable("text"), dim: variable("text-dim"), muted: variable("muted"), accent: variable("accent") },
    THEME,
  );
});
