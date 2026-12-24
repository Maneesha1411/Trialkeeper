import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export function InterviewerHomePage() {
  const { user } = useAuth();

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Welcome, {user?.name}</h1>
        <p className="page-description">Interviewer workspace</p>
      </div>

      <div className="card">
        <h2 className="card-title">Getting started</h2>
        <p style={{ marginTop: 0, color: "var(--color-text-muted)" }}>
          Manage your open interview slots on the Availability page, or keep
          your profile and skill tags updated so rounds match your expertise.
        </p>
        <div className="form-actions-row">
          <Link to="/interviewer/availability" className="btn btn-primary">
            Manage availability
          </Link>
          <Link to="/interviewer/interviews" className="btn btn-secondary">
            My interviews
          </Link>
          <Link to="/interviewer/profile" className="btn btn-secondary">
            Edit profile
          </Link>
        </div>
      </div>
    </div>
  );
}
