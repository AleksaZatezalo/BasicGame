/**
 * Where a grid of numbers crosses zero, by marching squares. `z[row][col]` is the number at a cell (null: none), and a
 * square of four cells is looked at only if all four have a number. The line is drawn in grid coordinates (x along
 * the columns, y down the rows, a cell is at its own index) and cuts each side of a square where it is linearly
 * interpolated to be zero. Returns polylines, each a list of [x, y]; a polyline whose first and last points are the same is closed.
 */
export function zeroContour(z) {
  const rows = z.length;
  const cols = rows > 0 ? z[0].length : 0;
  const segments = [];
  const ok = (v) => v !== null && v !== undefined && Number.isFinite(v);
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c + 1 < cols; c++) {
      const tl = z[r][c];
      const tr = z[r][c + 1];
      const bl = z[r + 1][c];
      const br = z[r + 1][c + 1];
      if (![tl, tr, bl, br].every(ok)) continue;
      const crossing = (a, b, pa, pb) => {
        const t = a / (a - b);
        return [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t];
      };
      const sides = [];
      if (tl > 0 !== tr > 0) sides.push({ side: 'top', p: crossing(tl, tr, [c, r], [c + 1, r]) });
      if (tr > 0 !== br > 0) sides.push({ side: 'right', p: crossing(tr, br, [c + 1, r], [c + 1, r + 1]) });
      if (bl > 0 !== br > 0) sides.push({ side: 'bottom', p: crossing(bl, br, [c, r + 1], [c + 1, r + 1]) });
      if (tl > 0 !== bl > 0) sides.push({ side: 'left', p: crossing(tl, bl, [c, r], [c, r + 1]) });
      if (sides.length === 2) segments.push([sides[0].p, sides[1].p]);
      else if (sides.length === 4) {
        // a saddle: the middle of the square decides which corners are joined
        const side = (name) => sides.find((s) => s.side === name).p;
        const centre = (tl + tr + bl + br) / 4;
        if (centre > 0 === tl > 0) {
          segments.push([side('top'), side('right')], [side('bottom'), side('left')]);
        } else {
          segments.push([side('top'), side('left')], [side('bottom'), side('right')]);
        }
      }
    }
  }
  return join(segments);
}

const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

// Segments that share an end make one line.
function join(segments) {
  const lines = segments.map((s) => [...s]);
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i];
        const b = lines[j];
        let joined = null;
        if (same(a.at(-1), b[0])) joined = [...a, ...b.slice(1)];
        else if (same(a.at(-1), b.at(-1))) joined = [...a, ...b.slice(0, -1).reverse()];
        else if (same(a[0], b.at(-1))) joined = [...b, ...a.slice(1)];
        else if (same(a[0], b[0])) joined = [...b.slice().reverse(), ...a.slice(1)];
        if (joined) {
          lines.splice(j, 1);
          lines[i] = joined;
          merged = true;
          break outer;
        }
      }
    }
  }
  return lines;
}
