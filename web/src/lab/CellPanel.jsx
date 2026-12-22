import { useMemo } from 'react';
import { EmptyState, ErrorBox, Spinner } from '../components/Feedback.jsx';
import ChartFrame from './ChartFrame.jsx';
import { count, fixed, gainLabel, mass, partnershipLabel, seconds, signed, withInterval } from './format.js';
import Legend from './Legend.jsx';
import LineBandChart from './LineBandChart.jsx';
import { barRows, seriesRows } from './model.js';
import { CAUSE_STYLE, INCOME_STYLE, strategyStyle } from './palette.js';
import StackedBars from './StackedBars.jsx';
import { DIM, FAINT } from './theme.js';

const INCOME_ORDER = ['food', 'gift', 'own', 'kill'];

function Facts({ d }) {
  const p = d.partnerships;
  const configured = d.configured.meanPartnership;
  return (
    <dl className="lab-facts">
      <div>
        <dt>w, the probability that a partnership continues to another exchange</dt>
        <dd>{withInterval(d.w.value, d.w.lo, d.w.hi)}</dd>
      </div>
      <div>
        <dt>Mean mass of partners at an exchange</dt>
        <dd>{mass(d.meanMass)}</dd>
      </div>
      <div>
        <dt>Threshold</dt>
        <dd>{fixed(d.threshold, 3)}</dd>
      </div>
      <div>
        <dt>w − threshold</dt>
        <dd>{signed(d.margin, 3)}</dd>
      </div>
      <div>
        <dt>Partnerships</dt>
        <dd>{count(p.total)}</dd>
      </div>
      <div>
        <dt>Mean partnership duration</dt>
        <dd>{seconds(p.meanSeconds)}</dd>
      </div>
      <div>
        <dt>Exchanges per partnership</dt>
        <dd>{fixed(p.meanExchanges, 1)}</dd>
      </div>
      <div>
        <dt>Time between a player&apos;s separations</dt>
        <dd>
          {seconds(p.measuredMeanBetweenSeparations)} measured, {configured === null ? 'never' : seconds(configured)} configured
        </dd>
      </div>
    </dl>
  );
}

