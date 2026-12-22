import { useState } from 'react';
import { linear, ticks } from './scales.js';
import { DIM, FAINT, FONT, GRID, INK, PANEL } from './theme.js';

const MARGIN = { left: 62, right: 104, top: 14, bottom: 46 };

// A line through the numbers, broken where there is none.
function line(values, x, y) {
  let d = '';
  let pen = false;
  values.forEach((v, g) => {
    if (v === null || v === undefined || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(g).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

// The area between two lines, as one polygon for each stretch that both have numbers for.
function band(lo, hi, x, y) {
  const parts = [];
  let run = [];
  const flush = () => {
    if (run.length > 0) {
      const top = run.map((g) => `${x(g).toFixed(1)} ${y(hi[g]).toFixed(1)}`);
      const bottom = [...run].reverse().map((g) => `${x(g).toFixed(1)} ${y(lo[g]).toFixed(1)}`);
      parts.push(`M${top.join('L')}L${bottom.join('L')}Z`);
    }
    run = [];
  };
  lo.forEach((v, g) => {
    if (Number.isFinite(v) && Number.isFinite(hi[g])) run.push(g);
    else flush();
  });
  flush();
  return parts.join('');
}

// Labels at the right-hand end of the lines, moved apart so that they do not overlap.
function spread(items, gap) {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  for (let k = 1; k < sorted.length; k++) if (sorted[k].y - sorted[k - 1].y < gap) sorted[k].y = sorted[k - 1].y + gap;
  return sorted;
}

/**
 * Lines over generations, each with a band (the interval across seeds) and, faintly, every seed's own line. `series`
 * is a list of {key, label, color, dash, mean, lo, hi, n, runs}; `refLines` are horizontal lines with a label.
 */
export default function LineBandChart({
  series,
  xLabel,
  yLabel,
  yDomain = null,
  yFormat = (v) => String(v),
  refLines = [],
  span = null,
  endLabels = true,
  rightMargin = MARGIN.right,
  width = 600,
  height = 320,
  svgRef,
  emptyMessage = 'No generations have been stored for this cell yet.',
  xFormat = (g) => `generation ${g}`,
}) {
  const [hover, setHover] = useState(null);
  const length = Math.max(0, ...series.map((s) => s.mean.length));
  const W = width;
  const H = height;
  const left = MARGIN.left;
  const right = W - rightMargin;
  const top = MARGIN.top;
  const bottom = H - MARGIN.bottom;

  let domain = yDomain;
  if (!domain) {
    let highest = 1e-9;
    const see = (v) => {
      if (Number.isFinite(v) && v > highest) highest = v;
    };
    for (const s of series) {
      s.hi.forEach(see);
      s.mean.forEach(see);
      s.runs.forEach((r) => r.forEach(see));
    }
    refLines.forEach((r) => see(r.y));
    domain = [0, highest * 1.08];
  }
  const x = linear([0, Math.max(1, length - 1)], [left, right]);
  const y = linear(domain, [bottom, top]);
  const yTicks = ticks(domain[0], domain[1], 5);
  const xTicks = length > 0 ? ticks(0, length - 1, 6).filter((g) => Number.isInteger(g)) : [];

  const ends = spread(
    series
      .map((s) => {
        const last = s.mean.findLastIndex((v) => Number.isFinite(v));
        return last >= 0 ? { s, y: y(s.mean[last]) } : null;
      })
      .filter(Boolean),
    13,
  );

  function onMove(event) {
    const box = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    const g = Math.round(((px - left) / (right - left)) * Math.max(1, length - 1));
    setHover(Math.min(length - 1, Math.max(0, g)));
  }

  const tip = hover === null ? null : series.map((s) => ({ s, v: s.mean[hover], lo: s.lo[hover], hi: s.hi[hover], n: s.n?.[hover] }));
  const tipWidth = 262;
  const tipX = hover !== null && x(hover) > (left + right) / 2 ? x(hover) - tipWidth - 10 : (hover !== null ? x(hover) : 0) + 10;

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block' }} role="img" aria-label={`${yLabel} by ${xLabel}`} fontFamily={FONT}>
      <rect width={W} height={H} fill={PANEL} />
      {yTicks.map((t) => (
        <g key={t}>
          <line x1={left} x2={right} y1={y(t)} y2={y(t)} stroke={GRID} />
          <text x={left - 8} y={y(t) + 4} textAnchor="end" fill={DIM} fontSize="11">
            {yFormat(t)}
          </text>
        </g>
      ))}
      {xTicks.map((g) => (
        <g key={g}>
          <line x1={x(g)} x2={x(g)} y1={bottom} y2={bottom + 4} stroke={DIM} />
          <text x={x(g)} y={bottom + 17} textAnchor="middle" fill={DIM} fontSize="11">
            {g}
          </text>
        </g>
      ))}
      <line x1={left} x2={right} y1={bottom} y2={bottom} stroke={DIM} />
      <text x={(left + right) / 2} y={H - 8} textAnchor="middle" fill={INK} fontSize="12">
        {xLabel}
      </text>
      <text transform={`translate(14 ${(top + bottom) / 2}) rotate(-90)`} textAnchor="middle" fill={INK} fontSize="12">
        {yLabel}
      </text>

      {length === 0 ? (
        <text x={(left + right) / 2} y={(top + bottom) / 2} textAnchor="middle" fill={DIM} fontSize="13">
          {emptyMessage}
        </text>
      ) : null}

      {span && length > 0 ? (
        <g>
          <rect x={x(span.from)} y={top} width={Math.max(0, x(Math.min(span.to, length - 1)) - x(span.from))} height={bottom - top} fill={INK} fillOpacity="0.07" />
          <text x={x(span.from) + 4} y={top + 11} fill={DIM} fontSize="10">
            {span.label}
          </text>
        </g>
      ) : null}
      {series.map((s) => (
        <g key={s.key}>
          <path d={band(s.lo, s.hi, x, y)} fill={s.color} fillOpacity="0.2" stroke="none" />
          {s.runs.map((r, k) => (
            <path key={k} d={line(r, x, y)} fill="none" stroke={s.color} strokeOpacity="0.13" strokeWidth="1" />
          ))}
        </g>
      ))}
      {refLines.map((r) =>
        Number.isFinite(r.y) && r.y >= domain[0] && r.y <= domain[1] ? (
          <g key={r.label}>
            <line x1={left} x2={right} y1={y(r.y)} y2={y(r.y)} stroke={r.color ?? FAINT} strokeWidth="1.5" strokeDasharray={r.dash ?? '6 4'} />
            <text x={right + 6} y={y(r.y) + 4} fill={r.color ?? DIM} fontSize="11">
              {r.label}
            </text>
          </g>
        ) : null,
      )}
      {series.map((s) => (
        <path key={s.key} d={line(s.mean, x, y)} fill="none" stroke={s.color} strokeWidth="2.4" strokeDasharray={s.dash} strokeLinejoin="round" />
      ))}
      {(endLabels ? ends : []).map(({ s, y: ly }) => (
        <text key={s.key} x={right + 6} y={ly + 4} fill={s.color} fontSize="12" fontWeight="600">
          {s.label}
        </text>
      ))}

      {length > 0 ? <rect x={left} y={top} width={right - left} height={bottom - top} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} /> : null}
      {tip ? (
        <g data-export="skip" pointerEvents="none">
          <line x1={x(hover)} x2={x(hover)} y1={top} y2={bottom} stroke={INK} strokeOpacity="0.6" />
          <g transform={`translate(${tipX} ${top + 4})`}>
            <rect width={tipWidth} height={22 + tip.length * 16} rx="5" fill="#0b0e14" fillOpacity="0.92" stroke={GRID} />
            <text x="8" y="15" fill={INK} fontSize="11" fontWeight="600">
              {xFormat(hover)}
            </text>
            {tip.map((t, k) => (
              <text key={t.s.key} x="8" y={31 + k * 16} fill={t.s.color} fontSize="11">
                {`${t.s.label}: ${Number.isFinite(t.v) ? yFormat(t.v) : '–'}${Number.isFinite(t.lo) ? ` [${yFormat(t.lo)}, ${yFormat(t.hi)}]` : ''}${t.n ? ` · ${t.n} ${t.n === 1 ? 'seed' : 'seeds'}` : ''}`}
              </text>
            ))}
          </g>
        </g>
      ) : null}
    </svg>
  );
}
