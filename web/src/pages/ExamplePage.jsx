import { Link, useParams } from 'react-router-dom';
import { loadExamples } from '../api.js';
import CodeView from '../components/CodeView.jsx';
import CopyButton from '../components/CopyButton.jsx';
import { ErrorBox, Spinner } from '../components/Feedback.jsx';
import { Chip, LevelBadge } from '../components/Tags.jsx';
import { useAsync, useDocumentTitle } from '../hooks.js';

export default function ExamplePage() {
  const { slug } = useParams();
  const query = useAsync(loadExamples, []);
  const example = (query.data || []).find((e) => e.slug === slug);
  useDocumentTitle(example ? example.title : 'Example');

  if (query.error) return <ErrorBox error={query.error} onRetry={query.reload} />;
  if (query.loading && !query.data) return <Spinner label="Loading the example…" />;
  if (!example) {
    return (
      <div className="card prompt">
        <h1>Example not found</h1>
        <p>There is no example called “{slug}”.</p>
        <Link className="btn btn-primary" to="/docs/examples">
          All examples
        </Link>
      </div>
    );
  }

  return (
    <div>
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <Link to="/docs/examples">Examples</Link> <span aria-hidden="true">/</span> <span>{example.title}</span>
      </nav>
      <header className="example-head">
        <div className="example-title">
          <h1>{example.title}</h1>
          <LevelBadge level={example.level} />
        </div>
        <p className="lead">{example.summary}</p>
        <div className="chips">
          {(example.concepts || []).map((concept) => (
            <Chip key={concept}>{concept}</Chip>
          ))}
        </div>
        <div className="row">
          <CopyButton text={example.source} label="Copy" className="btn" />
          <Link className="btn btn-primary" to={`/play?example=${encodeURIComponent(example.slug)}`}>
            Open in editor
          </Link>
        </div>
      </header>

      {example.tryThis ? (
        <aside className="try-box">
          <h2>What to try</h2>
          <p>{example.tryThis}</p>
        </aside>
      ) : null}

      <CodeView source={example.source} />
    </div>
  );
}
