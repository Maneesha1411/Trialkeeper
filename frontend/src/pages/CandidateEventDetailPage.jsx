import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api/client";
import { AvailabilityCalendar } from "../components/AvailabilityCalendar";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import {
  doTimeZonesDifferForEvent,
  getBrowserTimeZone,
} from "../utils/timezone";

function getTodayInTimeZone(timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate()
    )}`;
  }
}

export default function CandidateEventDetailPage() {
  const { id: eventId } = useParams();

  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadEvent = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getEventById(eventId);
      setEvent(data.event);
    } catch (err) {
      setLoadError(err.message || "Could not load event details.");
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    loadEvent();
  }, [loadEvent]);

  const loadSlots = useCallback(
    () => api.getCandidateAvailability(eventId),
    [eventId]
  );
  const createSlot = useCallback(
    (payload) => api.createCandidateAvailability(eventId, payload),
    [eventId]
  );
  const deleteSlot = useCallback(
    (slotId) => api.deleteCandidateAvailability(eventId, slotId),
    [eventId]
  );

  const { initialDate, isEventEnded, timezoneNote } = useMemo(() => {
    if (!event) {
      return { initialDate: undefined, isEventEnded: false, timezoneNote: "" };
    }

    const todayInEventZone = getTodayInTimeZone(event.timeZone);
    const ended = todayInEventZone > event.endDate;
    const initDate =
      todayInEventZone >= event.startDate ? todayInEventZone : event.startDate;

    const userTz = getBrowserTimeZone();
    const differs = doTimeZonesDifferForEvent(
      userTz,
      event.timeZone,
      event.startDate,
      event.endDate
    );

    const note = differs
      ? `Your browser timezone (${userTz}) differs from the event timezone (${event.timeZone}). Calendar times are shown in your local timezone, while event dates (${event.startDate} to ${event.endDate}) are in ${event.timeZone}.`
      : "";

    return {
      initialDate: initDate,
      isEventEnded: ended,
      timezoneNote: note,
    };
  }, [event]);

  if (loading) {
    return <LoadingState message="Loading event..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={loadEvent} />
        <div style={{ textAlign: "center", marginTop: "var(--space-2)" }}>
          <Link to="/candidate/events" className="btn btn-secondary">
            Back to my events
          </Link>
        </div>
      </div>
    );
  }

  if (!event) {
    return (
      <div className="card">
        <EmptyState message="Event not found." />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div style={{ marginBottom: "var(--space-2)" }}>
          <Link to="/candidate/events">&larr; Back to my events</Link>
        </div>
        <h1 className="page-title">{event.name}</h1>
        <p className="page-description">
          {event.startDate} to {event.endDate} &middot; Event timezone:{" "}
          {event.timeZone}
        </p>
        {isEventEnded ? (
          <div className="warning-inline" style={{ marginTop: "var(--space-3)" }}>
            This event has ended.
          </div>
        ) : (
          <p className="page-description" style={{ marginTop: "var(--space-2)" }}>
            Add as much free time as you can. Interviews are only scheduled
            during the event&apos;s working hours.
          </p>
        )}
      </div>

      <AvailabilityCalendar
        loadSlots={loadSlots}
        createSlot={createSlot}
        deleteSlot={deleteSlot}
        initialDate={initialDate}
        minDate={event.startDate}
        maxDate={event.endDate}
        eventTimeZone={event.timeZone}
        readOnly={isEventEnded}
        timezoneNote={timezoneNote}
        emptyMessage={
          isEventEnded
            ? "No availability slots were recorded for this event."
            : "No availability slots yet. Drag on the calendar or use the form to add your free time."
        }
      />
    </div>
  );
}
