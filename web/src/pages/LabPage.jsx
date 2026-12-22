import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorBox, Spinner } from '../components/Feedback.jsx';
import { useConfig } from '../config.jsx';
import { useDocumentTitle } from '../hooks.js';
import CellPanel from '../lab/CellPanel.jsx';
import ChartFrame from '../lab/ChartFrame.jsx';
import { count, fixed, seconds } from '../lab/format.js';
import Heatmap from '../lab/Heatmap.jsx';
import { useLabCell, useLabSweeps, useLiveSweep } from '../lab/hooks.js';
import { pollingFrom } from '../lab/live.js';
import { boundarySummary, defaultMetric, grid, mapRows, metricTitle, orderMetrics } from '../lab/model.js';

const whole = (text) => (/^\d+$/.test(text ?? '') ? Number(text) : null);

// The sweep to show when none is asked for: one that is being worked on, else the newest.
function defaultSweep(sweeps) {
  const running = sweeps.filter((s) => s.progress.running);
  const pool = running.length > 0 ? running : sweeps;
  return pool.reduce((best, s) => (s.id > best.id ? s : best), pool[0]).id;
}

export default function LabPage() {
  useDocumentTitle('Lab');
  const { config } = useConfig();
  const polling = useMemo(() => pollingFrom(config.lab?.dashboard), [config]);
  const sweeps = useLabSweeps(polling.sweepListMs);
  return (
    <div className="page page-wide lab">
      <div className="page-head">
        <h1>Lab</h1>
        <p className="lead">
          Results of the evolution experiment: the strategies&apos; shares and what the partnerships did as how much a killer gains and how long partnerships last were varied. This page only reads the results.
        </p>
      </div>
      <LabBody sweeps={sweeps} polling={polling} />
    </div>
  );
}

function LabBody({ sweeps, polling }) {
  const { data, error, loading, reload } = sweeps;
  if (!data && loading) return <Spinner label="Loading results…" />;
  if (!data) return <ErrorBox error={error} onRetry={reload} />;
  if (data.sweeps.length === 0) return <NothingYet exists={data.exists} />;
  return (
    <>
      {error ? (
        <ErrorBox error={error} onRetry={reload}>
          <span>The list of sweeps could not be refreshed. What is shown is the last answer.</span>
        </ErrorBox>
      ) : null}
      <Lab list={data.sweeps} polling={polling} />
    </>
  );
}

function NothingYet({ exists }) {
  return (
    <div className="card">
      <h2>No results yet</h2>
      <p>{exists ? 'The results database has no sweep in it.' : 'The server has no results database.'} A sweep is started from the command line, and this page shows it while it runs:</p>
      <pre className="lab-command">
        <code>npm run lab -- run smoke</code>
      </pre>
      <p className="muted small">The server reads the file that the environment variable LAB_DB_PATH names (data/lab.sqlite if it is not set) and never writes to it.</p>
    </div>
  );
}

