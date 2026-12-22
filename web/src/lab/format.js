// How numbers are written on the page. A missing number is an en dash.

const DASH = '–';
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

export const fixed = (x, digits = 2) => (finite(x) ? x.toFixed(digits) : DASH);

/** A number with its interval: "0.123 [0.098, 0.151]". */
export function withInterval(value, lo, hi, digits = 3) {
  if (!finite(value)) return DASH;
  return finite(lo) && finite(hi) ? `${value.toFixed(digits)} [${lo.toFixed(digits)}, ${hi.toFixed(digits)}]` : value.toFixed(digits);
}

/** A signed number: "+0.12", "−0.34". */
export function signed(x, digits = 2) {
  if (!finite(x)) return DASH;
  const text = Math.abs(x).toFixed(digits);
  if (Number(text) === 0) return text; // it rounds to nothing: no sign
  return x < 0 ? `−${text}` : `+${text}`;
}

/** A length of time in seconds, written the way it is read: 15 s, 4 min, 1 h 05 min. */
export function seconds(x) {
  if (!finite(x)) return DASH;
  if (x < 100) return `${Number(x.toFixed(x < 10 ? 1 : 0))} s`;
  if (x < 3600) return `${Number((x / 60).toFixed(1))} min`;
  const h = Math.floor(x / 3600);
  return `${h} h ${String(Math.round((x % 3600) / 60)).padStart(2, '0')} min`;
}

/** The mean time partnerships last (seconds per player). Null is how the server writes "never". */
export const partnershipLabel = (x) => (x === null || x === Infinity ? 'never ends' : `${x} s`);

/** The killer's gain, a fraction of the victim's mass. */
export const gainLabel = (x) => (finite(x) ? String(x) : DASH);

/** An amount of mass, to the nearest unit. */
export const mass = (x) => (finite(x) ? String(Math.round(x)) : DASH);

/** A number that is a count, with thousands separators. */
export const count = (x) => (finite(x) ? x.toLocaleString('en-US') : DASH);

/** Whatever the measure is, in as few digits as read well. */
export function measure(x, scale) {
  if (!finite(x)) return DASH;
  if (scale) return x.toFixed(3);
  const a = Math.abs(x);
  return a >= 100 ? x.toFixed(0) : a >= 10 ? x.toFixed(1) : x.toFixed(2);
}
