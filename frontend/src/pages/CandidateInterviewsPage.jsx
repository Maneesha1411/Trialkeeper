import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { ErrorState, LoadingState } from "../components/StatusViews";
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
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getMyBookings();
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
          Your confirmed interview bookings. Times are shown in your local
          timezone.
        </p>
      </div>

      {bookings.length === 0 ? (
        <div className="card">
          <div className="empty-inline">
            <p style={{ marginTop: 0 }}>
              You don&apos;t have any confirmed interviews yet.
            </p>
            <Link to="/candidate/events" className="btn btn-primary">
              Browse my events
            </Link>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="config-list">
            {bookings.map((booking) => (
              <div key={booking.id} className="config-row">
                <div>
                  <strong>
                    {formatInterviewDateTime(booking.startTime, booking.endTime)}
                  </strong>
                  <p className="event-meta">
                    Booking #{booking.id} &middot; Slot #{booking.availabilityId}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => downloadBookingIcs(booking)}
                >
                  Download .ics
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
