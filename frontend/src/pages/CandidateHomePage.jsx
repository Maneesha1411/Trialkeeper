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
          Interview booking and schedule views will appear here soon. In the
          meantime, you can keep your name and skill tags up to date.
        </p>
        <Link to="/candidate/profile" className="btn btn-primary">
          Edit profile
        </Link>
      </div>
    </div>
  );
}
