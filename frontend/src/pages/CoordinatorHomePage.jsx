import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { useAuth } from "../context/AuthContext";
import { formatDisplayDateRange } from "../utils/dateFormat";

function getTodayYmd() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function getEventPhase(ev, todayYmd) {
  if (!ev?.startDate || !ev?.endDate) return "upcoming";
  if (ev.endDate < todayYmd) return "completed";
  if (ev.startDate <= todayYmd && todayYmd <= ev.endDate) return "in_progress";
  return "upcoming";
}

export function CoordinatorHomePage() {
  const { user } = useAuth();
  const [events, setEvents] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [eventsRes, roomsRes] = await Promise.all([
        api.getEvents(),
        api.getRooms().catch(() => ({ rooms: [] })),
      ]);
      setEvents(eventsRes.events || []);
      setRooms(roomsRes.rooms || []);
    } catch (err) {
      setLoadError(err.message || "Could not load coordinator overview.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const { stats, highlightedEvents, todayYmd } = useMemo(() => {
    const today = getTodayYmd();
    let upcoming = 0;
    let inProgress = 0;
    let completed = 0;
    let activeCount = 0;

    for (const ev of events) {
      if (ev.isActive) activeCount += 1;
      const phase = getEventPhase(ev, today);
      if (phase === "in_progress") inProgress += 1;
      else if (phase === "completed") completed += 1;
      else upcoming += 1;
    }

    const sorted = [...events].sort((a, b) =>
      (a.startDate || "").localeCompare(b.startDate || "")
    );
    const activeOrUpcoming = sorted.filter(
      (ev) => getEventPhase(ev, today) !== "completed"
    );
    const highlighted =
      activeOrUpcoming.length > 0
        ? activeOrUpcoming.slice(0, 5)
        : sorted.slice(-5).reverse();

    return {
      todayYmd: today,
      stats: {
        total: events.length,
        upcoming,
        inProgress,
        completed,
        activeCount,
        roomCount: rooms.length,
      },
      highlightedEvents: highlighted,
    };
  }, [events, rooms]);

  return (
    <div>
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">Welcome, {user?.name}</h1>
          <p className="page-description">
            Coordinator overview of your interview events and shared rooms.
          </p>
        </div>
        <div className="form-actions-row">
          <Link to="/coordinator/events" className="btn btn-primary">
            Manage events
          </Link>
          <Link to="/coordinator/rooms" className="btn btn-secondary">
            Manage rooms
          </Link>
        </div>
      </div>

      {loading ? (
        <LoadingState message="Loading your workspace..." />
      ) : loadError ? (
        <div className="card">
          <ErrorState message={loadError} onRetry={loadOverview} />
        </div>
      ) : (
        <>
          <div className="stats-grid" aria-label="Event statistics">
            <div className="stat-card">
              <span className="stat-label">Total events</span>
              <span className="stat-value">{stats.total}</span>
              <span className="stat-sub">
                {stats.activeCount} active &middot; {stats.roomCount} room
                {stats.roomCount === 1 ? "" : "s"}
              </span>
            </div>
            <div className="stat-card">
              <span className="stat-label">In progress</span>
              <span className="stat-value">{stats.inProgress}</span>
              <span className="stat-sub">Running today</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Upcoming</span>
              <span className="stat-value">{stats.upcoming}</span>
              <span className="stat-sub">Scheduled ahead</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Completed</span>
              <span className="stat-value">{stats.completed}</span>
              <span className="stat-sub">Past end date</span>
            </div>
          </div>

          <div className="card">
            <div
              className="schedule-summary-bar"
              style={{ marginBottom: "var(--space-3)" }}
            >
              <div>
                <h2 className="card-title" style={{ marginBottom: 0 }}>
                  Recent &amp; upcoming events
                </h2>
                <p className="event-meta">
                  Jump directly into an event to configure rounds, candidates,
                  and schedules.
                </p>
              </div>
              <Link to="/coordinator/events" className="btn btn-secondary">
                View all events
              </Link>
            </div>

            {highlightedEvents.length === 0 ? (
              <EmptyState message="No events yet. Head to Events to create your first interview event." />
            ) : (
              <div className="event-list">
                {highlightedEvents.map((ev) => {
                  const phase = getEventPhase(ev, todayYmd);
                  const phaseLabel =
                    phase === "in_progress"
                      ? "In progress"
                      : phase === "completed"
                        ? "Completed"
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
                          <h3 className="event-item-title" style={{ margin: 0 }}>
                            {ev.name}
                          </h3>
                          <span
                            className={`status-badge ${
                              ev.isActive
                                ? "status-badge-active"
                                : "status-badge-inactive"
                            }`}
                          >
                            {ev.isActive ? "Active" : "Inactive"}
                          </span>
                          <span className="meta-pill">{phaseLabel}</span>
                        </div>
                        <p className="event-meta">
                          {formatDisplayDateRange(ev.startDate, ev.endDate)} &middot;{" "}
                          {ev.timeZone}
                        </p>
                      </div>
                      <Link
                        to={`/coordinator/events/${ev.id}`}
                        className="btn btn-secondary"
                      >
                        Manage
                      </Link>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
