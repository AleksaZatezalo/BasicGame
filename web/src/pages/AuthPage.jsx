import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { formatSeconds } from '../format.js';
import { useDocumentTitle } from '../hooks.js';

const HANDLE_PATTERN = /^[A-Za-z0-9_]{3,20}$/;

function describeError(err, isRegister) {
  if (err.status === 401) return 'Wrong handle or password.';
  if (err.status === 409) return 'That handle is already taken. Pick another one.';
  if (err.status === 429) {
    const wait = err.body && err.body.retryMs ? ` Try again in ${formatSeconds(err.body.retryMs)}.` : '';
    return `Too many attempts.${wait}`;
  }
  if (err.status === 422) return err.message;
  return isRegister ? `Could not register: ${err.message}` : `Could not log in: ${err.message}`;
}

// Login and registration share one form; the mode comes from the route.
export default function AuthPage({ mode }) {
  const isRegister = mode === 'register';
  useDocumentTitle(isRegister ? 'Register' : 'Log in');
  const { account, login, register } = useAuth();
  const location = useLocation();
  const from =
    typeof location.state?.from === 'string' && location.state.from.startsWith('/') && !location.state.from.startsWith('//')
      ? location.state.from
      : '/play';

  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (account) return <Navigate to={from} replace />;

  async function submit(event) {
    event.preventDefault();
    setError(null);
    if (isRegister) {
      if (!HANDLE_PATTERN.test(handle)) {
        setError('Handles are 3-20 characters: letters, digits and underscores.');
        return;
      }
      if (password.length < 8 || password.length > 128) {
        setError('Passwords are 8-128 characters long.');
        return;
      }
    }
    setBusy(true);
    try {
      await (isRegister ? register(handle, password) : login(handle, password));
      // the account is set now, which redirects (see the Navigate above)
    } catch (err) {
      setError(describeError(err, isRegister));
      setBusy(false);
    }
  }

  return (
    <div className="page page-narrow">
      <form className="card form" onSubmit={submit} noValidate>
        <h1>{isRegister ? 'Create an account' : 'Log in'}</h1>
        {isRegister ? (
          <p className="muted">One account runs one blob at a time. Your handle is shown next to your strategies.</p>
        ) : null}

        <label className="field">
          <span>Handle</span>
          <input
            type="text"
            name="handle"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            maxLength={isRegister ? 20 : 64}
            required
            autoFocus
          />
          {isRegister ? <small className="muted">3-20 characters: letters, digits, underscore.</small> : null}
        </label>

        <label className="field">
          <span>Password</span>
          <input
            type="password"
            name="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            maxLength={128}
            required
          />
          {isRegister ? <small className="muted">8-128 characters.</small> : null}
        </label>

        {error ? (
          <div className="alert alert-error" role="alert">
            <div className="alert-body">{error}</div>
          </div>
        ) : null}

        <button type="submit" className="btn btn-primary" disabled={busy || !handle || !password}>
          {busy ? 'Please wait…' : isRegister ? 'Register' : 'Log in'}
        </button>

        <p className="form-switch">
          {isRegister ? (
            <>
              Already have an account?{' '}
              <Link to="/login" state={{ from }}>
                Log in
              </Link>
            </>
          ) : (
            <>
              New here?{' '}
              <Link to="/register" state={{ from }}>
                Create an account
              </Link>
            </>
          )}
        </p>
      </form>
    </div>
  );
}