function Seeds({ d }) {
  return (
    <details className="lab-details">
      <summary>
        Seeds ({d.runStatus.length}): {d.seeds} finished
      </summary>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Seed</th>
              <th className="num">Generations stored</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {d.runStatus.map((r) => (
              <tr key={r.seed}>
                <td>{r.seed}</td>
                <td className="num">{`${r.done} of ${d.generations}`}</td>
                <td>{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Charts({ sweep, d }) {
  const base = [sweep.name, `cell-${d.cell}`, `gain-${d.killerGain}`, `partnership-${d.meanPartnership === null ? 'never' : d.meanPartnership}`];
  const span = { from: d.window.start, to: d.generations - 1, label: `generations the map uses (${d.window.start}–${d.generations - 1})` };

  const shares = useMemo(
    () => d.sharesOver.map((s, i) => ({ key: s.strategy, label: s.strategy, ...strategyStyle(s.strategy, i), mean: s.mean, lo: s.lo, hi: s.hi, n: s.n, runs: s.runs })),
    [d],
  );
  const lengths = useMemo(
    () => [
      { key: 'between', label: 'between separations', color: '#56b4e9', dash: '', ...d.secondsBetweenSeparationsOver },
      { key: 'duration', label: 'partnership duration', color: '#e69f00', dash: '7 4', ...d.partnershipSecondsOver },
    ],
    [d],
  );
  const giftShare = useMemo(() => [{ key: 'gift', label: 'gifts', color: INCOME_STYLE.gift.color, dash: '', ...d.giftIncomeShareOver }], [d]);

  const endedBars = useMemo(() => {
    const ended = d.partnerships.ended;
    return [
      {
        label: `${count(d.partnerships.total)} partnerships`,
        segments: Object.keys(ended).map((cause) => ({ key: cause, label: CAUSE_STYLE[cause]?.label ?? cause, value: ended[cause], color: CAUSE_STYLE[cause]?.color ?? FAINT })),
      },
    ];
  }, [d]);

  const incomeBars = useMemo(
    () =>
      d.income.map((row) => ({
        label: row.strategy,
        segments: INCOME_ORDER.map((key) => ({ key, label: INCOME_STYLE[key].label, value: row[key], color: INCOME_STYLE[key].color })),
      })),
    [d],
  );

  const configured = d.configured.meanPartnership;
  const refs =
    configured === null
      ? []
      : [
          { y: configured, label: `configured ${seconds(configured)}`, color: '#ffffff', dash: '8 4' },
          { y: d.configured.pairSeparation, label: `pair ${seconds(d.configured.pairSeparation)}`, color: DIM, dash: '3 4' },
        ];

  return (
    <div className="lab-charts">
      <ChartFrame
        title="Strategy shares over generations"
        caption="Share of the population. Thick line: mean over seeds. Band: 95% bootstrap interval across seeds. Faint lines: each seed."
        name={[...base, 'shares']}
        rows={() => seriesRows('generation', shares)}
        wide
      >
        {(svgRef) => (
          <LineBandChart
            svgRef={svgRef}
            series={shares}
            xLabel="Generation"
            yLabel="Share of the population (0–1)"
            yDomain={[0, 1]}
            yFormat={(v) => v.toFixed(2)}
            refLines={[{ y: d.baseline, label: `equal split ${d.baseline}`, color: FAINT }]}
            span={span}
            width={940}
            height={340}
          />
        )}
      </ChartFrame>

      <ChartFrame
        title="How partnerships ended"
        caption="Share of all partnerships stored for this cell, by the way they ended. A third party is a player that was not the partner."
        name={[...base, 'endings']}
        rows={() => barRows(endedBars)}
        legend={<Legend items={endedBars[0].segments} />}
      >
        {(svgRef) => <StackedBars svgRef={svgRef} bars={endedBars} horizontal valueLabel="Share of partnerships (%)" height={150} format={(v) => count(v)} />}
      </ChartFrame>

      <ChartFrame
        title="Measured partnership length against the configured value"
        caption={
          configured === null
            ? 'Partnerships in this cell never end by separation. Seconds.'
            : `Seconds. Configured: each player separates after ${seconds(configured)} on average, so a pair separates after about ${seconds(d.configured.pairSeparation)}.`
        }
        name={[...base, 'length']}
        rows={() => seriesRows('generation', lengths)}
        legend={<Legend items={lengths} />}
      >
        {(svgRef) => (
          <LineBandChart
            svgRef={svgRef}
            series={lengths}
            xLabel="Generation"
            yLabel="Seconds"
            yFormat={(v) => String(Math.round(v * 10) / 10)}
            refLines={refs}
            endLabels={false}
            rightMargin={120}
          />
        )}
      </ChartFrame>

      <ChartFrame
        title="Gift income and foraging income"
        caption={`Mass gained per player per generation, by where it came from, over generations ${d.window.start}–${d.generations - 1} (the ones the map uses).`}
        name={[...base, 'income']}
        rows={() => barRows(incomeBars)}
        legend={<Legend items={INCOME_ORDER.map((key) => ({ key, ...INCOME_STYLE[key] }))} />}
      >
        {(svgRef) => <StackedBars svgRef={svgRef} bars={incomeBars} valueLabel="Mass per player per generation" format={(v) => mass(v)} />}
      </ChartFrame>

      <ChartFrame
        title="Gift income as a share of all income"
        caption="Share of all mass gained (foraging, gifts, own pellets, eating players) that came from gifts. Mean over seeds, with the 95% interval."
        name={[...base, 'gift-share']}
        rows={() => seriesRows('generation', giftShare)}
      >
        {(svgRef) => <LineBandChart svgRef={svgRef} series={giftShare} xLabel="Generation" yLabel="Share of income (0–1)" yDomain={[0, 1]} yFormat={(v) => v.toFixed(2)} span={span} />}
      </ChartFrame>
    </div>
  );
}

/**
 * One cell: what was measured in it, and four views of how it went. `state` is what useLabCell returns. The numbers
 * that are on screen stay there while they are fetched again.
 */
export default function CellPanel({ sweep, state, pinned, onPin, onClose, kind }) {
  const { data: d, error, loading, reload } = state;
  if (!d && loading) {
    return (
      <section className="lab-panel" aria-busy="true">
        <Spinner label="Loading the cell…" />
      </section>
    );
  }
  if (!d) {
    return (
      <section className="lab-panel">
        {error ? <ErrorBox error={error} onRetry={reload} /> : null}
        <div className="row">
          <button type="button" className="btn btn-small" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    );
  }

  const none = d.progress.generations === 0;
  return (
    <section className="lab-panel" aria-label={`Cell: killer gain ${gainLabel(d.killerGain)}, partnerships ${partnershipLabel(d.meanPartnership)}`}>
      <header className="lab-panel-head">
        <div>
          <h3>
            Killer gain {gainLabel(d.killerGain)} · partnerships {d.meanPartnership === null ? 'never end' : `last ${seconds(d.meanPartnership)} on average`}
            {kind === 'pinned' ? <span className="badge lab-badge">Pinned</span> : null}
          </h3>
          <p className="muted small">
            {d.seeds} of {d.progress.runs} seeds finished{d.complete ? '' : ' · incomplete'} · {count(d.progress.generations)} of {count(d.progress.planned)} generations stored
            {loading ? ' · updating…' : ''}
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-small" aria-pressed={pinned} onClick={onPin}>
            {pinned ? 'Unpin' : 'Pin to compare'}
          </button>
          {pinned ? null : (
            <button type="button" className="btn btn-small" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </header>
      {error ? <ErrorBox error={error} onRetry={reload} /> : null}
      {none ? (
        <EmptyState>No generations have been stored for this cell yet.</EmptyState>
      ) : (
        <>
          <Facts d={d} />
          <p className="muted small lab-note">
            w and the mean partner mass are pooled over every generation stored for this cell, from every seed, including seeds that have not finished. The shares, rates and fitness on the map use only finished seeds,
            over generations {d.window.start}–{d.generations - 1}.
          </p>
          <Charts sweep={sweep} d={d} />
          <Seeds d={d} />
        </>
      )}
    </section>
  );
}
