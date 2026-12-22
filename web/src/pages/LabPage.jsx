import { useCallback, useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { EmptyState, ErrorBox, Spinner } from '../components/Feedback.jsx';
import CellPanel from '../components/lab/CellPanel.jsx';
import HeatmapFigure from '../components/lab/HeatmapFigure.jsx';
import RunDetails from '../components/lab/RunDetails.jsx';
import { ProgressPanel, SweepPicker } from '../components/lab/SweepBar.jsx';
import { useRefreshToken, useRemote, useSweepList } from '../components/lab/hooks.js';
import { useDocumentTitle } from '../hooks.js';
import { chooseMetric, closeCell, existingCells, labSearch, openCell, pickSweep, readLabState, sweepRef } from '../lab/model.js';

const LETTERS = 'ABCDEFGH';

function Nothing({ problem }) {
  return (
    <div className="card lab-empty">
      <h2>No results to show yet</h2>
      {problem ? <p>{problem}</p> : null}
      <p>
        The results come from sweeps run on the command line, kept in a file of their own that this page reads. To make some, run the smallest sweep, which is enough to see this page at work:
      </p>
      <pre className="command">npm run lab -- sweep --preset smoke</pre>
      <p className="muted">
        This page follows a sweep while it runs, and picks up the first results as soon as a run has finished. The server reads the file named by <code>LAB_DB_PATH</code>, or <code>data/lab.db</code>.
      </p>
    </div>
  );
}

function SweepView({ sweep, list, state, go }) {
  const ref = sweepRef(sweep);
  const progress = sweep.progress;
  const live = list.data.live;

  // The grid is fetched again when a run finishes, which is when a headline number can change.
  const summary = useRemote((signal) => api.lab.sweep(ref, { signal }), ref, progress.runsDone);
  const data = summary.data;
  const refreshToken = useRefreshToken(ref, progress, live);

  const metric = chooseMetric(data, state.metric);
  const opened = useMemo(() => (data ? existingCells(data, state.cells) : []), [data, state.cells]);
  const change = useCallback((patch) => go({ sweep: ref, metric, cells: opened, boundary: state.boundary, ...patch }), [go, ref, metric, opened, state.boundary]);
  const onOpen = useCallback((key) => change({ cells: openCell(opened, key) }), [change, opened]);

  return (
    <>
      <ProgressPanel progress={progress} updatedAt={list.updatedAt} error={list.error} />

      {summary.error ? <ErrorBox error={summary.error} onRetry={summary.reload} /> : null}
      {!data && !summary.error ? (
        <div className="card">
          <Spinner label="Reading the sweep…" />
        </div>
      ) : null}

      {data ? (
        <>
          <section className="card lab-grid" aria-label="The grid">
            <div className="lab-controls">
              <div className="lab-metrics" role="group" aria-label="What the colour shows">
                <span className="lab-controls-label">Colour shows</span>
                {Object.entries(data.metrics).map(([id, info]) => (
                  <button key={id} type="button" className="btn btn-small" aria-pressed={id === metric} onClick={() => change({ metric: id })}>
                    {info.label}
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn-small" aria-pressed={state.boundary} onClick={() => change({ boundary: !state.boundary })}>
                Predicted boundary
              </button>
            </div>
            <HeatmapFigure summary={data} metric={metric} showBoundary={state.boundary} opened={opened} onOpen={onOpen} busy={summary.busy} />
            <p className="muted small">
              Click a cell to open it below. Open a second one to see the two side by side; unpin one to close it.
              {summary.busy ? ' Updating…' : ''}
            </p>
          </section>

          {opened.length ? (
            <div className={`cell-panels cell-panels-${opened.length}`}>
              {opened.map((key, i) => (
                <CellPanel
                  key={key}
                  sweepName={sweep.name}
                  sweepRef={ref}
                  cellKey={key}
                  letter={LETTERS[i]}
                  refreshToken={refreshToken}
                  onClose={() => change({ cells: closeCell(opened, key) })}
                />
              ))}
            </div>
          ) : null}

          <RunDetails sweep={data.sweep} />
        </>
      ) : null}
    </>
  );
}

export default function LabPage() {
  useDocumentTitle('Lab');
  const location = useLocation();
  const navigate = useNavigate();
  const state = useMemo(() => readLabState(new URLSearchParams(location.search)), [location.search]);
  const list = useSweepList();
  const go = useCallback((next) => navigate({ search: labSearch(next) }, { replace: true }), [navigate]);

  const available = list.data?.available ? list.data.sweeps : null;
  const sweep = available ? pickSweep(available, state.sweep) : null;

  // Without a sweep in the address the newest is shown; it is written there, so that a newer one starting does not change the page under the reader.
  const pinned = sweep && !state.sweep ? sweepRef(sweep) : null;
  useEffect(() => {
    if (pinned !== null) go({ ...state, sweep: pinned });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinned, go]);

  return (
    <div className="page page-wide lab">
      <div className="page-head">
        <h1>Lab</h1>
        <p className="lead">
          An experiment on the evolution of reciprocity. Each cell of the grid is one setting of two controls: how much a killer gains from what it eats, and how long a partnership lasts. Four strategies compete in a population for many generations, over many seeds, and the colour is what was measured.
        </p>
      </div>

      {!list.data && !list.error ? <Spinner label="Reading the results…" /> : null}
      {list.error && !list.data ? <ErrorBox error={list.error} onRetry={list.reload} /> : null}
      {list.error && list.data ? <ErrorBox error={list.error} onRetry={list.reload}>The results shown may be out of date.</ErrorBox> : null}

      {list.data && !available ? <Nothing problem={list.data.problem} /> : null}
      {available && available.length === 0 ? <Nothing /> : null}

      {available && available.length > 0 ? (
        <>
          <div className="lab-toolbar">
            <SweepPicker sweeps={available} selected={sweep} missing={state.sweep} onPick={(ref) => go({ sweep: ref, metric: state.metric, cells: [], boundary: state.boundary })} />
          </div>
          {sweep ? (
            <SweepView key={sweep.id} sweep={sweep} list={list} state={state} go={go} />
          ) : (
            <EmptyState>
              There is no sweep called “{state.sweep}” in the results. Choose one from the list.
            </EmptyState>
          )}
        </>
      ) : null}
    </div>
  );
}
