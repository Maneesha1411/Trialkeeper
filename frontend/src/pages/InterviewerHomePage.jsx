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
          Availability slots and assigned interviews will appear here soon.
          Keep your profile and skill tags updated so rounds match your
          expertise.
        </p>
        <Link to="/interviewer/profile" className="btn btn-primary">
          Edit profile
        </Link>
      </div>
    </div>
  );
}
