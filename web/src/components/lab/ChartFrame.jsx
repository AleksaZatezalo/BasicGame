import { useState } from 'react';
import { downloadCsv, downloadPng, downloadSvg } from './export.js';
import DataTable from './DataTable.jsx';
import SceneSvg from './SceneSvg.jsx';

// A chart with its heading, its buttons to save it as SVG, PNG or CSV, and its numbers as a table. `fileBase` names the files.
export default function ChartFrame({ scene, onHit, csv, table, fileBase, busy = false, csvLabel = 'CSV' }) {
  // `csv` and `table` are functions, so that nothing is built until it is wanted
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState(null);

  async function save(action) {
    setProblem(null);
    setSaving(true);
    try {
      await action();
    } catch (error) {
      setProblem(error?.message || 'The file could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  const { title, subtitle } = scene.heading;
  return (
    <figure className="chart" aria-busy={busy}>
      <div className="chart-head">
        <div className="chart-title">
          <h3>{title}</h3>
          {subtitle ? <p className="muted small">{subtitle}</p> : null}
        </div>
        <div className="chart-actions" role="group" aria-label={`Save: ${title}`}>
          <button type="button" className="btn btn-small" disabled={saving} onClick={() => save(() => downloadSvg(scene, fileBase))}>
            SVG
          </button>
          <button type="button" className="btn btn-small" disabled={saving} onClick={() => save(() => downloadPng(scene, fileBase))}>
            PNG
          </button>
          {csv ? (
            <button type="button" className="btn btn-small" disabled={saving} onClick={() => save(() => downloadCsv(csv(), fileBase))}>
              {csvLabel}
            </button>
          ) : null}
        </div>
      </div>
      <div className="chart-body">
        <SceneSvg scene={scene} onHit={onHit} />
      </div>
      {problem ? (
        <p className="alert alert-error" role="alert">
          {problem}
        </p>
      ) : null}
      {table ? <DataTable build={table} /> : null}
    </figure>
  );
}
