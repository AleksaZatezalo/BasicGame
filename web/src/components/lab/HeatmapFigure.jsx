import { memo, useMemo } from 'react';
import { heatmapScene } from '../../lab/heatmap.js';
import { fileName, heatmapCsv, heatmapTable } from '../../lab/model.js';
import ChartFrame from './ChartFrame.jsx';

// The grid: one cell for each setting of the two controls, coloured by the metric on show.
function HeatmapFigure({ summary, metric, showBoundary, opened, onOpen, busy }) {
  const { scene } = useMemo(() => heatmapScene({ summary, metric, showBoundary, opened }), [summary, metric, showBoundary, opened]);
  return (
    <ChartFrame
      scene={scene}
      onHit={onOpen}
      busy={busy}
      fileBase={fileName('heatmap', summary.sweep.name, metric)}
      csv={() => heatmapCsv(summary)}
      csvLabel="CSV (all metrics)"
      table={() => heatmapTable(summary, metric)}
    />
  );
}

export default memo(HeatmapFigure);
