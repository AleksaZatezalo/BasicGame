// Scales, tick values and number formatting for the lab page's charts.

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** A function that maps [d0, d1] onto [r0, r1]; a domain of no width maps everything to the middle of the range. */
export function scaleLinear(d0, d1, r0, r1) {
  const span = d1 - d0;
  return (x) => (span === 0 ? (r0 + r1) / 2 : r0 + ((x - d0) / span) * (r1 - r0));
}

const tidy = (x) => Number(x.toPrecision(12));

/** A step of 1, 2 or 5 times a power of ten that puts about `count` steps across `span`. */
export function niceStep(span, count = 5) {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * power;
}

/** Tick values from lo to hi on a nice step; the ends are included when they fall on one. */
export function niceTicks(lo, hi, count = 5) {
  if (!(hi > lo)) return [lo];
  const step = niceStep(hi - lo, count);
  const ticks = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) ticks.push(tidy(k * step));
  return ticks;
}

/** Tick values for a count, such as a generation number: whole numbers on a step of 1, 2 or 5 times a power of ten. */
export function wholeTicks(lo, hi, count = 6) {
  if (!(hi > lo)) return [lo];
  const step = Math.max(1, niceStep(hi - lo, count));
  const ticks = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9; k++) ticks.push(k * step || 0); // (|| 0: not a minus zero)
  return ticks;
}

/** The least of 1, 2, 2.5, 5 and 10 (or of the given steps) times a power of ten that is at least x; 1 for anything that is not above zero. */
export function niceCeil(x, steps = [1, 2, 2.5, 5, 10]) {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const power = 10 ** Math.floor(Math.log10(x));
  const f = x / power;
  return tidy(steps.find((m) => f <= m + 1e-9) * power);
}

const MINUS = "\u2212";

/** A number with the digits its size calls for: none beyond the hundreds, one in the tens, two to 1, three below. */
export function formatValue(x, digits = null) {
  if (x === null || x === undefined || Number.isNaN(x)) return "–";
  if (x === Infinity) return "never";
  const d = digits ?? (Math.abs(x) >= 100 ? 0 : Math.abs(x) >= 10 ? 1 : Math.abs(x) >= 1 ? 2 : 3);
  return x.toFixed(d).replace(/^-(?=0*\.?0*$)/, "").replace("-", MINUS);
}

/** A value of a headline metric: shares (a fixed scale from 0 to 1) get three decimals, the rest the digits their size calls for. */
export const formatMetric = (metric, x) => formatValue(x, metric?.scale ? 3 : null);

export const formatSigned = (x, digits = 3) => (x === null || x === undefined || Number.isNaN(x) ? "–" : `${x < 0 ? MINUS : "+"}${Math.abs(x).toFixed(digits)}`);

export const formatPercent = (x, digits = 0) => (x === null || x === undefined || Number.isNaN(x) ? "–" : `${(x * 100).toFixed(digits)}%`);

/** A length of time in seconds, as a whole number where it is one; the configured value can be "never" (the API's word for Infinity). */
export function formatSeconds(s) {
  if (s === "never" || s === Infinity) return "never";
  if (s === null || s === undefined || Number.isNaN(s)) return "–";
  return `${Number.isInteger(s) ? s : s.toFixed(1)} s`;
}

/** A wait, from seconds to days, in the unit that reads best. */
export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "–";
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${(seconds / 60).toFixed(1)} min`;
  if (seconds < 129600) return `${(seconds / 3600).toFixed(1)} h`;
  return `${(seconds / 86400).toFixed(1)} days`;
}

/**
 * About how wide a piece of text is in pixels at a font size, for deciding whether it fits: digits are wide, punctuation and
 * spaces narrow, bold a little wider. A shade generous, so that what is judged to fit does.
 */
export function textWidth(text, size = 11, weight = 400) {
  let em = 0;
  for (const ch of String(text)) em += /[0-9]/.test(ch) ? 0.58 : /[\s.,:;'|!()[\]\u2212\u2013-]/.test(ch) ? 0.32 : /[A-Z]/.test(ch) ? 0.68 : 0.56;
  return em * size * (weight >= 600 ? 1.08 : 1);
}

/** Break text into lines that fit `maxWidth` pixels at a font size and weight (as `textWidth` judges), at spaces (a word wider than that stays whole). */
export function wrapToWidth(text, maxWidth, size = 11, weight = 400) {
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, weight) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Break text into lines of at most `max` characters, at spaces (a word longer than that stays whole). */
export function wrapText(text, max) {
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}
