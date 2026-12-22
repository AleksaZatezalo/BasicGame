import { linear, ticks } from './scales.js';
import { DIM, FONT, GRID, INK, PANEL } from './theme.js';
import { textOn } from './palette.js';

const MARGIN = { left: 78, right: 18, top: 16, bottom: 44 };
const CHAR = 6.7; // the width of a character of a 12 px label, near enough, for making room for the longest

/**
 * Stacked bars. Each bar is {label, segments: [{key, label, value, color}]}. `horizontal` bars are drawn as shares of
 * their total (so that bars with different totals can be compared), vertical ones in the units of `valueLabel`.
 */
export default function StackedBars({ bars, horizontal = false, valueLabel = '', format = (v) => String(v), width = 600, height = 260, svgRef, emptyMessage = 'Nothing has been stored for this cell yet.' }) {
  const W = width;
  const H = height;
  const left = horizontal ? Math.min(220, Math.max(MARGIN.left, Math.ceil(bars.reduce((m, b) => Math.max(m, b.label.length), 0) * CHAR) + 20)) : MARGIN.left;
  const right = W - MARGIN.right;
  const top = MARGIN.top;
  const bottom = H - MARGIN.bottom;
  const totals = bars.map((b) => b.segments.reduce((s, x) => s + (Number.isFinite(x.value) ? x.value : 0), 0));
  const any = totals.some((t) => t > 0);

  if (horizontal) {
    const rowH = Math.min(46, (bottom - top) / Math.max(1, bars.length));
    const x = linear([0, 1], [left, right]);
    return (
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block' }} role="img" aria-label={valueLabel} fontFamily={FONT}>
        <rect width={W} height={H} fill={PANEL} />
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top} y2={top + rowH * bars.length} stroke={GRID} />
            <text x={x(t)} y={top + rowH * bars.length + 16} textAnchor="middle" fill={DIM} fontSize="11">
              {`${t * 100}%`}
            </text>
          </g>
        ))}
        <text x={(left + right) / 2} y={H - 8} textAnchor="middle" fill={INK} fontSize="12">
          {valueLabel}
        </text>
        {!any ? (
          <text x={(left + right) / 2} y={top + 24} textAnchor="middle" fill={DIM} fontSize="13">
            {emptyMessage}
          </text>
        ) : null}
        {bars.map((b, row) => {
          let used = 0;
          const total = totals[row];
          return (
            <g key={b.label}>
              <text x={left - 8} y={top + row * rowH + rowH / 2 + 4} textAnchor="end" fill={INK} fontSize="12">
                {b.label}
              </text>
              {total > 0
                ? b.segments.map((s) => {
                    const share = (Number.isFinite(s.value) ? s.value : 0) / total;
                    const x0 = x(used);
                    used += share;
                    return share > 0 ? (
                      <g key={s.key}>
                        <title>{`${s.label}: ${format(s.value)} (${(share * 100).toFixed(1)}%)`}</title>
                        <rect x={x0} y={top + row * rowH + 6} width={Math.max(0, x(used) - x0 - 1)} height={rowH - 12} fill={s.color} />
                        {share >= 0.07 ? (
                          <text x={(x0 + x(used)) / 2} y={top + row * rowH + rowH / 2 + 4} textAnchor="middle" fill={textOn(s.color)} fontSize="11" fontWeight="600">
                            {`${Math.round(share * 100)}%`}
                          </text>
                        ) : null}
                      </g>
                    ) : null;
                  })
                : null}
            </g>
          );
        })}
      </svg>
    );
  }

  const maxTotal = Math.max(0, ...totals);
  const y = linear([0, maxTotal > 0 ? maxTotal * 1.08 : 1], [bottom, top]);
  const slot = (right - left) / Math.max(1, bars.length);
  const barW = Math.min(64, slot * 0.6);
  const yTicks = ticks(0, maxTotal > 0 ? maxTotal * 1.08 : 1, 5);
  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block' }} role="img" aria-label={valueLabel} fontFamily={FONT}>
      <rect width={W} height={H} fill={PANEL} />
      {yTicks.map((t) => (
        <g key={t}>
          <line x1={left} x2={right} y1={y(t)} y2={y(t)} stroke={GRID} />
          <text x={left - 8} y={y(t) + 4} textAnchor="end" fill={DIM} fontSize="11">
            {format(t)}
          </text>
        </g>
      ))}
      <line x1={left} x2={right} y1={bottom} y2={bottom} stroke={DIM} />
      <text transform={`translate(14 ${(top + bottom) / 2}) rotate(-90)`} textAnchor="middle" fill={INK} fontSize="12">
        {valueLabel}
      </text>
      {!any ? (
        <text x={(left + right) / 2} y={(top + bottom) / 2} textAnchor="middle" fill={DIM} fontSize="13">
          {emptyMessage}
        </text>
      ) : null}
      {bars.map((b, k) => {
        const cx = left + slot * (k + 0.5);
        let acc = 0;
        return (
          <g key={b.label}>
            {b.segments.map((s) => {
              const v = Number.isFinite(s.value) ? s.value : 0;
              const y0 = y(acc);
              acc += v;
              return v > 0 ? (
                <g key={s.key}>
                  <title>{`${b.label}, ${s.label}: ${format(v)}`}</title>
                  <rect x={cx - barW / 2} y={y(acc)} width={barW} height={Math.max(0, y0 - y(acc))} fill={s.color} stroke={PANEL} strokeWidth="1" />
                </g>
              ) : null;
            })}
            <text x={cx} y={bottom + 17} textAnchor="middle" fill={INK} fontSize="12">
              {b.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
