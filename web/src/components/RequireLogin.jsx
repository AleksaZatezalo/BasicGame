import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { ErrorBox, Spinner } from './Feedback.jsx';

// Renders its children for a logged-in user, otherwise a login prompt. Any 401 from the API
// clears the account (see auth.jsx), which brings this prompt back instead of a broken page.
export default function RequireLogin({ children, message }) {
  const { account, loading, error, refresh } = useAuth();
  const location = useLocation();
  const from = location.pathname + location.search;

  if (loading) return <Spinner label="Checking your session…" />;
  if (!account && error) return <ErrorBox error={error} onRetry={refresh} />;
  if (!account) {
    return (
      <div className="card prompt">
        <h2>Log in to continue</h2>
        <p>{message || 'This page needs an account.'}</p>
        <div className="row">
          <Link className="btn btn-primary" to="/login" state={{ from }}>
            Log in
          </Link>
          <Link className="btn" to="/register" state={{ from }}>
            Create an account
          </Link>
        </div>
      </div>
    );
  }
  return children;
}
