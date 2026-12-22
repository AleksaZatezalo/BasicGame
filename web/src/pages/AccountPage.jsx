import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import CopyButton from '../components/CopyButton.jsx';
import { ErrorBox } from '../components/Feedback.jsx';
import RequireLogin from '../components/RequireLogin.jsx';
import { useDocumentTitle } from '../hooks.js';

export default function AccountPage() {
  useDocumentTitle('Account');
  return (
    <div className="page page-narrow">
      <h1>Account</h1>
      <RequireLogin message="Log in to see your account and API token.">
        <Account />
      </RequireLogin>
    </div>
  );
}

const HIDDEN_TOKEN = '••••••••••••••••••••••••';

function Account() {
  const { account, setApiToken } = useAuth();
  const [show, setShow] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [error, setError] = useState(null);

  const token = account.apiToken || '';
  const curl = (value) =>
    [
      'curl -X POST \\',
      `  -H "Authorization: Bearer ${value}" \\`,
      '  -H "Content-Type: text/x-python" \\',
      '  --data-binary @strategy.py \\',
      `  ${window.location.origin}/api/strategies`,
    ].join('\n');

  async function rotate() {
    setRotating(true);
    setError(null);
    try {
      const res = await api.rotateToken();
      setApiToken(res.apiToken);
      setConfirming(false);
      setShow(true);
    } catch (err) {
      setError(err);
    } finally {
      setRotating(false);
    }
  }

  return (
    <>
      <section className="card">
        <dl className="facts">
          <div>
            <dt>Handle</dt>
            <dd>@{account.handle}</dd>
          </div>
          <div>
            <dt>Account id</dt>
            <dd>{account.id}</dd>
          </div>
        </dl>
        <div className="row">
          <Link className="btn" to="/lives">
            My lives and post-mortems
          </Link>
          <Link className="btn" to="/play">
            Write a strategy
          </Link>
        </div>
      </section>

      <section className="card">
        <h2>API token</h2>
        <p className="muted">
          Upload strategies from your own editor or scripts. Anyone holding this token can upload as you, so keep it
          private.
        </p>
        <div className="token-row">
          <input
            className="token-input"
            type="text"
            readOnly
            value={show ? token : HIDDEN_TOKEN}
            aria-label="API token"
            onFocus={(e) => e.target.select()}
          />
          <button type="button" className="btn btn-small" onClick={() => setShow((v) => !v)} aria-pressed={show}>
            {show ? 'Hide' : 'Show'}
          </button>
          <CopyButton text={token} />
          {confirming ? null : (
            <button type="button" className="btn btn-small" onClick={() => setConfirming(true)}>
              Rotate
            </button>
          )}
        </div>

        {confirming ? (
          <div className="alert alert-warn" role="alert">
            <div className="alert-body">
              <strong>Rotate the token?</strong>
              <span>The current token stops working immediately. Update any script that uses it.</span>
            </div>
            <div className="row">
              <button type="button" className="btn btn-danger btn-small" onClick={rotate} disabled={rotating}>
                {rotating ? 'Rotating…' : 'Rotate now'}
              </button>
              <button type="button" className="btn btn-small" onClick={() => setConfirming(false)} disabled={rotating}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {error ? <ErrorBox error={error} /> : null}

        <h3>Upload from the command line</h3>
        <p className="muted">
          Send a <code>.py</code> file as the request body. It is checked, then saved as a new immutable version,
          exactly like <em>Save as new version</em> on the Play page. A rejected file comes back with the line and
          column of each problem.
        </p>
        <pre className="md-pre curl">{curl(show ? token : HIDDEN_TOKEN)}</pre>
        <CopyButton text={() => curl(token)} label="Copy command" />
      </section>
    </>
  );
}
