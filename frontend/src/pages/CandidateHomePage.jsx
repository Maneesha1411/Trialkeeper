import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export function CandidateHomePage() {
  const { user } = useAuth();

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Welcome, {user?.name}</h1>
        <p className="page-description">Candidate workspace</p>
      </div>

      <div className="card">
        <h2 className="card-title">Getting started</h2>
        <p style={{ marginTop: 0, color: "var(--color-text-muted)" }}>
          View your enrolled interview events on My events, or keep your name
          and skill tags up to date on your profile.
        </p>
        <div className="form-actions-row">
          <Link to="/candidate/events" className="btn btn-primary">
            My events
          </Link>
          <Link to="/candidate/interviews" className="btn btn-secondary">
            My interviews
          </Link>
          <Link to="/candidate/profile" className="btn btn-secondary">
            Edit profile
          </Link>
        </div>
      </div>
    </div>
  );
}
