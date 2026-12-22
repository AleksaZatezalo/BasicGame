// Colours for the lab page. The heatmap uses viridis, which is ordered by lightness and stays readable with every common
// kind of colour blindness. Categories (strategies, how partnerships ended, where income came from) use the Okabe-Ito
// palette, which was chosen for the same reason. Charts are exported as files, so every colour here is a literal
// value rather than a CSS variable; a test keeps THEME equal to the variables in styles.css.

export const THEME = {
  bg: "#0b0e14",
  panel: "#151b27",
  panel2: "#1b2331",
  panel3: "#222c3e",
  border: "#263044",
  borderStrong: "#34415a",
  text: "#dde4f0",
  dim: "#aab5c9",
  muted: "#7d889d",
  accent: "#5b9dff",
};

// viridis sampled at ten evenly spaced points, from dark purple to yellow
export const VIRIDIS = ["#440154", "#482878", "#3e4a89", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6dcd59", "#b4de2c", "#fde725"];

const clamp01 = (t) => Math.min(1, Math.max(0, t));

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** The viridis colour at t, from 0 (dark) to 1 (yellow); outside that range it is the end colour. */
export function viridis(t) {
  const x = clamp01(Number.isFinite(t) ? t : 0) * (VIRIDIS.length - 1);
  const i = Math.min(VIRIDIS.length - 2, Math.floor(x));
  const f = x - i;
  const a = hexToRgb(VIRIDIS[i]);
  const b = hexToRgb(VIRIDIS[i + 1]);
  return rgbToHex(a.map((v, k) => v + (b[k] - v) * f));
}

// Okabe-Ito, without black (it cannot be seen on the dark page)
export const OKABE_ITO = ["#56B4E9", "#E69F00", "#009E73", "#D55E00", "#CC79A7", "#F0E442", "#0072B2"];

// The two that give back are the two blues, the one that gives nothing and eats no one is yellow, the one that eats a
// partner is vermillion and the one that eats anyone is the reddish purple that kills have on the other charts. Of the seven
// colours, this is the choice of five that stay furthest apart for every kind of colour vision (a test checks it).
export const STRATEGY_COLORS = { TFT: "#56B4E9", ALLC: "#0072B2", ALLD: "#F0E442", BETRAYER: "#D55E00", PREDATOR: "#CC79A7" };

/** A strategy's colour: the fixed one for the five of the experiment, otherwise the next of the palette. */
export const strategyColor = (name, index = 0) => STRATEGY_COLORS[name] ?? OKABE_ITO[index % OKABE_ITO.length];

// How a partnership ended, in the order the API lists them
// (cut off is a pale grey: a mid grey was nearly the same as the pink for someone with protanopia)
export const ENDING_COLORS = { separation: "#56B4E9", betrayal: "#D55E00", killed: "#CC79A7", inactivity: "#E69F00", generation_end: "#d0d7e2" };

// Where a player's mass came from
export const INCOME_COLORS = { food: "#56B4E9", gift: "#E69F00", kill: "#CC79A7" };

const linear = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance. */
export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(linear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colours, 1 to 21. */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The text colour, white or the page's dark, that reads better on this background. */
export const textOn = (bg) => (contrast(bg, "#ffffff") >= contrast(bg, THEME.bg) ? "#ffffff" : THEME.bg);
