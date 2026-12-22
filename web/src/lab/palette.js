// Colours that stay apart for people with the common kinds of colour blindness. The map uses viridis, which also
// keeps its order in greyscale; the strategies and the other categories use the Okabe-Ito colours, and the charts add
// a dash pattern to each line so that colour is never the only difference.

const VIRIDIS = ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c', '#28ae80', '#5ec962', '#addc30', '#fde725'];

const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const STOPS = VIRIDIS.map(toRgb);

/** The colour at t (0 to 1; outside that it is clamped) of the map's scale. */
export function scaleColor(t) {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  return toHex(STOPS[i].map((v, c) => v + (STOPS[i + 1][c] - v) * f));
}

/** The colours of the scale from end to end, for drawing its legend. */
export const scaleStops = (n = 9) => Array.from({ length: n }, (_, i) => scaleColor(i / (n - 1)));

/** Relative luminance (WCAG), 0 to 1. */
export function luminance(hex) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = toRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio of two colours (WCAG), 1 to 21. */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const BLACK = '#000000';
const WHITE = '#ffffff';

/** Whichever of black and white text reads better on this colour: against any colour, at least 4.5 to 1. */
export const textOn = (hex) => (contrast(hex, BLACK) >= contrast(hex, WHITE) ? BLACK : WHITE);

// One colour and one dash pattern for each strategy name, and for each of the other things that the charts tell apart.
export const STRATEGY_STYLE = {
  ALLC: { color: '#56b4e9', dash: '' },
  ALLD: { color: '#e69f00', dash: '9 4' },
  TFT: { color: '#009e73', dash: '2 3' },
  BETRAYER: { color: '#cc79a7', dash: '9 3 2 3' },
};
const SPARE = [
  { color: '#f0e442', dash: '' },
  { color: '#0072b2', dash: '6 2' },
  { color: '#d55e00', dash: '3 2' },
];
export function strategyStyle(name, index = 0) {
  return STRATEGY_STYLE[name] ?? SPARE[index % SPARE.length];
}

export const CAUSE_STYLE = {
  separation: { label: 'Separation', color: '#56b4e9' },
  betrayal: { label: 'Betrayal', color: '#d55e00' },
  third_party: { label: 'Killed by a third party', color: '#cc79a7' },
  inactivity: { label: 'Inactivity', color: '#e69f00' },
  generation_end: { label: 'Generation end', color: '#9aa4b5' },
};

export const INCOME_STYLE = {
  food: { label: 'Foraging', color: '#009e73' },
  gift: { label: 'Gifts', color: '#e69f00' },
  own: { label: 'Own pellets taken back', color: '#9aa4b5' },
  kill: { label: 'Eating players', color: '#d55e00' },
};
