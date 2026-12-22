import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { arena } from '../arenaSocket.js';
import { ErrorBox, Spinner } from '../components/Feedback.jsx';
import { HistoryTable, LiveTable } from '../components/LeaderboardTables.jsx';
import { useArena, useAsync, useDocumentTitle, useLiveLeaderboard } from '../hooks.js';

const WINDOWS = [
  { value: '24h', label: 'Last 24 hours' },
  { value: 'all', label: 'All time' },
];
const SORTS = [
  { value: 'peak', label: 'Peak mass' },
  { value: 'life', label: 'Longest life' },
  { value: 'kills', label: 'Kills' },
];

const pick = (value, options, fallback) => (options.some((o) => o.value === value) ? value : fallback);

export default function LeaderboardPage() {
  useDocumentTitle('Leaderboard');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'history' ? 'history' : 'live';
  const timeWindow = pick(params.get('window'), WINDOWS, '24h');
  const sort = pick(params.get('sort'), SORTS, 'peak');

  function update(patch) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) next.set(key, value);
    setParams(next, { replace: true });
  }

  return (
    <div className="page">
      <h1>Leaderboard</h1>
      <div className="tabs" role="tablist" aria-label="Leaderboard">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'live'}
          className={tab === 'live' ? 'tab active' : 'tab'}
          onClick={() => update({ tab: 'live' })}
        >
          Live
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          className={tab === 'history' ? 'tab active' : 'tab'}
          onClick={() => update({ tab: 'history' })}
        >
          History
        </button>
      </div>

      {tab === 'live' ? (
        <LiveTab />
      ) : (
        <HistoryTab
          timeWindow={timeWindow}
          sort={sort}
          onWindow={(v) => update({ window: v })}
          onSort={(v) => update({ sort: v })}
        />
      )}
    </div>
  );
}

function LiveTab() {
  const { rows, source, error, loading } = useLiveLeaderboard();
  const { playerState } = useArena();
  const navigate = useNavigate();
  const meId = playerState?.status === 'alive' ? playerState.playerId : null;

  function watch(playerId) {
    arena.pin(playerId);
    navigate('/');
  }

  return (
    <section>
      <p className="muted">
        Living players ranked by total mass. A kill is eating a player's last cell. <em>Watch</em> follows a blob in the arena.{' '}
        {source === 'socket' ? 'Updated live every second.' : 'Live connection is down: refreshing every 2 seconds.'}
      </p>
      {error && rows === null ? <ErrorBox error={error} /> : null}
      {loading ? <Spinner label="Loading the leaderboard…" /> : null}
      {rows ? <LiveTable rows={rows} meId={meId} onWatch={watch} /> : null}
    </section>
  );
}

function HistoryTab({ timeWindow, sort, onWindow, onSort }) {
  const query = useAsync(() => api.leaderboardHistory({ window: timeWindow, sort }), [timeWindow, sort]);

  return (
    <section>
      <div className="filters">
        <label className="field field-inline">
          <span>Window</span>
          <select value={timeWindow} onChange={(e) => onWindow(e.target.value)}>
            {WINDOWS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field field-inline">
          <span>Sort by</span>
          <select value={sort} onChange={(e) => onSort(e.target.value)}>
            {SORTS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-small" onClick={query.reload} disabled={query.loading}>
          Refresh
        </button>
      </div>
      <p className="muted">Per strategy version. House bots are not listed.</p>
      {query.error ? <ErrorBox error={query.error} onRetry={query.reload} /> : null}
      {query.loading && !query.data ? <Spinner label="Loading the history…" /> : null}
      {query.data ? <HistoryTable rows={query.data.rows || []} /> : null}
    </section>
  );
}
