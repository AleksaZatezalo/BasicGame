import { formatAge, formatMass } from '../format.js';

const validPoint = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);

// The recorded path as an SVG polyline in world coordinates (y grows downward, like the arena).
export function TraceChart({ trace, world, finalMass, died, radiusFactor = 2 }) {
  const points = (Array.isArray(trace) ? trace : []).filter(validPoint);
  if (!points.length) return <p className="empty">No trace was recorded for this life.</p>;

  const W = world.width;
  const H = world.height;
  const patches = Math.max(1, world.patches || 10);
  let grid = '';
  for (let i = 1; i < patches; i++) grid += `M${(i * W) / patches} 0V${H}M0 ${(i * H) / patches}H${W}`;

  const first = points[0];
  const last = points[points.length - 1];
  const marker = Math.max(W, H) / 110;
  const finalRadius = Number.isFinite(finalMass) && finalMass > 0 ? radiusFactor * Math.sqrt(finalMass) : 0;

  return (
    <svg
      className="trace-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Path of your blob over its last ${Math.round(last[0] - first[0])} seconds`}
    >
      <rect className="trace-bg" x="0" y="0" width={W} height={H} />
      <path className="trace-grid" d={grid} vectorEffect="non-scaling-stroke" />
      <rect className="trace-wall" x="0" y="0" width={W} height={H} vectorEffect="non-scaling-stroke" />
      <polyline
        className="trace-line"
        points={points.map((p) => `${p[1]},${p[2]}`).join(' ')}
        vectorEffect="non-scaling-stroke"
      />
      {points.map((p, i) => (
        <circle
          key={i}
          className="trace-dot"
          cx={p[1]}
          cy={p[2]}
          r={marker / 3}
          style={{ opacity: 0.25 + (0.75 * i) / Math.max(1, points.length - 1) }}
        />
      ))}
      {finalRadius > 0 ? <circle className="trace-final" cx={last[1]} cy={last[2]} r={finalRadius} vectorEffect="non-scaling-stroke" /> : null}
      <circle className="trace-start" cx={first[1]} cy={first[2]} r={marker} vectorEffect="non-scaling-stroke">
        <title>{`Start: t = ${first[0].toFixed(1)} s, (${Math.round(first[1])}, ${Math.round(first[2])})`}</title>
      </circle>
      {died ? (
        <g className="trace-end trace-end-dead">
          <title>{`Death: t = ${last[0].toFixed(1)} s, (${Math.round(last[1])}, ${Math.round(last[2])})`}</title>
          <circle cx={last[1]} cy={last[2]} r={marker * 1.3} />
          <path
            d={`M${last[1] - marker * 0.6} ${last[2] - marker * 0.6}L${last[1] + marker * 0.6} ${last[2] + marker * 0.6}M${last[1] + marker * 0.6} ${last[2] - marker * 0.6}L${last[1] - marker * 0.6} ${last[2] + marker * 0.6}`}
            vectorEffect="non-scaling-stroke"
          />
        </g>
      ) : (
        <circle className="trace-end trace-end-alive" cx={last[1]} cy={last[2]} r={marker} vectorEffect="non-scaling-stroke">
          <title>{`Latest: t = ${last[0].toFixed(1)} s, (${Math.round(last[1])}, ${Math.round(last[2])})`}</title>
        </circle>
      )}
    </svg>
  );
}

// Mass over the same window.
export function MassChart({ trace }) {
  const points = (Array.isArray(trace) ? trace : []).filter((p) => validPoint(p) && Number.isFinite(p[3]));
  if (points.length < 2) return null;

  const left = 46;
  const right = 590;
  const top = 12;
  const bottom = 118;
  const t0 = points[0][0];
  const t1 = points[points.length - 1][0];
  const span = Math.max(1e-6, t1 - t0);
  const maxMass = Math.max(1, ...points.map((p) => p[3]));
  const x = (t) => left + ((t - t0) / span) * (right - left);
  const y = (m) => bottom - (m / maxMass) * (bottom - top);

  return (
    <svg className="mass-chart" viewBox="0 0 600 140" role="img" aria-label="Mass over the last seconds of the life">
      <line className="axis" x1={left} y1={bottom} x2={right} y2={bottom} />
      <line className="axis" x1={left} y1={top} x2={left} y2={bottom} />
      <polyline className="mass-line" points={points.map((p) => `${x(p[0]).toFixed(1)},${y(p[3]).toFixed(1)}`).join(' ')} />
      <text className="axis-label" x={left - 6} y={top + 4} textAnchor="end">
        {formatMass(maxMass)}
      </text>
      <text className="axis-label" x={left - 6} y={bottom} textAnchor="end">
        0
      </text>
      <text className="axis-label" x={left} y={bottom + 16} textAnchor="start">
        {formatAge(t0)}
      </text>
      <text className="axis-label" x={right} y={bottom + 16} textAnchor="end">
        {formatAge(t1)}
      </text>
    </svg>
  );
}
