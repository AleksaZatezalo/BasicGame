import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useConfig } from '../config.jsx';
import { playerStyle } from '../colors.js';
import { EmptyState, ErrorBox, Spinner, errorMessage } from '../components/Feedback.jsx';
import RequireLogin from '../components/RequireLogin.jsx';
import { BotTag } from '../components/Tags.jsx';
import { formatAge, formatInt, formatMass } from '../format.js';
import { useDocumentTitle, useLiveDashboard, useNow } from '../hooks.js';

const WINDOWS = [
  { value: '5m', label: 'Last 5 minutes' },
  { value: '15m', label: 'Last 15 minutes' },
  { value: '1h', label: 'Last hour' },
];

// A strategy is ranked once its blobs have lived this many seconds in the window: a few seconds
// of one lucky blob says nothing.
const MIN_SAMPLE_SECONDS = 60;

const LIVE_LABEL = {
  live: 'Live · updates every second',
  updating: 'Updating…',
  connecting: 'Connecting…',
  lost: 'Connection lost, retrying…',
};

const plural = (n, one, many = `${one}s`) => `${formatInt(n)} ${n === 1 ? one : many}`;

const colorOf = (key) => {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 33) + key.charCodeAt(i)) | 0;
  return playerStyle(h).fill;
};

// Kills per death. A strategy that has killed and not died has an infinite ratio, which sorts first.
const ratio = (r) => (r.deaths > 0 ? r.kills / r.deaths : r.kills > 0 ? Infinity : null);
const formatRatio = (r) => {
  const v = ratio(r);
  return v === null ? '–' : v === Infinity ? '∞' : v.toFixed(1);
};

const COLUMNS = [
  { id: 'name', label: 'Strategy', value: (r) => r.name.toLowerCase(), first: 'asc' },
  { id: 'avgMass', label: 'Avg mass', hint: 'Mass of its blobs, averaged over every second each was alive in the window. The ranking.', value: (r) => r.avgMass, num: true },
  { id: 'alive', label: 'Alive', hint: 'Blobs of this strategy in the arena now', value: (r) => r.alive, num: true },
  { id: 'massNow', label: 'Mass now', hint: 'Average mass of its blobs right now', value: (r) => r.massNow, num: true },
  { id: 'avgLife', label: 'Avg life', hint: 'How long a blob lasted before it was eaten', value: (r) => r.avgLife, num: true },
  { id: 'kills', label: 'Kills', hint: 'Blobs this strategy ate in the window', value: (r) => r.kills, num: true },
  { id: 'deaths', label: 'Deaths', hint: 'Blobs of this strategy that were eaten in the window', value: (r) => r.deaths, num: true },
  { id: 'kd', label: 'K/D', hint: 'Kills per death', value: ratio, num: true },
  { id: 'peak', label: 'Peak', hint: 'The most mass one of its blobs had in the window', value: (r) => r.peak, num: true },
];

function sortRows(rows, { id, dir }) {
  const column = COLUMNS.find((c) => c.id === id) ?? COLUMNS[1];
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = column.value(a);
    const y = column.value(b);
    if (x == null && y == null) return a.name.localeCompare(b.name);
    if (x == null) return 1; // no figure sorts last, whichever way round
    if (y == null) return -1;
    if (x < y) return -sign;
    if (x > y) return sign;
    return (b.avgMass ?? -1) - (a.avgMass ?? -1) || a.name.localeCompare(b.name);
  });
}

export default function DashboardPage() {
  useDocumentTitle('Dashboard');
  return (
    <div className="page page-wide">
      <RequireLogin message="The dashboard is for the arena's admin.">
        <AdminOnly>
          <Dashboard />
        </AdminOnly>
      </RequireLogin>
    </div>
  );
}

function AdminOnly({ children }) {
  const { account } = useAuth();
  if (account?.isAdmin) return children;
  return (
    <div className="card prompt">
      <h1>Admins only</h1>
      <p>The dashboard and the bot controls are for the arena&apos;s admin, who is the first account that was registered on this server.</p>
      <Link className="btn btn-primary" to="/">
        Back to the arena
      </Link>
    </div>
  );
}

