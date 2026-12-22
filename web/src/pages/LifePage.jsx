import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useConfig } from '../config.jsx';
import { ErrorBox, Spinner } from '../components/Feedback.jsx';
import RequireLogin from '../components/RequireLogin.jsx';
import { BotTag } from '../components/Tags.jsx';
import { MassChart, TraceChart } from '../components/TraceChart.jsx';
import { causeLabel, formatAge, formatDateTime, formatInt, formatMass, ownerLabel } from '../format.js';
import { useAsync, useDocumentTitle } from '../hooks.js';

export default function LifePage() {
  const { id } = useParams();
  useDocumentTitle('Post-mortem');
  return (
    <div className="page">
      <RequireLogin message="Log in to read your post-mortems.">
        <Life id={id} />
      </RequireLogin>
    </div>
  );
}

function Stat({ label, children }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{children}</div>
    </div>
  );
}

function Killer({ killer }) {
  return (
    <>
      <span className="strategy-name">{killer.name}</span>
      {killer.version != null ? <span className="muted"> v{killer.version}</span> : null}
      {killer.bot ? <BotTag /> : null}
      {killer.owner ? <span className="owner"> {ownerLabel(killer.owner)}</span> : null}
    </>
  );
}

function Life({ id }) {
  const { config, configVersion } = useConfig();
  const query = useAsync(() => api.life(id), [id]);

  if (query.loading && !query.data) return <Spinner label="Loading the post-mortem…" />;
  if (query.error) {
    if (query.error.status === 403 || query.error.status === 404) {
      return (
        <div className="card prompt">
          <h1>No such post-mortem</h1>
          <p>This life does not exist, or it belongs to another account.</p>
          <Link className="btn btn-primary" to="/lives">
            My lives
          </Link>
        </div>
      );
    }
    return <ErrorBox error={query.error} onRetry={query.reload} />;
  }
  if (!query.data) return null;

  const life = query.data.life;
  const alive = life.diedAt == null;
  const mem = life.mem == null ? null : JSON.stringify(life.mem, null, 2);
  const prints = Array.isArray(life.prints) ? life.prints : [];

  return (
    <>
      <header className="page-head">
        <h1>Post-mortem</h1>
        <p className="lead">
          <strong>{life.strategy?.name}</strong> <span className="muted">v{life.strategy?.version}</span> · spawned{' '}
          {formatDateTime(life.spawnedAt)}
          {alive ? ' · still alive' : ` · ended ${formatDateTime(life.diedAt)}`}
        </p>
        {alive ? (
          <div className="alert alert-info">
            <div className="alert-body">This blob is still alive: the numbers below are final only once it dies.</div>
          </div>
        ) : null}
      </header>

      <section className="stats">
        <Stat label="Lived">{formatAge(life.ageSeconds)}</Stat>
        <Stat label="Peak mass">{formatMass(life.peakMass)}</Stat>
        <Stat label="Final mass">{formatMass(life.finalMass)}</Stat>
        <Stat label="Kills">{formatInt(life.kills)}</Stat>
        <Stat label="How it ended">{causeLabel(life)}</Stat>
        <Stat label="Eaten by">{life.killer ? <Killer killer={life.killer} /> : <span className="muted">–</span>}</Stat>
      </section>
      {life.configVersion != null ? (
        <p className="muted small">
          Played under rules version {life.configVersion}
          {configVersion != null && configVersion !== life.configVersion
            ? ` (the arena now runs version ${configVersion})`
            : ''}
          .
        </p>
      ) : null}

      <section className="section">
        <h2>Last 30 seconds</h2>
        <div className="trace-grid-layout">
          <div>
            <TraceChart
              trace={life.trace}
              world={config.world}
              finalMass={life.finalMass}
              died={!alive}
              radiusFactor={config.cell.radiusFactor}
            />
            <p className="muted small legend">
              <span className="legend-dot legend-start" /> start <span className="legend-dot legend-end" /> {alive ? 'latest' : 'death'}
              <span className="legend-dot legend-final" /> final size, drawn to scale
            </p>
          </div>
          <div>
            <h3>Mass</h3>
            <MassChart trace={life.trace} />
          </div>
        </div>
      </section>

      <section className="section">
        <h2>Final memory</h2>
        {mem === null ? <p className="muted">No memory was recorded.</p> : <pre className="md-pre">{mem}</pre>}
      </section>

      <section className="section">
        <h2>print() output</h2>
        {prints.length ? (
          <pre className="md-pre">{prints.join('\n')}</pre>
        ) : (
          <p className="muted">Your strategy did not print anything.</p>
        )}
      </section>

      <div className="row">
        <Link className="btn btn-primary" to="/play">
          Write a better strategy
        </Link>
        <Link className="btn" to="/lives">
          All my lives
        </Link>
      </div>
    </>
  );
}
