import { memo, useMemo } from 'react';
import { api } from '../../api.js';
import { formatInt } from '../../format.js';
import { endingsScene, giftShareScene, incomeScene, lengthScene, sharesScene } from '../../lab/charts.js';
import {
  describeSeeds,
  endingsTable,
  endingsCsv,
  fileName,
  formatCell,
  giftShareCsv,
  giftShareTable,
  hasHistory,
  incomeCsv,
  incomeTable,
  intervalClause,
  intervalKinds,
  intervalName,
  lengthCsv,
  lengthTable,
  parseCellKey,
  sharesCsv,
  sharesTable,
  theoryRows,
} from '../../lab/model.js';
import { formatSeconds } from '../../lab/scale.js';
import { EmptyState, ErrorBox, Spinner } from '../Feedback.jsx';
import ChartFrame from './ChartFrame.jsx';
import { useRemote } from './hooks.js';

// One cell of the grid in detail: how the shares of the strategies moved, how partnerships ended, how long they lasted against
// how long they were set to, where the mass came from, and the numbers the prediction uses.

function TheoryTable({ detail }) {
  const rows = theoryRows(detail);
  if (!rows.length) return null;
  const t = detail.theory;
  const kinds = intervalKinds(rows);
  const heading = kinds.size === 1 ? intervalName([...kinds][0], detail.stats) : 'Interval';
  return (
    <figure className="chart">
      <div className="chart-head">
        <div className="chart-title">
          <h3>What the prediction uses</h3>
          <p className="muted small">
            The model compares w with its threshold, and predicts cooperation where w is at least that. These are this cell&apos;s numbers, from the seeds that have finished.
          </p>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table theory-table">
          <thead>
            <tr>
              <th scope="col">Quantity</th>
              <th scope="col" className="num">
                Value
              </th>
              <th scope="col" className="num">
                {heading}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <th scope="row">
                  <span className="theory-name">{r.name}</span> <span className="muted theory-symbol">{r.symbol}</span>
                  <span className="theory-meaning">{r.meaning}</span>
                </th>
                <td className="num">{formatCell(r.value, r)}</td>
                <td className="num">{r.lo === null || r.hi === null ? '–' : `${formatCell(r.lo, r)} to ${formatCell(r.hi, r)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Counted from {formatInt(t.partnerships)} partnerships with no BETRAYER in them: {formatInt(t.continuations)} exchanges that another followed and {formatInt(t.endings)} partnerships that ended.
      </p>
    </figure>
  );
}

function Charts({ detail, sweepName, cell, busy }) {
  const base = (what) => fileName(what, sweepName, `gain-${cell.killerGain}`, `length-${cell.meanPartnership}`);
  const scenes = useMemo(
    () => ({
      shares: sharesScene({ detail }),
      endings: endingsScene({ detail }),
      length: lengthScene({ detail }),
      income: incomeScene({ detail }),
      gifts: giftShareScene({ detail }),
    }),
    [detail],
  );
  // the numbers of the tables are from the seeds that have finished; each chart's own subtitle says what its band is
  const kinds = intervalKinds([detail.length.measured, detail.length.measuredWithoutBetrayer, detail.length.measuredFromSeparation, detail.theory?.w, detail.theory?.margin]);
  const intervals = intervalClause(kinds, detail.stats);
  return (
    <div className="cell-charts">
      <p className="muted small cell-seeds">
        {describeSeeds(detail)}. The headline numbers use the seeds that have finished; the lines also show the ones still running, as far as they have got.
        {intervals ? ` Where a number below has an interval, it is ${intervals}.` : ''}
      </p>
      <ChartFrame scene={scenes.shares} fileBase={base('shares')} csv={() => sharesCsv(detail)} table={() => sharesTable(detail)} busy={busy} />
      <ChartFrame scene={scenes.endings} fileBase={base('endings')} csv={() => endingsCsv(detail)} table={() => endingsTable(detail)} busy={busy} />
      <ChartFrame scene={scenes.length} fileBase={base('length')} csv={() => lengthCsv(detail)} table={() => lengthTable(detail)} busy={busy} />
      <ChartFrame scene={scenes.income} fileBase={base('income')} csv={() => incomeCsv(detail)} table={() => incomeTable(detail)} busy={busy} />
      <ChartFrame scene={scenes.gifts} fileBase={base('gift-share')} csv={() => giftShareCsv(detail)} table={() => giftShareTable(detail)} busy={busy} />
      <TheoryTable detail={detail} />
    </div>
  );
}

function CellPanel({ sweepName, sweepRef, cellKey, letter, refreshToken, onClose }) {
  const cell = useMemo(() => parseCellKey(cellKey), [cellKey]);
  const { data: detail, error, busy, reload } = useRemote(
    (signal) => api.lab.cell(sweepRef, cell.killerGain, cell.meanPartnership, { signal }),
    `${sweepRef}|${cellKey}`,
    refreshToken,
  );
  const heading = `Killer gain ${cell.killerGain}, partnerships last ${formatSeconds(cell.meanPartnership)}`;
  const titleId = `cell-${letter}-title`;

  return (
    <section className="card cell-panel" aria-labelledby={titleId}>
      <header className="cell-head">
        <h2 id={titleId}>
          <span className="cell-letter" aria-hidden="true">
            {letter}
          </span>
          {heading}
        </h2>
        <div className="row">
          {busy && detail ? <span className="muted small">Updating…</span> : null}
          <button type="button" className="btn btn-small" onClick={onClose} aria-label={`Unpin ${letter}: ${heading}`}>
            Unpin
          </button>
        </div>
      </header>
      {error ? <ErrorBox error={error} onRetry={reload} /> : null}
      {!detail && !error ? <Spinner label="Loading this cell…" /> : null}
      {detail && !hasHistory(detail) ? (
        <EmptyState>No generation of this cell has been stored yet, so there is nothing to draw. {describeSeeds(detail)}.</EmptyState>
      ) : null}
      {detail && hasHistory(detail) ? <Charts detail={detail} sweepName={sweepName} cell={cell} busy={busy} /> : null}
    </section>
  );
}

export default memo(CellPanel);
