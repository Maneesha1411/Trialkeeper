import { useCallback } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { AvailabilityCalendar } from "../components/AvailabilityCalendar";
import { getBrowserTimeZone } from "../utils/timezone";

export default function AvailabilityPage() {
  const loadSlots = useCallback(() => api.getAvailability(), []);
  const createSlot = useCallback(
    (payload) => api.createAvailability(payload),
    []
  );
  const deleteSlot = useCallback((id) => api.deleteAvailability(id), []);
  const localTimeZone = getBrowserTimeZone();

  return (
    <div>
      <div className="event-hero-card">
        <div className="event-hero-top">
          <div>
            <div className="event-hero-title-group">
              <h1 className="event-hero-title">Availability</h1>
              <span className="meta-pill room-badge-assigned">
                {localTimeZone}
              </span>
            </div>
            <p
              className="page-description"
              style={{ marginTop: "var(--space-2)" }}
            >
              Click and drag on the calendar to choose a time, then click Save
              slot. Click any future slot to remove it.
            </p>
            <div className="event-meta-pills">
              <span className="meta-pill">1. Drag on calendar</span>
              <span className="meta-pill">2. Review &amp; save slot</span>
              <span className="meta-pill">3. Click future slot to delete</span>
            </div>
          </div>

          <Link to="/interviewer/interviews" className="btn btn-secondary">
            View my interviews
          </Link>
        </div>
      </div>

      <AvailabilityCalendar
        loadSlots={loadSlots}
        createSlot={createSlot}
        deleteSlot={deleteSlot}
      />
    </div>
  );
}
