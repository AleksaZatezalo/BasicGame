import { Link } from 'react-router-dom';
import { loadExamples } from '../api.js';
import { EmptyState, ErrorBox, Spinner } from '../components/Feedback.jsx';
import { Chip, LevelBadge } from '../components/Tags.jsx';
import { useAsync, useDocumentTitle } from '../hooks.js';

export default function ExamplesPage() {
  useDocumentTitle('Examples');
  const query = useAsync(loadExamples, []);
  const examples = query.data || [];

  return (
    <div>
      <h1>Examples</h1>
      <p className="lead">
        Starter strategies, each built around one game-theory idea. The same files drive the house bots, so you can
        meet them in the arena.
      </p>
      {query.error ? <ErrorBox error={query.error} onRetry={query.reload} /> : null}
      {query.loading && !query.data ? <Spinner label="Loading examples…" /> : null}
      {query.data && !examples.length ? <EmptyState>No examples are available.</EmptyState> : null}
      <div className="card-grid">
        {examples.map((example) => (
          <Link key={example.slug} className="example-card" to={`/docs/examples/${encodeURIComponent(example.slug)}`}>
            <div className="example-card-head">
              <h3>{example.title}</h3>
              <LevelBadge level={example.level} />
            </div>
            <p>{example.summary}</p>
            <div className="chips">
              {(example.concepts || []).map((concept) => (
                <Chip key={concept}>{concept}</Chip>
              ))}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
