import { NavLink, Outlet } from 'react-router-dom';
import { loadDocs } from '../api.js';
import { useAsync, useDocumentTitle } from '../hooks.js';

// Sidebar order is fixed; Examples is a section of its own, not a markdown page.
const SIDEBAR = [
  { slug: 'rules', label: 'Rules' },
  { slug: 'strategy-api', label: 'Writing a strategy' },
  { slug: 'examples', label: 'Examples' },
  { slug: 'concepts', label: 'Concepts' },
];

export default function DocsLayout() {
  useDocumentTitle('Docs');
  const query = useAsync(loadDocs, []);
  const pages = query.data || [];

  const known = new Set(SIDEBAR.map((item) => item.slug));
  const extras = pages.filter((page) => !known.has(page.slug)).map((page) => ({ slug: page.slug, label: page.title }));
  const items = [...SIDEBAR, ...extras];

  return (
    <div className="page docs">
      <aside className="docs-nav">
        <nav aria-label="Documentation">
          <h2 className="docs-nav-title">Docs</h2>
          <ul>
            {items.map((item) => (
              <li key={item.slug}>
                <NavLink to={`/docs/${item.slug}`}>{item.label}</NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <div className="docs-content">
        <Outlet context={{ pages, loading: query.loading, error: query.error, reload: query.reload }} />
      </div>
    </div>
  );
}
