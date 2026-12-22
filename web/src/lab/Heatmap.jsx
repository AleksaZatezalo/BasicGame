import { useId, useState } from 'react';
import { zeroContour } from './contour.js';
import { gainLabel, measure, partnershipLabel, signed } from './format.js';
import { metricOf, position, stateOf } from './model.js';
import { scaleColor, scaleStops, textOn } from './palette.js';
import { linear } from './scales.js';
import { DIM, EMPTY, FAINT, FONT, GRID, INK, PANEL, WARN } from './theme.js';

const MIN_WIDTH = 720;
const MAX_WIDTH = 900; // a small map is drawn up to this wide
const LEFT = 112; // the row labels and the vertical axis title
const RIGHT = 28;
const TOP = 30;
const LEGEND_BAR = 380;
const CHAR = 5.9; // the width of a character at 10.5 px, with a little to spare

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// SVG does not wrap text: split it into lines of at most `max` characters.
function wrap(text, max) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && `${line} ${word}`.length > max) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

// Text on a hatched square, and on any square while the boundary is drawn, gets an outline in the square's own colour,
// so that the lines of the hatching and the boundary do not cut it.
const halo = (state, fill, boundary) => (state === 'complete' && !boundary ? {} : { stroke: fill, strokeWidth: 3.5, paintOrder: 'stroke', strokeLinejoin: 'round' });

const hint = (cell, metric, m) => {
  const state = stateOf(cell);
  if (state === 'empty') return 'no results yet';
  const seeds = `${cell.seeds} of ${cell.progress.runs} seeds finished`;
  return `${metric.label} ${m?.value == null ? 'not known' : measure(m.value, metric.scale)}, ${seeds}${state === 'incomplete' ? ', incomplete' : ''}`;
};

/**
 * The map: killer gain across, how long partnerships last up, one square per cell of the sweep coloured by the measure.
 * Squares with unfinished seeds are hatched and outlined; the predicted boundary (where w minus the threshold is
 * zero) can be drawn over it. Squares can be clicked (or reached with the keyboard) to select them.
 */
