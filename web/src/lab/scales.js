/** A function from a domain [a, b] to a range [c, d]; a flat domain maps to the middle of the range. */
export function linear([a, b], [c, d]) {
  return (x) => (b === a ? (c + d) / 2 : c + ((x - a) / (b - a)) * (d - c));
}

// 1, 2 or 5 times a power of ten, the smallest that is at least `span`.
function stepFor(span) {
  const power = 10 ** Math.floor(Math.log10(span));
  return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= span - 1e-12);
}

// A multiple of the step without the error that multiplying leaves (0.30000000000000004), and no negative zero.
function clean(value, step) {
  const digits = Math.min(12, Math.max(0, 1 - Math.floor(Math.log10(step))));
  return Number(value.toFixed(digits)) + 0;
}

/** About `count` round numbers from `min` to `max`: steps of 1, 2 or 5 times a power of ten. */
export function ticks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const step = stepFor((max - min) / Math.max(1, count));
  const out = [];
  for (let k = Math.ceil(min / step - 1e-9); k <= Math.floor(max / step + 1e-9); k++) out.push(clean(k * step, step));
  return out;
}

/** The smallest range with round ends that holds [min, max]. */
export function niceDomain(min, max, count = 5) {
  if (min === max) return min === 0 ? [0, 1] : [Math.min(0, min), Math.max(0, max)];
  const step = stepFor((max - min) / Math.max(1, count));
  return [clean(Math.floor(min / step + 1e-9) * step, step), clean(Math.ceil(max / step - 1e-9) * step, step)];
}
