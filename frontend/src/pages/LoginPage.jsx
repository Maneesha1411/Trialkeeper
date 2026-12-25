import { useId, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { USE_MOCKS } from "../api/client";
import { ThemeToggle } from "../components/ThemeToggle";
import { getHomePathForRole, useAuth } from "../context/AuthContext";

const DEMO_ACCOUNTS = [
  { role: "Candidate", email: "candidate@trialkeeper.dev" },
  { role: "Interviewer", email: "interviewer@trialkeeper.dev" },
  { role: "Coordinator", email: "coordinator@trialkeeper.dev" },
];

export function LoginPage() {
  const {
    isAuthenticated,
    isCheckingSession,
    user,
    login,
    sessionNotice,
    clearSessionNotice,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const errorId = useId();

  const registeredMessage = location.state?.registeredMessage || "";
  const fromLocation = location.state?.from;

  function getPostLoginPath(role) {
    if (fromLocation?.pathname) {
      const target = `${fromLocation.pathname}${fromLocation.search || ""}`;
      if (target.startsWith(`/${role}`)) {
        return target;
      }
    }
    return getHomePathForRole(role);
  }

  if (!isCheckingSession && isAuthenticated && user) {
    return <Navigate to={getPostLoginPath(user.role)} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    clearSessionNotice();
    setSubmitting(true);

    try {
      const loggedInUser = await login({ email, password });
      navigate(getPostLoginPath(loggedInUser.role), { replace: true });
    } catch (err) {
      setError(err.message || "Could not sign in.");
    } finally {
      setSubmitting(false);
    }
  }

  function fillDemo(demoEmail) {
    setEmail(demoEmail);
    setPassword("password123");
    setError("");
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <h1 className="auth-brand">TrialKeeper</h1>
          <div className="auth-header-actions">
            {USE_MOCKS && <span className="demo-badge">Demo mode</span>}
            <ThemeToggle />
          </div>
        </div>
        <p className="auth-subtitle">Sign in to your account to continue.</p>

        {sessionNotice && (
          <div className="alert alert-error" role="alert">
            {sessionNotice}
          </div>
        )}

        {registeredMessage && !error && (
          <div className="alert alert-success" role="status">
            {registeredMessage}
          </div>
        )}

        {error && (
          <div id={errorId} className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit}>
          <div className="form-field">
            <label className="form-label" htmlFor="login-email">
              Email
            </label>
            <input
              id="login-email"
              className="form-input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              required
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              className="form-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              required
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={submitting}
          >
            {submitting ? "Signing in..." : "Sign in"}
          </button>
        </form>

        {USE_MOCKS && (
          <div className="demo-box">
            <p className="demo-box-title">Demo logins (password: password123)</p>
            <div className="demo-buttons">
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.email}
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => fillDemo(account.email)}
                >
                  {account.role}
                </button>
              ))}
            </div>
          </div>
        )}

        <p className="auth-footer">
          Don&apos;t have an account? <Link to="/register">Register</Link>
        </p>
      </div>
    </div>
  );
}