export default function Heatmap({ grid, metric, title = metric.label, selected, pinned, onSelect, showBoundary, svgRef }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '_');
  const [focused, setFocused] = useState(null); // the cell that the keyboard is on
  const nx = grid.columns.length;
  const ny = grid.rows.length;
  const cw = clamp(Math.floor(700 / Math.max(1, nx)), 96, 190);
  const ch = clamp(Math.floor(440 / Math.max(1, ny)), 76, 112);
  const gridW = nx * cw;
  const gridH = ny * ch;
  const width = Math.max(MIN_WIDTH, LEFT + gridW + RIGHT);
  const dx = (width - (LEFT + gridW + RIGHT)) / 2; // the grid in the middle when the picture is wider than it
  const gridBottom = TOP + gridH;
  const legendTop = gridBottom + 104;
  const x = (i) => LEFT + i * cw;
  const y = (j) => TOP + (ny - 1 - j) * ch; // the longest partnerships at the top
  const toColor = (v) => scaleColor(position(grid.domain, v));
  const at = linear(grid.domain, [0, LEGEND_BAR]);

  const room = width - (LEFT + dx) - RIGHT; // from where the notes start to the edge of the picture
  const notes = wrap(
    `${grid.fixed ? 'The colour scale is fixed at 0 to 1.' : 'The colour scale follows the numbers on this map.'} Hatched squares have seeds that are not finished.${showBoundary ? ' Dashed line: w − threshold = 0.' : ''}`,
    Math.floor(room / CHAR),
  );
  const height = legendTop + 62 + notes.length * 14 + 12;

  // what each square looks like, so that the squares and their writing can be drawn in two layers
  const squares = grid.columns.flatMap((g, i) =>
    grid.rows.map((m, j) => {
      const cell = grid.at[i][j];
      const value = grid.values[j][i];
      const fill = value === null ? EMPTY : toColor(value);
      return { g, m, i, j, cell, state: cell ? stateOf(cell) : null, value, fill, ink: value === null ? FAINT : textOn(fill) };
    }),
  );

  const lines = showBoundary ? zeroContour(grid.margins) : [];
  const path = (line) => line.map(([gx, gy], k) => `${k === 0 ? 'M' : 'L'}${(LEFT + (gx + 0.5) * cw).toFixed(1)} ${(TOP + (ny - 1 - gy + 0.5) * ch).toFixed(1)}`).join(' ');
  const showBaseline = metric.baseline !== undefined && metric.baseline >= grid.domain[0] && metric.baseline <= grid.domain[1];

  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} width="100%" style={{ maxWidth: Math.max(width, MAX_WIDTH), display: 'block' }} role="group" aria-label={`Map of ${title}: killer gain across, partnership length up`} fontFamily={FONT}>
      <defs>
        <pattern id={`${id}-hatch`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="none" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="#0b0e14" strokeOpacity="0.45" strokeWidth="2.5" />
        </pattern>
        <linearGradient id={`${id}-scale`} x1="0" x2="1" y1="0" y2="0">
          {scaleStops(9).map((c, k, all) => (
            <stop key={k} offset={`${(k / (all.length - 1)) * 100}%`} stopColor={c} />
          ))}
        </linearGradient>
      </defs>
      <rect width={width} height={height} fill={PANEL} />

      <g transform={`translate(${dx} 0)`}>
        <text x={LEFT + gridW / 2} y={gridBottom + 44} textAnchor="middle" fill={INK} fontSize="13" fontWeight="600">
          How much a killer gains
        </text>
        <text x={LEFT + gridW / 2} y={gridBottom + 61} textAnchor="middle" fill={DIM} fontSize="11">
          share of the eaten player&apos;s mass that the killer gets
        </text>
        <text transform={`translate(16 ${TOP + gridH / 2}) rotate(-90)`} textAnchor="middle" fill={INK} fontSize="13" fontWeight="600">
          How long partnerships last
        </text>
        <text transform={`translate(32 ${TOP + gridH / 2}) rotate(-90)`} textAnchor="middle" fill={DIM} fontSize="11">
          mean seconds per player
        </text>

        {grid.columns.map((g, i) => (
          <text key={`x${i}`} x={x(i) + cw / 2} y={gridBottom + 19} textAnchor="middle" fill={INK} fontSize="12">
            {gainLabel(g)}
          </text>
        ))}
        {grid.rows.map((m, j) => (
          <text key={`y${j}`} x={LEFT - 10} y={y(j) + ch / 2 + 4} textAnchor="end" fill={INK} fontSize="12">
            {partnershipLabel(m)}
          </text>
        ))}

        {squares.map(({ g, m, i, j, cell, state, value, fill }) => {
          const px = x(i);
          const py = y(j);
          if (!cell) {
            return <rect key={`${i}-${j}`} x={px + 1} y={py + 1} width={cw - 2} height={ch - 2} fill="none" stroke={GRID} strokeDasharray="2 4" />;
          }
          const found = metricOf(cell, metric.id);
          const isSelected = selected === cell.cell;
          const isPinned = pinned === cell.cell;
          const label = `Killer gain ${gainLabel(g)}, partnerships ${partnershipLabel(m)}: ${hint(cell, metric, found)}`;
          return (
            <g
              key={`${i}-${j}`}
              role="button"
              tabIndex={0}
              aria-label={label}
              aria-pressed={isSelected}
              style={{ cursor: 'pointer', outline: 'none' }}
              onClick={() => onSelect(cell.cell)}
              onFocus={(e) => setFocused(e.currentTarget.matches(':focus-visible') ? cell.cell : null)}
              onBlur={() => setFocused((now) => (now === cell.cell ? null : now))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(cell.cell);
                }
              }}
            >
              <title>{label}</title>
              <rect x={px + 1} y={py + 1} width={cw - 2} height={ch - 2} rx="4" fill={fill} />
              {state !== 'complete' ? <rect x={px + 1} y={py + 1} width={cw - 2} height={ch - 2} rx="4" fill={`url(#${id}-hatch)`} /> : null}
              {state !== 'complete' ? <rect x={px + 3} y={py + 3} width={cw - 6} height={ch - 6} rx="3" fill="none" stroke={WARN} strokeWidth="1.5" strokeDasharray="5 3" /> : null}
              {isSelected || isPinned ? (
                <rect x={px + 2} y={py + 2} width={cw - 4} height={ch - 4} rx="3" fill="none" stroke={isSelected ? '#ffffff' : INK} strokeWidth={isSelected ? 3.5 : 2.5} strokeDasharray={isSelected ? '' : '1 5'} strokeLinecap="round" />
              ) : null}
              {focused === cell.cell ? <rect data-export="skip" x={px - 2} y={py - 2} width={cw + 4} height={ch + 4} rx="6" fill="none" stroke="#5b9dff" strokeWidth="3" pointerEvents="none" /> : null}
              {isPinned ? (
                <g>
                  <circle cx={px + 14} cy={py + 14} r="8.5" fill="#ffffff" />
                  <text x={px + 14} y={py + 18} textAnchor="middle" fill="#000000" fontSize="11" fontWeight="700">
                    P
                  </text>
                </g>
              ) : null}
            </g>
          );
        })}

        {lines.map((line, k) => (
          <g key={`b${k}`} pointerEvents="none">
            <path d={path(line)} fill="none" stroke="#000000" strokeWidth="6" strokeLinejoin="round" strokeLinecap="round" />
            <path d={path(line)} fill="none" stroke="#ffffff" strokeWidth="3" strokeDasharray="8 6" strokeLinejoin="round" strokeLinecap="round" />
          </g>
        ))}

        {/* the writing on the squares is above the boundary line, so that the line never covers a number */}
        <g aria-hidden="true" pointerEvents="none">
          {squares
            .filter((q) => q.cell)
            .map(({ i, j, cell, state, value, fill, ink }) => {
              const px = x(i);
              const py = y(j);
              return (
                <g key={`t${i}-${j}`}>
                  <text x={px + cw / 2} y={py + ch / 2 - (showBoundary ? 8 : 2)} textAnchor="middle" fill={ink} fontSize="18" fontWeight="700" {...halo(state, fill, showBoundary)}>
                    {state === 'empty' ? 'no data' : value === null ? '–' : measure(value, metric.scale)}
                  </text>
                  <text x={px + cw / 2} y={py + ch / 2 + (showBoundary ? 8 : 15)} textAnchor="middle" fill={ink} fontSize="11.5" {...halo(state, fill, showBoundary)}>
                    {`${cell.seeds}/${cell.progress.runs} seeds`}
                  </text>
                  {showBoundary ? (
                    <text x={px + cw / 2} y={py + ch / 2 + 23} textAnchor="middle" fill={ink} fontSize="10.5" {...halo(state, fill, showBoundary)}>
                      {`w − threshold ${signed(cell.margin)}`}
                    </text>
                  ) : null}
                  {state === 'incomplete' ? (
                    <text x={px + cw / 2} y={py + ch - 9} textAnchor="middle" fill={ink} fontSize="10" fontWeight="700" {...halo(state, fill, showBoundary)}>
                      INCOMPLETE
                    </text>
                  ) : null}
                </g>
              );
            })}
        </g>

        <g transform={`translate(${LEFT} ${legendTop})`}>
          <rect x="0" y="0" width={LEGEND_BAR} height="14" fill={`url(#${id}-scale)`} stroke={GRID} />
          {[grid.domain[0], (grid.domain[0] + grid.domain[1]) / 2, grid.domain[1]].map((v, k) => (
            <g key={k}>
              <line x1={at(v)} x2={at(v)} y1="14" y2="19" stroke={DIM} />
              <text x={at(v)} y="32" textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'} fill={INK} fontSize="11">
                {measure(v, grid.fixed)}
              </text>
            </g>
          ))}
          {showBaseline ? (
            <g>
              <line x1={at(metric.baseline)} x2={at(metric.baseline)} y1="-4" y2="18" stroke="#ffffff" strokeWidth="2" />
              <text x={at(metric.baseline)} y="-9" textAnchor="middle" fill={INK} fontSize="10.5">
                {`equal split ${metric.baseline}`}
              </text>
            </g>
          ) : null}
          <text x="0" y="52" fill={INK} fontSize="12" fontWeight="600">
            {`${title}: ${metric.unit}`}
          </text>
          {notes.map((line, k) => (
            <text key={k} x="0" y={69 + k * 14} fill={DIM} fontSize="10.5">
              {line}
            </text>
          ))}
        </g>
      </g>
    </svg>
  );
}