function Lab({ list, polling }) {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (changes) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null || value === undefined || value === false) next.delete(key);
            else next.set(key, value === true ? '1' : String(value));
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const requested = whole(params.get('sweep'));
  const sweepId = list.some((s) => s.id === requested) ? requested : defaultSweep(list);
  const live = useLiveSweep(sweepId, polling);
  const { map } = live;

  const metrics = useMemo(() => (map ? orderMetrics(map.metrics, map.sweep) : []), [map]);
  const metric = metrics.find((m) => m.id === params.get('metric')) ?? (map ? defaultMetric(map.metrics, map.sweep) : null);
  const showBoundary = params.get('boundary') === '1';

  const cellCount = map ? map.cells.length : 0;
  const inRange = (n) => (n !== null && n < cellCount ? n : null);
  const selected = inRange(whole(params.get('cell')));
  const pinnedCell = inRange(whole(params.get('pin')));
  const selectedState = useLabCell(map ? sweepId : null, selected, live.version);
  const pinnedState = useLabCell(map ? sweepId : null, pinnedCell, live.version);

  const picture = useMemo(() => (map && metric ? grid(map.sweep, map.cells, metric) : null), [map, metric]);

  const panels = [];
  if (pinnedCell !== null) panels.push({ kind: 'pinned', cell: pinnedCell, state: pinnedState });
  if (selected !== null && selected !== pinnedCell) panels.push({ kind: 'selected', cell: selected, state: selectedState });

  const overview = map?.sweep ?? list.find((s) => s.id === sweepId);
  return (
    <>
      <div className="lab-bar">
        <label className="field field-inline">
          <span>Sweep</span>
          <select value={sweepId} onChange={(e) => set({ sweep: e.target.value, cell: null, pin: null })} aria-label="Sweep">
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                {`#${s.id} ${s.name} · ${s.progress.runsComplete} of ${s.progress.runs} runs complete${s.progress.running ? ' · running' : ''}`}
              </option>
            ))}
          </select>
        </label>
        <LiveStatus sweep={overview} progress={live.progress} error={live.error} computedAt={map?.computedAt} />
      </div>

      {!map && live.loading ? <Spinner label="Loading the sweep…" /> : null}
      {!map && !live.loading && live.error ? <ErrorBox error={live.error} onRetry={live.reload} /> : null}
      {map && live.error ? (
        <ErrorBox error={live.error}>
          <span>The numbers on screen are the last ones received. This page keeps trying.</span>
        </ErrorBox>
      ) : null}

      {map && metric && picture ? (
        <>
          <div className="lab-main">
            <div className="card lab-map">
              <div className="lab-controls">
                <div className="lab-segmented" role="group" aria-label="Measure shown by colour">
                  {metrics.map((m) => (
                    <button key={m.id} type="button" className="btn btn-small" aria-pressed={m.id === metric.id} title={`${m.label}: ${m.unit}`} onClick={() => set({ metric: m.id })}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <label className="lab-check">
                  <input type="checkbox" checked={showBoundary} onChange={(e) => set({ boundary: e.target.checked })} />
                  Predicted boundary: w − threshold = 0
                </label>
              </div>
              <ChartFrame
                title={metricTitle(metric, map.sweep)}
                caption={`${metric.unit}. Mean over finished seeds of generations ${map.sweep.window.start}–${map.sweep.generations - 1}, with the number of finished seeds out of those planned. Click a square for its detail.`}
                name={[map.sweep.name, metric.id, 'map']}
                rows={() => mapRows(map.sweep, map.cells, map.metrics)}
                wide
              >
                {(svgRef) => <Heatmap svgRef={svgRef} grid={picture} metric={metric} title={metricTitle(metric, map.sweep)} sweep={map.sweep} selected={selected} pinned={pinnedCell} showBoundary={showBoundary} onSelect={(cell) => set({ cell })} />}
              </ChartFrame>
              {showBoundary ? <BoundaryNote margins={picture.margins} /> : null}
            </div>
            <aside className="card lab-side" aria-label="About this sweep">
              <h2>This sweep</h2>
              <SweepFacts sweep={map.sweep} />
            </aside>
          </div>

          {panels.length === 0 ? (
            <EmptyState>Click a square on the map to see how that cell went. A cell can be pinned, to look at it beside another.</EmptyState>
          ) : (
            <div className={`lab-panels lab-panels-${panels.length}`}>
              {panels.map((panel) => (
                <CellPanel
                  key={`${panel.kind}:${panel.cell}`}
                  kind={panel.kind}
                  sweep={map.sweep}
                  state={panel.state}
                  pinned={panel.kind === 'pinned'}
                  onPin={() => set({ pin: panel.kind === 'pinned' ? null : panel.cell })}
                  onClose={() => set({ cell: null })}
                />
              ))}
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

function LiveStatus({ sweep, progress, error, computedAt }) {
  const p = progress ?? sweep.progress;
  const finished = p.runs > 0 && p.runsComplete === p.runs;
  const state = p.running ? 'running' : finished ? 'finished' : 'idle';
  const fraction = p.generationsPlanned > 0 ? p.generations / p.generationsPlanned : 0;
  const title = { running: 'Running', finished: 'Finished', idle: 'Not running' }[state];
  return (
    <div className="lab-status" data-state={state}>
      <div className="lab-status-line">
        <span className={`lab-dot lab-dot-${state}`} aria-hidden="true" />
        <strong>{title}</strong>
        <span>
          {count(p.generations)} of {count(p.generationsPlanned)} generations stored ({(100 * fraction).toFixed(1)}%)
        </span>
        <span>
          {count(p.runsComplete)} of {count(p.runs)} runs complete
        </span>
        {state === 'running' && p.rate ? <span>{fixed(p.rate, 2)} generations/s</span> : null}
        {state === 'running' && p.etaSeconds ? <span>about {seconds(p.etaSeconds)} left</span> : null}
        {state === 'running' && p.workers ? <span>{p.workers} workers</span> : null}
        {state === 'running' && computedAt ? <span title="While a sweep is being worked on, the server does not work out the map and the charts again at every request, so what is shown can be a few seconds behind">figures as of {new Date(computedAt).toLocaleTimeString()}</span> : null}
        {state === 'idle' && p.heartbeatMs ? <span>last activity {new Date(p.heartbeatMs).toLocaleString()}</span> : null}
        {p.runsError > 0 ? <span className="lab-warn">{count(p.runsError)} runs stopped with an error</span> : null}
        {error ? <span className="lab-warn">connection lost, retrying</span> : null}
      </div>
      <div className="lab-track" role="progressbar" aria-label="Generations stored" aria-valuemin={0} aria-valuemax={p.generationsPlanned} aria-valuenow={p.generations}>
        <div className="lab-track-fill" style={{ width: `${Math.min(100, fraction * 100)}%` }} />
      </div>
    </div>
  );
}

function BoundaryNote({ margins }) {
  const known = margins.flat().filter((m) => m !== null && Number.isFinite(m)).length;
  const text = {
    none: 'No cell has a value for w − threshold yet, so no line can be drawn.',
    above: `w − threshold is above zero in each of the ${known} cells that have a value; no line is drawn.`,
    below: `w − threshold is below zero in each of the ${known} cells that have a value; no line is drawn.`,
    crosses: 'The dashed line is where w − threshold crosses zero, interpolated between the centres of neighbouring cells. It is drawn only where all four cells around a point have a value.',
  }[boundarySummary(margins)];
  return <p className="muted small lab-note">{text}</p>;
}

function SweepFacts({ sweep }) {
  const rows = [
    ['Sweep', `#${sweep.id} ${sweep.name}${sweep.preset && sweep.preset !== sweep.name ? ` (${sweep.preset})` : ''}`],
    ['Started', new Date(sweep.createdMs).toLocaleString()],
    ['Seeds per cell', count(sweep.seeds)],
    ['Generations per run', `${count(sweep.generations)} × ${sweep.generationSeconds} s`],
    ['Population', count(sweep.population)],
    ['Counted by the map', `generations ${sweep.window.start}–${sweep.generations - 1} (${sweep.window.generations})`],
    ['Gift', `benefit ${sweep.gift.benefit}, cost ${sweep.gift.cost}`],
    ['Code', `${String(sweep.gitCommit).slice(0, 10)}${sweep.gitDirty ? ' + uncommitted changes' : ''}`],
    ['Configuration', String(sweep.configHash).slice(0, 12)],
  ];
  return (
    <dl className="lab-facts lab-facts-stack">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
