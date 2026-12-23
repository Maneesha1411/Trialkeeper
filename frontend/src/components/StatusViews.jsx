export function LoadingState({ message = "Loading..." }) {
  return (
    <div className="status-box" role="status" aria-live="polite">
      <div className="spinner" aria-hidden="true" />
      <p style={{ margin: 0 }}>{message}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry, retryLabel = "Retry" }) {
  return (
    <div className="status-box" role="alert">
      <div className="alert alert-error" style={{ marginBottom: 0 }}>
        {message}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function EmptyState({ message }) {
  return <div className="empty-inline">{message}</div>;
}

export function SessionLoadingScreen() {
  return (
    <div className="status-screen">
      <LoadingState message="Checking your session..." />
    </div>
  );
}

export function SessionErrorScreen({ message, onRetry, onLogout }) {
  return (
    <div className="status-screen">
      <div className="card" style={{ maxWidth: "26rem", width: "100%" }}>
        <ErrorState message={message} onRetry={onRetry} />
        <div style={{ textAlign: "center" }}>
          <button type="button" className="btn btn-secondary" onClick={onLogout}>
            Back to login
          </button>
        </div>
      </div>
    </div>
  );
}
