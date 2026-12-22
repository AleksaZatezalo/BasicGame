// Where the cells of the grid go along an axis. The axes are drawn to scale: a killerGain is where its value is, and a partnership
// length is where its logarithm is (the lengths of a sweep are meant to be spaced by ratios, 15, 30, 60 and so on, and a
// length that never ends is a place after the last, as far on as the last two are apart). Each cell is the stretch nearest to its
// value, between the halfway points to its neighbours, and a cell at the end reaches as far beyond its value as the one
// beside it does. Values that are evenly spaced, which is what the grids of the presets are, give equal cells as they always did.
//
// A boundary is placed with the cells' centres: where it is a fraction of the way from one cell's value to the next's, it is that
// fraction of the way from the one place to the other, which is the same thing on an axis that is to scale.

export const NEVER = "never";

const EVEN = 1e-9;
const isLength = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Where each value is on its axis's own scale: "linear" as it is, "log" by its logarithm with "never" one step after the last. Null if a value is not one. */
export function axisPositions(values, scale) {
  if (scale === "log") {
    const finite = values.filter((v) => v !== NEVER);
    if (!finite.every(isLength)) return null;
    const logs = finite.map(Math.log);
    const step = logs.length > 1 ? logs.at(-1) - logs.at(-2) : 1;
    return values.map((v) => (v === NEVER ? (logs.at(-1) ?? 0) + step : Math.log(v)));
  }
  return values.every((v) => typeof v === "number" && Number.isFinite(v)) ? [...values] : null;
}

const increasing = (xs) => xs.every((x, i) => i === 0 || x > xs[i - 1]);
const even = (xs) => xs.length < 3 || xs.slice(1).every((x, i) => Math.abs(x - xs[i] - (xs[1] - xs[0])) <= EVEN * Math.max(1, Math.abs(xs[1] - xs[0])));

/** The edges of the cells: halfway between neighbouring positions, and as far beyond the first and last as the next one in is. */
export function cellEdges(positions) {
  const n = positions.length;
  if (n === 1) return [positions[0] - 0.5, positions[0] + 0.5];
  const edges = [positions[0] - (positions[1] - positions[0]) / 2];
  for (let i = 1; i < n; i++) edges.push((positions[i - 1] + positions[i]) / 2);
  edges.push(positions[n - 1] + (positions[n - 1] - positions[n - 2]) / 2);
  return edges;
}

/**
 * The layout of `values` along an axis `size` long: { centres, edges, toScale }. `centres[i]` is where value i is and `edges`
 * has the n + 1 edges of the cells, from 0 to `size`. `toScale` is true when the cells are of different sizes because the values
 * are unevenly spaced. Values that are evenly spaced, or that are not increasing or not numbers on the scale, are laid out in
 * cells of one size, in the order given.
 */
export function axisLayout(values, scale, size) {
  const raw = axisPositions(values, scale);
  const toScale = raw !== null && increasing(raw) && !even(raw);
  const positions = toScale ? raw : values.map((_, i) => i);
  const edges = cellEdges(positions);
  const k = size / (edges.at(-1) - edges[0]);
  const px = (p) => (p - edges[0]) * k;
  return { centres: positions.map(px), edges: edges.map(px), toScale };
}

/** The place a fractional position among the values has, going from one value's centre to the next's in that proportion. */
export function alongCentres(centres, position) {
  if (centres.length === 1) return centres[0];
  const i = Math.min(Math.max(Math.floor(position), 0), centres.length - 2);
  return centres[i] + (centres[i + 1] - centres[i]) * (position - i);
}

/**
 * Which of `lanes` rows each label goes in, so that no two labels in a row are nearer than `gap`: the labels are centred at
 * `centres` (in ascending order), each `extents[i]` across. A label that fits in none gets null.
 */
export function assignLanes(centres, extents, gap, lanes = 2) {
  const ends = new Array(lanes).fill(-Infinity);
  return centres.map((centre, i) => {
    const lane = ends.findIndex((end) => centre - extents[i] / 2 >= end + gap);
    if (lane === -1) return null;
    ends[lane] = centre + extents[i] / 2;
    return lane;
  });
}
