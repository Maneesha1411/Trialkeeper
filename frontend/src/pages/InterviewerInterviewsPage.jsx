import { useCallback, useEffect, useMemo, useState } from "react";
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

export function InterviewerInterviewsPage() {
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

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
      const data = await api.getInterviewerBookings("all");
      setBookings(data.bookings);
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
          Interviews booked against your availability. Times are shown in your
          local timezone.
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
          <EmptyState message="No interviews have been booked with you yet." />
        </div>
      ) : (
        <div className="card">
          <div className="config-list">
            {bookings.map((booking) => {
              const isConfirmed = booking.status !== "cancelled";
              const isFuture = Date.parse(booking.startTime) > nowMs;

              return (
                <div key={booking.id} className="config-row">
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
                      <strong>
                        {formatInterviewDateTime(
                          booking.startTime,
                          booking.endTime
                        )}
                      </strong>
                      <span
                        className={`status-badge ${
                          isConfirmed
                            ? "status-badge-active"
                            : "status-badge-inactive"
                        }`}
                      >
                        {isConfirmed ? "Confirmed" : "Cancelled"}
                      </span>
                    </div>
                    <p className="event-meta">
                      {booking.candidateName || `Candidate #${booking.candidateId}`}
                      {booking.roundId ? ` · ${booking.roundId}` : ""}
                      {booking.roomName ? ` · ${booking.roomName}` : ""}
                    </p>
                  </div>

                  {isConfirmed && (
                    <div className="form-actions-row">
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
                          className="btn btn-secondary"
                          onClick={() => setBookingToCancel(booking)}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(bookingToCancel)}
        title="Cancel interview booking?"
        message={
          bookingToCancel
            ? `Cancel interview with ${
                bookingToCancel.candidateName ||
                `Candidate #${bookingToCancel.candidateId}`
              } on ${formatInterviewDateTime(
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
