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

function getLocalYmd(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}`;
}

export function InterviewerHomePage() {
  const { user } = useAuth();
  const [bookings, setBookings] = useState([]);
  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [bookingsRes, availabilityRes] = await Promise.all([
        api.getInterviewerBookings("all"),
        api.getAvailability().catch(() => ({ slots: [] })),
      ]);
      setBookings(bookingsRes.bookings || []);
      setSlots(availabilityRes.slots || []);
    } catch (err) {
      setLoadError(err.message || "Could not load your interviewer overview.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const { stats, upcomingList } = useMemo(() => {
    const nowMs = Date.now();
    const todayYmd = getLocalYmd(new Date(nowMs));

    let upcomingCount = 0;
    let todayCount = 0;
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
      if (getLocalYmd(new Date(startMs)) === todayYmd) {
        todayCount += 1;
      }
      if (startMs > nowMs) {
        upcomingCount += 1;
        upcoming.push(b);
      } else if (!Number.isNaN(endMs) && endMs <= nowMs) {
        completedCount += 1;
      }
    }

    upcoming.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

    const futureSlots = slots.filter((s) => Date.parse(s.endTime) > nowMs);

    return {
      stats: {
        upcomingCount,
        todayCount,
        completedCount,
        cancelledCount,
        futureSlotCount: futureSlots.length,
        totalSlotCount: slots.length,
      },
      upcomingList: upcoming.slice(0, 5),
    };
  }, [bookings, slots]);

  return (
    <div>
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">Welcome, {user?.name}</h1>
          <p className="page-description">
            Overview of your upcoming interviews and open availability.
          </p>
        </div>
        <div className="form-actions-row">
          <Link to="/interviewer/availability" className="btn btn-primary">
            Manage availability
          </Link>
          <Link to="/interviewer/interviews" className="btn btn-secondary">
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
          <div className="stats-grid" aria-label="Interviewer statistics">
            <div className="stat-card">
              <span className="stat-label">Upcoming interviews</span>
              <span className="stat-value">{stats.upcomingCount}</span>
              <span className="stat-sub">Confirmed ahead</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Today&apos;s interviews</span>
              <span className="stat-value">{stats.todayCount}</span>
              <span className="stat-sub">Scheduled today</span>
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
              <span className="stat-label">Availability</span>
              <span className="stat-value">{stats.futureSlotCount}</span>
              <span className="stat-sub">
                {stats.futureSlotCount === 1 ? "Open future slot" : "Open future slots"}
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
              <Link to="/interviewer/interviews" className="btn btn-secondary">
                View all interviews
              </Link>
            </div>

            {upcomingList.length === 0 ? (
              <EmptyState message="No upcoming interviews scheduled yet. Make sure your availability slots are up to date." />
            ) : (
              <div className="config-list">
                {upcomingList.map((booking) => (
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
                        {booking.candidateName ||
                          `Candidate #${booking.candidateId}`}
                        {booking.roundId ? ` · ${booking.roundId}` : ""}
                      </p>
                    </div>
                    <Link
                      to="/interviewer/interviews"
                      className="btn btn-secondary"
                    >
                      Details
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
