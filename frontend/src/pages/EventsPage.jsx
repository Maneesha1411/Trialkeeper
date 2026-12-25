import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { AlertBanner } from "../components/AlertBanner";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { formatDisplayDateRange } from "../utils/dateFormat";
import { getBrowserTimeZone } from "../utils/timezone";

const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Singapore",
];

export function EventsPage() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const [name, setName] = useState("");
  const [timeZone, setTimeZone] = useState("Asia/Kolkata");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [candidateBufferMinutes, setCandidateBufferMinutes] = useState("0");
  const [interviewerBufferMinutes, setInterviewerBufferMinutes] = useState("0");

  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");

  const clearActionError = useCallback(() => setActionError(""), []);
  const clearActionSuccess = useCallback(() => setActionSuccess(""), []);

  const timezoneSuggestions = useMemo(() => {
    const browserTz = getBrowserTimeZone();
    return Array.from(new Set([browserTz, ...COMMON_TIMEZONES].filter(Boolean)));
  }, []);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (statusFilter === "active" && !ev.isActive) return false;
      if (statusFilter === "inactive" && ev.isActive) return false;
      if (!q) return true;
      return (
        (ev.name || "").toLowerCase().includes(q) ||
        (ev.timeZone || "").toLowerCase().includes(q) ||
        (ev.startDate || "").includes(q) ||
        (ev.endDate || "").includes(q)
      );
    });
  }, [events, searchQuery, statusFilter]);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getEvents();
      setEvents(data.events);
    } catch (err) {
      setLoadError(err.message || "Could not load events.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  async function handleCreateSubmit(event) {
    event.preventDefault();
    setActionError("");
    setActionSuccess("");

    if (!name.trim()) {
      setActionError("Event name is required.");
      return;
    }
    if (!timeZone.trim()) {
      setActionError("Timezone is required.");
      return;
    }
    if (!startDate || !endDate) {
      setActionError("Start date and end date are required.");
      return;
    }
    if (endDate < startDate) {
      setActionError("End date must be on or after start date.");
      return;
    }

    const candBuffer = Number(candidateBufferMinutes);
    const intBuffer = Number(interviewerBufferMinutes);
    if (
      !Number.isInteger(candBuffer) ||
      candBuffer < 0 ||
      !Number.isInteger(intBuffer) ||
      intBuffer < 0
    ) {
      setActionError("Buffer minutes must be non-negative whole numbers.");
      return;
    }

    setCreating(true);
    try {
      const data = await api.createEvent({
        name: name.trim(),
        timeZone: timeZone.trim(),
        startDate,
        endDate,
        candidateBufferMinutes: candBuffer,
        interviewerBufferMinutes: intBuffer,
      });
      setEvents((prev) =>
        [...prev, data.event].sort((a, b) =>
          a.startDate.localeCompare(b.startDate)
        )
      );
      setName("");
      setTimeZone("Asia/Kolkata");
      setStartDate("");
      setEndDate("");
      setCandidateBufferMinutes("0");
      setInterviewerBufferMinutes("0");
      setActionSuccess("Event created successfully.");
    } catch (err) {
      setActionError(err.message || "Could not create event.");
    } finally {
      setCreating(false);
    }
  }

  if (loading) {
    return <LoadingState message="Loading events..." />;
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
        <h1 className="page-title">Events</h1>
        <p className="page-description">
          Create interview events and configure their working hours, rounds, and
          candidates.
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

      <div className="events-grid">
        <div className="card">
          <div
            className="schedule-summary-bar"
            style={{ marginBottom: "var(--space-3)" }}
          >
            <h2 className="card-title" style={{ margin: 0 }}>
              Your events ({filteredEvents.length})
            </h2>
          </div>

          {events.length > 0 && (
            <div className="filter-toolbar">
              <input
                type="search"
                className="form-input filter-search"
                aria-label="Search events"
                placeholder="Search by name, date, or timezone..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <div
                className="filter-pills"
                role="group"
                aria-label="Filter events by status"
              >
                {[
                  { id: "all", label: "All" },
                  { id: "active", label: "Active" },
                  { id: "inactive", label: "Inactive" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`filter-pill${
                      statusFilter === opt.id ? " active" : ""
                    }`}
                    aria-pressed={statusFilter === opt.id}
                    onClick={() => setStatusFilter(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {events.length === 0 ? (
            <EmptyState message="No events yet. Create your first event using the form." />
          ) : filteredEvents.length === 0 ? (
            <EmptyState message="No events match your current search or filter." />
          ) : (
            <div className="event-list">
              {filteredEvents.map((ev) => (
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
                    </div>
                    <p className="event-meta">
                      {formatDisplayDateRange(ev.startDate, ev.endDate)} &middot;{" "}
                      {ev.timeZone}
                    </p>
                    <p className="event-meta">
                      Buffers: {ev.candidateBufferMinutes}m candidate /{" "}
                      {ev.interviewerBufferMinutes}m interviewer
                    </p>
                  </div>
                  <Link
                    to={`/coordinator/events/${ev.id}`}
                    className="btn btn-secondary"
                  >
                    Manage
                  </Link>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <h2 className="card-title">Create event</h2>
          <form className="form-stack" onSubmit={handleCreateSubmit}>
            <div className="form-field">
              <label className="form-label" htmlFor="event-name">
                Event name
              </label>
              <input
                id="event-name"
                className="form-input"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearActionError();
                }}
                placeholder="Spring Hiring Drive"
                required
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="event-tz">
                Timezone
              </label>
              <input
                id="event-tz"
                className="form-input"
                type="text"
                list="event-tz-options"
                value={timeZone}
                onChange={(e) => {
                  setTimeZone(e.target.value);
                  clearActionError();
                }}
                placeholder="Asia/Kolkata"
                required
              />
              <datalist id="event-tz-options">
                {timezoneSuggestions.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </div>

            <div className="form-grid-2">
              <div className="form-field">
                <label className="form-label" htmlFor="event-start">
                  Start date
                </label>
                <input
                  id="event-start"
                  className="form-input"
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    clearActionError();
                  }}
                  required
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="event-end">
                  End date
                </label>
                <input
                  id="event-end"
                  className="form-input"
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    clearActionError();
                  }}
                  required
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="form-field">
                <label className="form-label" htmlFor="event-cand-buf">
                  Candidate buffer (min)
                </label>
                <input
                  id="event-cand-buf"
                  className="form-input"
                  type="number"
                  min="0"
                  step="1"
                  value={candidateBufferMinutes}
                  onChange={(e) => {
                    setCandidateBufferMinutes(e.target.value);
                    clearActionError();
                  }}
                  required
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="event-int-buf">
                  Interviewer buffer (min)
                </label>
                <input
                  id="event-int-buf"
                  className="form-input"
                  type="number"
                  min="0"
                  step="1"
                  value={interviewerBufferMinutes}
                  onChange={(e) => {
                    setInterviewerBufferMinutes(e.target.value);
                    clearActionError();
                  }}
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={creating}
            >
              {creating ? "Creating..." : "Create event"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
