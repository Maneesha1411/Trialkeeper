import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { formatDisplayDateRange } from "../utils/dateFormat";

function getTodayYmd() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function getEventPhase(ev, todayYmd) {
  if (!ev?.startDate || !ev?.endDate) return "upcoming";
  if (ev.endDate < todayYmd) return "ended";
  if (ev.startDate <= todayYmd && todayYmd <= ev.endDate) return "in_progress";
  return "upcoming";
}

export function CandidateEventsPage() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [phaseFilter, setPhaseFilter] = useState("all");

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getEvents();
      setEvents(data.events || []);
    } catch (err) {
      setLoadError(err.message || "Could not load your events.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const { todayYmd, filteredEvents } = useMemo(() => {
    const today = getTodayYmd();
    const q = searchQuery.trim().toLowerCase();
    const list = events.filter((ev) => {
      const phase = getEventPhase(ev, today);
      if (phaseFilter === "open" && phase === "ended") return false;
      if (phaseFilter === "ended" && phase !== "ended") return false;
      if (!q) return true;
      return (
        (ev.name || "").toLowerCase().includes(q) ||
        (ev.timeZone || "").toLowerCase().includes(q) ||
        (ev.startDate || "").includes(q) ||
        (ev.endDate || "").includes(q)
      );
    });
    return { todayYmd: today, filteredEvents: list };
  }, [events, searchQuery, phaseFilter]);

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
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">My events ({events.length})</h1>
          <p className="page-description">
            Select an enrolled event to share your availability or book an
            interview slot.
          </p>
        </div>
        <Link to="/candidate/interviews" className="btn btn-secondary">
          My interviews
        </Link>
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
          <div className="filter-toolbar">
            <input
              type="search"
              className="form-input filter-search"
              aria-label="Search enrolled events"
              placeholder="Search by event name, date, or timezone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div
              className="filter-pills"
              role="group"
              aria-label="Filter events"
            >
              {[
                { id: "all", label: "All" },
                { id: "open", label: "Open" },
                { id: "ended", label: "Ended" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`filter-pill${
                    phaseFilter === opt.id ? " active" : ""
                  }`}
                  aria-pressed={phaseFilter === opt.id}
                  onClick={() => setPhaseFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {filteredEvents.length === 0 ? (
            <EmptyState message="No enrolled events match your search or filter." />
          ) : (
            <div className="event-list">
              {filteredEvents.map((ev) => {
                const phase = getEventPhase(ev, todayYmd);
                const isEnded = phase === "ended";
                const phaseLabel =
                  phase === "in_progress"
                    ? "In progress"
                    : isEnded
                      ? "Ended"
                      : "Upcoming";

                return (
                  <div key={ev.id} className="event-item">
                    <div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "var(--space-2)",
                          flexWrap: "wrap",
                          marginBottom: "var(--space-1)",
                        }}
                      >
                        <h2 className="event-item-title" style={{ margin: 0 }}>
                          {ev.name}
                        </h2>
                        <span
                          className={`status-badge ${
                            isEnded
                              ? "status-badge-inactive"
                              : "status-badge-active"
                          }`}
                        >
                          Enrolled
                        </span>
                        <span className="meta-pill">{phaseLabel}</span>
                      </div>
                      <p className="event-meta">
                        {formatDisplayDateRange(ev.startDate, ev.endDate)} &middot;{" "}
                        {ev.timeZone}
                      </p>
                    </div>
                    <Link
                      to={`/candidate/events/${ev.id}`}
                      className={`btn ${isEnded ? "btn-secondary" : "btn-primary"}`}
                    >
                      {isEnded ? "View event" : "Set availability & book"}
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
