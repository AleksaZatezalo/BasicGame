export function Spinner({ label }) {
  return (
    <div className="spinner-row" role="status">
      <span className="spinner" aria-hidden="true" />
      {label ? <span>{label}</span> : <span className="sr-only">Loading</span>}
    </div>
  );
}

export function errorMessage(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  return error.message || 'Something went wrong.';
}

export function ErrorBox({ error, onRetry, children }) {
  return (
    <div className="alert alert-error" role="alert">
      <div className="alert-body">
        <strong>{errorMessage(error)}</strong>
        {children}
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ children }) {
  return <p className="empty">{children}</p>;
}
