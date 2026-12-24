import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { useAuth } from "../context/AuthContext";

function formatShortDateTime(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const datePart = start.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const startTime = start.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const endTime = end.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${datePart}, ${startTime} - ${endTime}`;
}

export function CandidateHomePage() {
  const { user } = useAuth();
  const [events, setEvents] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [eventsRes, bookingsRes] = await Promise.all([
        api.getEvents(),
        api.getMyBookings("all").catch(() => ({ bookings: [] })),
      ]);
      setEvents(eventsRes.events || []);
      setBookings(bookingsRes.bookings || []);
    } catch (err) {
      setLoadError(err.message || "Could not load your candidate overview.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const { stats, upcomingBookings, eventsById } = useMemo(() => {
    const nowMs = Date.now();
    const map = {};
    for (const ev of events) {
      map[String(ev.id)] = ev;
    }

    let upcomingCount = 0;
    let completedCount = 0;
    let cancelledCount = 0;
    const upcoming = [];

    for (const b of bookings) {
      if (b.status === "cancelled") {
        cancelledCount += 1;
        continue;
      }
      const startMs = Date.parse(b.startTime);
      const endMs = Date.parse(b.endTime);
      if (startMs > nowMs) {
        upcomingCount += 1;
        upcoming.push(b);
      } else if (!Number.isNaN(endMs) && endMs <= nowMs) {
        completedCount += 1;
      }
    }

    upcoming.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

    return {
      eventsById: map,
      upcomingBookings: upcoming.slice(0, 5),
      stats: {
        upcomingCount,
        completedCount,
        cancelledCount,
        enrolledCount: events.length,
        nextBooking: upcoming[0] || null,
      },
    };
  }, [events, bookings]);

  return (
    <div>
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">Welcome, {user?.name}</h1>
          <p className="page-description">
            Track your enrolled interview events and upcoming interview sessions.
          </p>
        </div>
        <div className="form-actions-row">
          <Link to="/candidate/events" className="btn btn-primary">
            My events
          </Link>
          <Link to="/candidate/interviews" className="btn btn-secondary">
            My interviews
          </Link>
        </div>
      </div>

      {loading ? (
        <LoadingState message="Loading your dashboard..." />
      ) : loadError ? (
        <div className="card">
          <ErrorState message={loadError} onRetry={loadDashboard} />
        </div>
      ) : (
        <>
          <div className="stats-grid" aria-label="Candidate statistics">
            <div className="stat-card">
              <span className="stat-label">Upcoming interviews</span>
              <span className="stat-value">{stats.upcomingCount}</span>
              <span className="stat-sub">Confirmed ahead</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Completed</span>
              <span className="stat-value">{stats.completedCount}</span>
              <span className="stat-sub">
                {stats.cancelledCount > 0
                  ? `${stats.cancelledCount} cancelled`
                  : "Finished sessions"}
              </span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Enrolled events</span>
              <span className="stat-value">{stats.enrolledCount}</span>
              <span className="stat-sub">Available to schedule</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Next interview</span>
              <span
                className="stat-value"
                style={{ fontSize: "var(--font-size-base)", marginTop: "0.25rem" }}
              >
                {stats.nextBooking
                  ? formatShortDateTime(
                      stats.nextBooking.startTime,
                      stats.nextBooking.endTime
                    )
                  : "None scheduled"}
              </span>
              <span className="stat-sub">
                {stats.nextBooking?.roundId || "Book a slot in My events"}
              </span>
            </div>
          </div>

          <div className="card">
            <div
              className="schedule-summary-bar"
              style={{ marginBottom: "var(--space-3)" }}
            >
              <div>
                <h2 className="card-title" style={{ marginBottom: 0 }}>
                  Upcoming interviews
                </h2>
                <p className="event-meta">
                  Times are shown in your local timezone.
                </p>
              </div>
              <Link to="/candidate/interviews" className="btn btn-secondary">
                View all interviews
              </Link>
            </div>

            {upcomingBookings.length === 0 ? (
              <EmptyState message="No upcoming interviews booked yet. Open an enrolled event to share availability or book an interview slot." />
            ) : (
              <div className="config-list">
                {upcomingBookings.map((booking) => {
                  const ev = booking.eventId
                    ? eventsById[String(booking.eventId)]
                    : null;
                  const eventLabel = ev
                    ? ev.name
                    : booking.eventId
                      ? `Event #${booking.eventId}`
                      : "Interview";
                  return (
                    <div key={booking.id} className="assignment-row">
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
                          <span className="schedule-time-pill">
                            {formatShortDateTime(
                              booking.startTime,
                              booking.endTime
                            )}
                          </span>
                          <span className="status-badge status-badge-active">
                            Confirmed
                          </span>
                          {booking.roomName && (
                            <span className="meta-pill room-badge-assigned">
                              {booking.roomName}
                            </span>
                          )}
                        </div>
                        <p className="event-meta">
                          {eventLabel}
                          {booking.roundId ? ` · ${booking.roundId}` : ""}
                        </p>
                      </div>
                      <Link
                        to="/candidate/interviews"
                        className="btn btn-secondary"
                      >
                        Details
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
