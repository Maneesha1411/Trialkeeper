import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export function CoordinatorHomePage() {
  const { user } = useAuth();

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Welcome, {user?.name}</h1>
        <p className="page-description">Coordinator workspace</p>
      </div>

      <div className="card">
        <h2 className="card-title">Getting started</h2>
        <p style={{ marginTop: 0, color: "var(--color-text-muted)" }}>
          Create and configure interview events on the Events page, or manage
          your account details from your profile.
        </p>
        <div className="form-actions-row">
          <Link to="/coordinator/events" className="btn btn-primary">
            Manage events
          </Link>
          <Link to="/coordinator/rooms" className="btn btn-secondary">
            Manage rooms
          </Link>
          <Link to="/coordinator/profile" className="btn btn-secondary">
            Edit profile
          </Link>
        </div>
      </div>
    </div>
  );
}
