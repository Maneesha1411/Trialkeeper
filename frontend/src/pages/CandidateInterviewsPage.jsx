import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { AlertBanner } from "../components/AlertBanner";
import { ConfirmModal } from "../components/ConfirmModal";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { downloadBookingIcs } from "../utils/ics";

function formatInterviewDateTime(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const datePart = start.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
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

export function CandidateInterviewsPage() {
  const [bookings, setBookings] = useState([]);
  const [eventsById, setEventsById] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState("all");

  const [bookingToCancel, setBookingToCancel] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");

  const clearActionError = useCallback(() => setActionError(""), []);
  const clearActionSuccess = useCallback(() => setActionSuccess(""), []);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [bookingsRes, eventsRes] = await Promise.all([
        api.getMyBookings("all"),
        api.getEvents().catch(() => ({ events: [] })),
      ]);
      const eventMap = {};
      for (const ev of eventsRes.events || []) {
        eventMap[String(ev.id)] = ev;
      }
      setEventsById(eventMap);
      setBookings(bookingsRes.bookings);
    } catch (err) {
      setLoadError(err.message || "Could not load your interviews.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBookings();
  }, [loadBookings]);

  async function handleConfirmCancel() {
    if (!bookingToCancel) return;
    setCancelling(true);
    setActionError("");
    setActionSuccess("");
    try {
      await api.cancelBooking(bookingToCancel.id);
      setBookings((prev) =>
        prev.map((b) =>
          b.id === bookingToCancel.id
            ? {
                ...b,
                status: "cancelled",
                cancelledAt: new Date().toISOString(),
              }
            : b
        )
      );
      setBookingToCancel(null);
      setActionSuccess("Booking cancelled successfully.");
    } catch (err) {
      setActionError(err.message || "Could not cancel booking.");
      setBookingToCancel(null);
    } finally {
      setCancelling(false);
    }
  }

  const nowMs = useMemo(() => Date.now(), [bookings]);

  const { counts, filteredBookings } = useMemo(() => {
    let upcoming = 0;
    let past = 0;
    let cancelled = 0;

    for (const b of bookings) {
      if (b.status === "cancelled") {
        cancelled += 1;
      } else if (Date.parse(b.startTime) > nowMs) {
        upcoming += 1;
      } else {
        past += 1;
      }
    }

    const filtered = bookings.filter((b) => {
      if (filter === "upcoming") {
        return b.status !== "cancelled" && Date.parse(b.startTime) > nowMs;
      }
      if (filter === "past") {
        return b.status !== "cancelled" && Date.parse(b.startTime) <= nowMs;
      }
      if (filter === "cancelled") {
        return b.status === "cancelled";
      }
      return true;
    });

    return {
      counts: {
        all: bookings.length,
        upcoming,
        past,
        cancelled,
      },
      filteredBookings: filtered,
    };
  }, [bookings, filter, nowMs]);

  if (loading) {
    return <LoadingState message="Loading your interviews..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={loadBookings} />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">My interviews</h1>
        <p className="page-description">
          Your confirmed and cancelled interview bookings. Times are shown in
          your local timezone.
        </p>
      </div>

      <AlertBanner
        type="error"
        message={actionError}
        onClose={clearActionError}
      />
      <AlertBanner
        type="success"
        message={actionSuccess}
        onClose={clearActionSuccess}
      />

      {bookings.length === 0 ? (
        <div className="card">
          <div className="empty-inline">
            <p style={{ marginTop: 0 }}>
              You don&apos;t have any interview bookings yet.
            </p>
            <Link to="/candidate/events" className="btn btn-primary">
              Browse my events
            </Link>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="filter-toolbar">
            <h2 className="card-title" style={{ margin: 0 }}>
              Booked interviews ({filteredBookings.length})
            </h2>
            <div
              className="filter-pills"
              role="group"
              aria-label="Filter interviews"
            >
              {[
                { id: "all", label: `All (${counts.all})` },
                { id: "upcoming", label: `Upcoming (${counts.upcoming})` },
                { id: "past", label: `Past (${counts.past})` },
                { id: "cancelled", label: `Cancelled (${counts.cancelled})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`filter-pill${filter === tab.id ? " active" : ""}`}
                  aria-pressed={filter === tab.id}
                  onClick={() => setFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredBookings.length === 0 ? (
            <EmptyState message="No interviews match the selected filter." />
          ) : (
            <div className="config-list">
              {filteredBookings.map((booking) => {
                const ev = booking.eventId ? eventsById[booking.eventId] : null;
                const eventLabel = ev
                  ? ev.name
                  : booking.eventId
                    ? `Event #${booking.eventId}`
                    : "Interview";
                const isConfirmed = booking.status !== "cancelled";
                const isFuture = Date.parse(booking.startTime) > nowMs;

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
                          {formatInterviewDateTime(
                            booking.startTime,
                            booking.endTime
                          )}
                        </span>
                        <span
                          className={`status-badge ${
                            isConfirmed
                              ? "status-badge-active"
                              : "status-badge-inactive"
                          }`}
                        >
                          {isConfirmed ? "Confirmed" : "Cancelled"}
                        </span>
                        {isConfirmed && (
                          <span className="meta-pill">
                            {isFuture ? "Upcoming" : "Completed"}
                          </span>
                        )}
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

                    <div className="form-actions-row">
                      {isConfirmed ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => downloadBookingIcs(booking)}
                          >
                            Download .ics
                          </button>
                          {isFuture && (
                            <button
                              type="button"
                              className="btn btn-danger-outline"
                              onClick={() => setBookingToCancel(booking)}
                            >
                              Cancel
                            </button>
                          )}
                        </>
                      ) : (
                        booking.eventId && (
                          <Link
                            to={`/candidate/events/${booking.eventId}`}
                            className="btn btn-primary"
                          >
                            Book another time
                          </Link>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ConfirmModal
        open={Boolean(bookingToCancel)}
        title="Cancel interview booking?"
        message={
          bookingToCancel
            ? `Cancel your interview on ${formatInterviewDateTime(
                bookingToCancel.startTime,
                bookingToCancel.endTime
              )}?`
            : ""
        }
        confirmLabel={cancelling ? "Cancelling..." : "Cancel booking"}
        busy={cancelling}
        onConfirm={handleConfirmCancel}
        onCancel={() => setBookingToCancel(null)}
      />
    </div>
  );
}
