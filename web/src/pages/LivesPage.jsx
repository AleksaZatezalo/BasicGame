import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { EmptyState, ErrorBox, Spinner } from '../components/Feedback.jsx';
import RequireLogin from '../components/RequireLogin.jsx';
import { causeLabel, formatAge, formatDateTime, formatInt, formatMass, toMs } from '../format.js';
import { useAsync, useDocumentTitle } from '../hooks.js';

export default function LivesPage() {
  useDocumentTitle('My lives');
  return (
    <div className="page">
      <h1>My lives</h1>
      <RequireLogin message="Log in to see your past lives and read their post-mortems.">
        <Lives />
      </RequireLogin>
    </div>
  );
}

function Lives() {
  const query = useAsync(() => api.lives(), []);
  const lives = query.data?.lives || [];

  return (
    <section>
      <p className="muted">
        Every life of your blobs, newest first. Open one for the post-mortem, then{' '}
        <Link to="/play">write a better strategy</Link>.
      </p>
      {query.error ? <ErrorBox error={query.error} onRetry={query.reload} /> : null}
      {query.loading && !query.data ? <Spinner label="Loading your lives…" /> : null}
      {query.data && lives.length === 0 ? (
        <EmptyState>
          No lives yet. <Link to="/play">Spawn a blob</Link> to get started.
        </EmptyState>
      ) : null}
      {lives.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Spawned</th>
                <th>Strategy</th>
                <th className="num">Lived</th>
                <th className="num">Peak mass</th>
                <th className="num">Kills</th>
                <th>How it ended</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lives.map((life) => (
                <tr key={life.id}>
                  <td>
                    <Link to={`/lives/${life.id}`}>{formatDateTime(life.spawnedAt)}</Link>
                  </td>
                  <td>
                    <span className="strategy-name">{life.name}</span> <span className="muted">v{life.version}</span>
                  </td>
                  <td className="num">{life.diedAt == null ? 'alive' : formatAge((toMs(life.diedAt) - toMs(life.spawnedAt)) / 1000)}</td>
                  <td className="num">{formatMass(life.peakMass)}</td>
                  <td className="num">{formatInt(life.kills)}</td>
                  <td>{causeLabel(life)}</td>
                  <td className="num">
                    <Link to={`/lives/${life.id}`}>Post-mortem</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
