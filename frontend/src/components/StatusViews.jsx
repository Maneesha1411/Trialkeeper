export function LoadingState({ message = "Loading..." }) {
  return (
    <div className="status-box" role="status" aria-live="polite">
      <div className="spinner" aria-hidden="true" />
      <p className="status-message">{message}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry, retryLabel = "Retry" }) {
  return (
    <div className="status-box" role="alert" aria-live="assertive">
      <div className="status-error-card">
        <p className="status-error-text">{message}</p>
      </div>
      {onRetry && (
        <div className="status-actions">
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            {retryLabel}
          </button>
        </div>
      )}
    </div>
  );
}

export function EmptyState({ message }) {
  return (
    <div className="empty-inline" role="status">
      {message}
    </div>
  );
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
      <div className="card" style={{ maxWidth: "28rem", width: "100%" }}>
        <ErrorState message={message} onRetry={onRetry} />
        <div className="status-actions">
          <button type="button" className="btn btn-secondary" onClick={onLogout}>
            Back to login
          </button>
        </div>
      </div>
    </div>
  );
}
