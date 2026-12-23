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
          Event setup, candidate enrollment, and schedule generation will appear
          here soon. You can manage your account details from your profile.
        </p>
        <Link to="/coordinator/profile" className="btn btn-primary">
          Edit profile
        </Link>
      </div>
    </div>
  );
}
