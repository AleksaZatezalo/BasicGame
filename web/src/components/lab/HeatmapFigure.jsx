import { memo, useMemo } from 'react';
import { heatmapScene } from '../../lab/heatmap.js';
import { SHARES_VIEW, fileName, heatmapCsv, heatmapTable, sharesGridTable } from '../../lab/model.js';
import ChartFrame from './ChartFrame.jsx';

// The grid: one cell for each setting of the two controls, coloured by the metric on show, or cut into a band for each strategy.
function HeatmapFigure({ summary, metric, view, showBoundary, opened, onOpen, busy }) {
  const shares = view === SHARES_VIEW;
  const { scene } = useMemo(() => heatmapScene({ summary, metric, view, showBoundary, opened }), [summary, metric, view, showBoundary, opened]);
  return (
    <ChartFrame
      scene={scene}
      onHit={onOpen}
      busy={busy}
      fileBase={fileName('heatmap', summary.sweep.name, shares ? 'shares' : metric)}
      csv={() => heatmapCsv(summary)}
      csvLabel="CSV (all metrics and shares)"
      table={() => (shares ? sharesGridTable(summary) : heatmapTable(summary, metric))}
    />
  );
}

export default memo(HeatmapFigure);