function Dashboard() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('window');
  const timeWindow = WINDOWS.some((w) => w.value === requested) ? requested : '15m';
  const { data, error, updatedAt, refresh } = useLiveDashboard(timeWindow);
  const [sort, setSort] = useState({ id: 'avgMass', dir: 'desc' });
  const [busy, setBusy] = useState(false);
  const [botError, setBotError] = useState(null);
  const now = useNow(1000);

  const rows = data?.rows;
  // The rank is by average mass whatever the table is sorted by, and only for strategies with enough data.
  const ranked = useMemo(
    () => (rows ?? []).filter((r) => r.avgMass != null && r.sampleSeconds >= MIN_SAMPLE_SECONDS).sort((a, b) => b.avgMass - a.avgMass),
    [rows],
  );
  const rankOf = useMemo(() => new Map(ranked.map((r, i) => [r.key, i + 1])), [ranked]);
  const sorted = useMemo(() => sortRows(rows ?? [], sort), [rows, sort]);
  const maxAverage = Math.max(1, ...(rows ?? []).map((r) => r.avgMass ?? 0));

  const connection = error ? 'lost' : !data ? 'connecting' : now - updatedAt < 3500 ? 'live' : 'updating';

  function sortBy(column) {
    setSort((s) => (s.id === column.id ? { id: s.id, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { id: column.id, dir: column.first ?? 'desc' }));
  }

  async function changeBots(action) {
    setBusy(true);
    setBotError(null);
    try {
      await action();
      refresh();
    } catch (err) {
      setBotError(err);
    } finally {
      setBusy(false);
    }
  }
  const setCount = (slug, count) => changeBots(() => api.setBotCount(slug, count));
  const clearBots = () => changeBots(() => api.setBotMix({}));

  return (
    <>
      <div className="dash-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">How each strategy is doing in the arena right now. The ranking is by average mass.</p>
        </div>
        <div className="dash-controls">
          <span className={connection === 'live' ? 'live live-on' : 'live live-off'}>
            <span className="live-dot" aria-hidden="true" />
            {LIVE_LABEL[connection]}
          </span>
          <label className="field field-inline">
            <span>Window</span>
            <select value={timeWindow} onChange={(e) => setParams({ window: e.target.value }, { replace: true })}>
              {WINDOWS.map((w) => (
                <option key={w.value} value={w.value}>
                  {w.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && !data ? <ErrorBox error={error} onRetry={refresh} /> : null}
      {!data && !error ? <Spinner label="Loading the dashboard…" /> : null}

      {data ? (
        <>
          {error ? <ErrorBox error={error}>The figures below are the last ones that arrived.</ErrorBox> : null}
          <div className="dash-top">
            <Leader best={ranked[0] ?? null} runnerUp={ranked[1] ?? null} windowLabel={WINDOWS.find((w) => w.value === timeWindow).label.toLowerCase()} />
            <ArenaFacts data={data} />
          </div>

          <div className="dash-layout">
            <section>
              {sorted.length === 0 ? (
                <EmptyState>There are no strategies to show yet.</EmptyState>
              ) : (
                <div className="table-wrap">
                  <table className="table dash-table">
                    <thead>
                      <tr>
                        <th className="num">#</th>
                        {COLUMNS.map((c) => (
                          <th key={c.id} className={c.num ? 'num' : undefined} title={c.hint} aria-sort={sort.id === c.id ? (sort.dir === 'desc' ? 'descending' : 'ascending') : 'none'}>
                            <button type="button" className="th-sort" onClick={() => sortBy(c)}>
                              {c.label}
                              <span aria-hidden="true">{sort.id === c.id ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''}</span>
                            </button>
                          </th>
                        ))}
                        <th>Eaten most by</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map((r) => (
                        <StrategyRow key={r.key} row={r} rank={rankOf.get(r.key)} maxAverage={maxAverage} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <Notes windowLabel={WINDOWS.find((w) => w.value === timeWindow).label.toLowerCase()} data={data} />
            </section>

            <BotsPanel bots={data.bots} busy={busy} error={botError} onSet={setCount} onClear={clearBots} />
          </div>
        </>
      ) : null}
    </>
  );
}

function Leader({ best, runnerUp, windowLabel }) {
  if (!best) {
    return (
      <div className="card dash-leader dash-leader-empty">
        <div className="dash-kicker">Best strategy</div>
        <p className="dash-leader-name">Collecting data…</p>
        <p className="muted">A strategy is ranked once its blobs have lived {MIN_SAMPLE_SECONDS} seconds in the window.</p>
      </div>
    );
  }
  const lead = runnerUp ? (best.avgMass / runnerUp.avgMass - 1) * 100 : null;
  return (
    <div className="card dash-leader" style={{ '--leader': colorOf(best.key) }}>
      <div className="dash-kicker">Best strategy · {windowLabel}</div>
      <div className="dash-leader-main">
        <div>
          <p className="dash-leader-name">
            <span className="swatch" style={{ background: colorOf(best.key) }} aria-hidden="true" />
            {best.name}
          </p>
          <p className="dash-leader-who">
            {best.kind === 'house' ? <BotTag /> : <span className="owner">@{best.owner}</span>}
            {best.kind === 'house' && best.bots > 0 ? <span className="muted"> {plural(best.bots, 'bot')}</span> : null}
            {best.kind === 'player' ? <span className="muted"> v{best.version}</span> : null}
          </p>
        </div>
        <div className="dash-leader-score">
          <span className="dash-big">{formatMass(best.avgMass)}</span>
          <span className="muted small">average mass</span>
        </div>
      </div>
      <p className="dash-leader-facts">
        {runnerUp ? (
          <>
            <strong>{lead < 1 ? 'Level with' : `${lead.toFixed(0)}% ahead of`}</strong> {runnerUp.name}
          </>
        ) : (
          'The only strategy with enough data to rank.'
        )}
        <span className="muted"> · {formatInt(best.alive)} alive · {plural(best.kills, 'kill')} · {plural(best.deaths, 'death')}</span>
      </p>
    </div>
  );
}

function ArenaFacts({ data }) {
  const { arena, coverageSeconds, windowSeconds } = data;
  const facts = [
    ['In the arena', `${arena.live} / ${arena.capacity}`],
    ['Bots', arena.bots],
    ['Players', arena.players],
    ['Waiting', arena.queued],
    ['Tick', arena.tickMs != null ? `${arena.tickMs.toFixed(1)} ms` : '–'],
    ['Data', coverageSeconds >= windowSeconds ? 'full window' : `${formatAge(coverageSeconds)} so far`],
  ];
  return (
    <div className="dash-facts">
      {facts.map(([label, value]) => (
        <div className="stat" key={label}>
          <div className="stat-label">{label}</div>
          <div className="stat-value">{value}</div>
        </div>
      ))}
    </div>
  );
}

function StrategyRow({ row: r, rank, maxAverage }) {
  const unranked = rank === undefined;
  const classes = [];
  if (rank && rank <= 3) classes.push(`rank-${rank}`);
  if (r.avgMass == null) classes.push('row-idle');
  return (
    <tr className={classes.join(' ') || undefined}>
      <td className="num dash-rank">{rank ?? '–'}</td>
      <td className="dash-strategy">
        <span className="swatch" style={{ background: colorOf(r.key) }} aria-hidden="true" />
        <span className="strategy-name">{r.name}</span>{' '}
        {r.kind === 'house' ? <BotTag /> : <span className="owner">@{r.owner}</span>}
        {r.kind === 'player' ? <span className="muted"> v{r.version}</span> : null}
      </td>
      <td className="dash-score-cell">
        {r.avgMass == null ? (
          <span className="muted">–</span>
        ) : (
          <div className={unranked ? 'score score-dim' : 'score'} title={unranked ? 'Not ranked yet: less than a minute of data' : undefined}>
            <div className="score-track">
              <div className="score-fill" style={{ width: `${Math.max(2, (r.avgMass / maxAverage) * 100)}%` }} />
            </div>
            <span className="score-num">{formatMass(r.avgMass)}</span>
          </div>
        )}
      </td>
      <td className="num">{r.alive > 0 ? formatInt(r.alive) : '–'}</td>
      <td className="num">{r.massNow != null ? formatMass(r.massNow) : '–'}</td>
      <td className="num">{r.avgLife != null ? formatAge(r.avgLife) : '–'}</td>
      <td className="num">{formatInt(r.kills)}</td>
      <td className="num">{formatInt(r.deaths)}</td>
      <td className="num">{formatRatio(r)}</td>
      <td className="num">{r.peak != null ? formatMass(r.peak) : '–'}</td>
      <td className="muted dash-eaten" title={r.eatenBy ? `${r.eatenBy.name}: ${plural(r.eatenBy.count, 'time')}` : undefined}>
        {r.eatenBy ? `${r.eatenBy.name} ×${r.eatenBy.count}` : '–'}
      </td>
    </tr>
  );
}

function Notes({ windowLabel, data }) {
  const { config } = useConfig();
  return (
    <details className="dash-notes">
      <summary>How these are measured</summary>
      <ul>
        <li>
          <strong>Average mass</strong> is the mass of a strategy&apos;s blobs, averaged over every second each one was alive in the {windowLabel}. It rewards growing and
          surviving at once: a blob that dies starts again from {formatInt(config.spawn.mass)} and pulls the average down.
        </li>
        <li>
          <strong>Alive</strong> and <strong>Mass now</strong> are this moment. <strong>Avg life</strong> and <strong>Deaths</strong> count blobs that were eaten (or removed after repeated faults); ending a
          blob yourself, or taking a bot away, is not a death. <strong>Kills</strong> are blobs of other strategies, or of the same one, that it ate.
        </li>
        <li>
          Only the {windowLabel} is counted, and only since the server started ({formatAge(data.coverageSeconds)} of play so far). The leaderboard has the history.
        </li>
      </ul>
    </details>
  );
}

function BotsPanel({ bots, busy, error, onSet, onClear }) {
  return (
    <aside className="card dash-bots" aria-label="House bots">
      <h2>
        Bots <span className="muted dash-bots-total">{bots.total} / {bots.max}</span>
      </h2>
      {error ? (
        <div className="alert alert-error" role="alert">
          <div className="alert-body">{errorMessage(error)}</div>
        </div>
      ) : null}
      <ul className="dash-bot-list">
        {bots.mix.map((m) => (
          <li key={m.slug}>
            <span className="dash-bot-name">
              <span className="swatch" style={{ background: colorOf(`bot:${m.slug}`) }} aria-hidden="true" />
              {m.name}
            </span>
            <BotCount entry={m} total={bots.total} max={bots.max} busy={busy} onSet={onSet} />
          </li>
        ))}
      </ul>
      <div className="dash-bots-foot">
        <button type="button" className="btn btn-small btn-danger" disabled={busy || bots.total === 0} onClick={onClear}>
          Remove all bots
        </button>
      </div>
      <p className="muted small">Changes happen at once and are kept for the next start. A bot that is taken away leaves the arena immediately.</p>
    </aside>
  );
}

function BotCount({ entry, total, max, busy, onSet }) {
  const [draft, setDraft] = useState(null);
  const cancelled = useRef(false);
  const shown = draft ?? String(entry.count);
  const room = max - (total - entry.count); // the most that this example can be set to
  const atMost = entry.count >= room;

  function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    const n = Number.parseInt(shown, 10);
    setDraft(null);
    if (Number.isInteger(n) && n !== entry.count) onSet(entry.slug, Math.min(Math.max(n, 0), room));
  }

  return (
    <div className="stepper">
      <button type="button" className="btn btn-small" disabled={busy || entry.count <= 0} onClick={() => onSet(entry.slug, entry.count - 1)} aria-label={`One fewer ${entry.name}`}>
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        className="stepper-input"
        value={shown}
        disabled={busy}
        aria-label={`Number of ${entry.name} bots`}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
      />
      <button
        type="button"
        className="btn btn-small"
        disabled={busy || atMost}
        onClick={() => onSet(entry.slug, entry.count + 1)}
        aria-label={`One more ${entry.name}`}
        title={atMost ? `The arena takes at most ${max} bots` : undefined}
      >
        +
      </button>
    </div>
  );
}
