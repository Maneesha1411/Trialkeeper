import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { ErrorState, LoadingState } from "../components/StatusViews";

export function CandidateEventsPage() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getEvents();
      setEvents(data.events);
    } catch (err) {
      setLoadError(err.message || "Could not load your events.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  if (loading) {
    return <LoadingState message="Loading your events..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={loadEvents} />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">My events</h1>
        <p className="page-description">
          Select an event to share your available interview times.
        </p>
      </div>

      {events.length === 0 ? (
        <div className="card">
          <div className="empty-inline">
            <p style={{ marginTop: 0 }}>
              You are not enrolled in any event yet. Share your registered
              email or candidate ID with your coordinator.
            </p>
            <Link to="/candidate/profile" className="btn btn-primary">
              Go to Profile
            </Link>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="event-list">
            {events.map((ev) => (
              <div key={ev.id} className="event-item">
                <div>
                  <h2 className="event-item-title">{ev.name}</h2>
                  <p className="event-meta">
                    {ev.startDate} to {ev.endDate} &middot; {ev.timeZone}
                  </p>
                </div>
                <Link
                  to={`/candidate/events/${ev.id}`}
                  className="btn btn-primary"
                >
                  Set availability
                </Link>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
