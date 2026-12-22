import { Component, lazy, Suspense, useEffect, useRef } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from './auth.jsx';
import { ConfigProvider } from './config.jsx';
import { Spinner } from './components/Feedback.jsx';
import NavBar from './components/NavBar.jsx';
import AccountPage from './pages/AccountPage.jsx';
import ArenaPage from './pages/ArenaPage.jsx';
import AuthPage from './pages/AuthPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import DocsLayout from './pages/DocsLayout.jsx';
import ExamplesPage from './pages/ExamplesPage.jsx';
import LeaderboardPage from './pages/LeaderboardPage.jsx';
import LifePage from './pages/LifePage.jsx';
import LivesPage from './pages/LivesPage.jsx';

// The editor, the markdown renderer and the lab's charts are heavy: load them on demand.
const PlayPage = lazy(() => import('./pages/PlayPage.jsx'));
const DocsPage = lazy(() => import('./pages/DocsPage.jsx'));
const ExamplePage = lazy(() => import('./pages/ExamplePage.jsx'));
const LabPage = lazy(() => import('./pages/LabPage.jsx'));

class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <div className="alert alert-error" role="alert">
          <div className="alert-body">
            <strong>This page crashed.</strong>
            <span>{String(this.state.error.message || this.state.error)}</span>
          </div>
          <button type="button" className="btn btn-small" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}

function Layout() {
  const { pathname, hash } = useLocation();
  const mainRef = useRef(null);

  useEffect(() => {
    if (!hash && mainRef.current) mainRef.current.scrollTo(0, 0);
  }, [pathname, hash]);

  return (
    <div className="app">
      <NavBar />
      <main ref={mainRef} className={pathname === '/' ? 'main main-full' : 'main'}>
        <ErrorBoundary key={pathname}>
          <Suspense
            fallback={
              <div className="page">
                <Spinner label="Loading…" />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}

function NotFound() {
  return (
    <div className="page">
      <div className="card prompt">
        <h1>Page not found</h1>
        <p>There is nothing at this address.</p>
        <Link className="btn btn-primary" to="/">
          Back to the arena
        </Link>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ConfigProvider>
      <AuthProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<ArenaPage />} />
            <Route path="play" element={<PlayPage />} />
            <Route path="leaderboard" element={<LeaderboardPage />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="lab" element={<LabPage />} />
            <Route path="lives" element={<LivesPage />} />
            <Route path="lives/:id" element={<LifePage />} />
            <Route path="docs" element={<DocsLayout />}>
              <Route index element={<Navigate to="rules" replace />} />
              <Route path="examples" element={<ExamplesPage />} />
              <Route path="examples/:slug" element={<ExamplePage />} />
              <Route path=":slug" element={<DocsPage />} />
            </Route>
            <Route path="login" element={<AuthPage mode="login" />} />
            <Route path="register" element={<AuthPage mode="register" />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </AuthProvider>
    </ConfigProvider>
  );
}
