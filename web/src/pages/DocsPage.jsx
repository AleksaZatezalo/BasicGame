import { useEffect } from 'react';
import { Link, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { ErrorBox, Spinner } from '../components/Feedback.jsx';
import Markdown from '../components/Markdown.jsx';
import { useDocumentTitle } from '../hooks.js';

export default function DocsPage() {
  const { slug } = useParams();
  const { pages, loading, error, reload } = useOutletContext();
  const { hash } = useLocation();
  const page = pages.find((p) => p.slug === slug);
  useDocumentTitle(page ? page.title : 'Docs');

  // Deep links (/docs/rules#blobs): the page renders after the fetch, so scroll once it is there.
  useEffect(() => {
    if (!page || !hash) return;
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (target) target.scrollIntoView();
  }, [page, hash]);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading && !pages.length) return <Spinner label="Loading the docs…" />;
  if (!page) {
    return (
      <div className="card prompt">
        <h1>Page not found</h1>
        <p>There is no documentation page called “{slug}”.</p>
        <Link className="btn btn-primary" to="/docs/rules">
          Read the rules
        </Link>
      </div>
    );
  }

  return (
    <article>
      <Markdown source={page.markdown} />
    </article>
  );
}
