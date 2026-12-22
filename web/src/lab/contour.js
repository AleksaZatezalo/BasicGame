// Contour lines by marching squares: where a grid of numbers crosses a level, with straight lines between the grid's points.
// The predicted boundary on the heatmap (boundary.js) is the contour of (w minus its threshold) at zero, on a fine grid.

/**
 * The line segments where `values` (rows of numbers; null for no value) crosses `level`, in grid coordinates:
 * x is the column and y the row, so the point of values[r][c] is (c, r). A square with a missing corner has no line.
 * Where a square's corners alternate, the average of the four says how the lines connect.
 */
export function marchingSquares(values, level = 0) {
  const segments = [];
  const rows = values.length;
  const cols = rows ? values[0].length : 0;
  const ok = (v) => typeof v === "number" && Number.isFinite(v);
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c + 1 < cols; c++) {
      const tl = values[r][c];
      const tr = values[r][c + 1];
      const br = values[r + 1][c + 1];
      const bl = values[r + 1][c];
      if (!(ok(tl) && ok(tr) && ok(br) && ok(bl))) continue;
      // where the level crosses each edge, from the corner on its lesser side along it
      const top = () => [c + (level - tl) / (tr - tl), r];
      const right = () => [c + 1, r + (level - tr) / (br - tr)];
      const bottom = () => [c + (level - bl) / (br - bl), r + 1];
      const left = () => [c, r + (level - tl) / (bl - tl)];
      const index = (tl > level ? 8 : 0) | (tr > level ? 4 : 0) | (br > level ? 2 : 0) | (bl > level ? 1 : 0);
      const centreAbove = (tl + tr + br + bl) / 4 > level;
      switch (index) {
        case 1: case 14: segments.push([left(), bottom()]); break;
        case 2: case 13: segments.push([bottom(), right()]); break;
        case 3: case 12: segments.push([left(), right()]); break;
        case 4: case 11: segments.push([top(), right()]); break;
        case 6: case 9: segments.push([top(), bottom()]); break;
        case 7: case 8: segments.push([top(), left()]); break;
        case 5: // top right and bottom left are above
          if (centreAbove) segments.push([top(), left()], [bottom(), right()]);
          else segments.push([top(), right()], [left(), bottom()]);
          break;
        case 10: // top left and bottom right are above
          if (centreAbove) segments.push([top(), right()], [left(), bottom()]);
          else segments.push([top(), left()], [bottom(), right()]);
          break;
        default: break; // 0 and 15: all on one side
      }
    }
  }
  return segments;
}

const key = ([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`;

/** Chain segments that meet end to end into polylines (lists of points). */
export function joinSegments(segments) {
  const at = new Map();
  segments.forEach((s, i) => {
    for (const p of s) {
      const k = key(p);
      if (!at.has(k)) at.set(k, []);
      at.get(k).push(i);
    }
  });
  const used = new Array(segments.length).fill(false);
  const next = (point) => {
    for (const i of at.get(key(point)) ?? []) if (!used[i]) return i;
    return -1;
  };
  const lines = [];
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const line = [...segments[i]];
    for (let j = next(line[line.length - 1]); j !== -1; j = next(line[line.length - 1])) {
      used[j] = true;
      const [a, b] = segments[j];
      line.push(key(a) === key(line[line.length - 1]) ? b : a);
    }
    for (let j = next(line[0]); j !== -1; j = next(line[0])) {
      used[j] = true;
      const [a, b] = segments[j];
      line.unshift(key(a) === key(line[0]) ? b : a);
    }
    lines.push(line);
  }
  return lines;
}

/** The contour of `values` at `level` as polylines in grid coordinates. */
export const contour = (values, level = 0) => joinSegments(marchingSquares(values, level));
