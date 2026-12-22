import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import ConnectionBadge from './ConnectionBadge.jsx';

export default function NavBar() {
  const { account, loading, logout } = useAuth();
  const navigate = useNavigate();

  async function onLogout() {
    await logout();
    navigate('/');
  }

  return (
    <header className="navbar">
      <Link to="/" className="brand">
        <span className="brand-blob" aria-hidden="true" />
        Blob Arena
      </Link>
      <nav className="nav-links" aria-label="Main">
        <NavLink to="/" end>
          Arena
        </NavLink>
        <NavLink to="/play">Play</NavLink>
        <NavLink to="/leaderboard">Leaderboard</NavLink>
        {account?.isAdmin ? <NavLink to="/dashboard">Dashboard</NavLink> : null}
        <NavLink to="/lab">Lab</NavLink>
        <NavLink to="/docs">Docs</NavLink>
      </nav>
      <div className="nav-right">
        <ConnectionBadge compact />
        {loading ? null : account ? (
          <>
            <NavLink to="/account" className="nav-user" title="Your account">
              @{account.handle}
            </NavLink>
            <button type="button" className="btn btn-small" onClick={onLogout}>
              Logout
            </button>
          </>
        ) : (
          <>
            <NavLink to="/login">Login</NavLink>
            <Link to="/register" className="btn btn-primary btn-small">
              Register
            </Link>
          </>
        )}
      </div>
    </header>
  );
}
