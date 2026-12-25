import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, USE_MOCKS } from "../api/client";
import { AlertBanner } from "../components/AlertBanner";
import { AvailabilityCalendar } from "../components/AvailabilityCalendar";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { useAuth } from "../context/AuthContext";
import {
  formatDisplayDateFromIso,
  formatDisplayDateRange,
} from "../utils/dateFormat";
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

function getEventDayKey(isoString, timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(isoString));
  } catch {
    return isoString.slice(0, 10);
  }
}

function formatDayHeading(isoString, timeZone) {
  return formatDisplayDateFromIso(isoString, timeZone);
}

function formatTimeRangeInZone(startIso, endIso, timeZone) {
  try {
    const fmt = new Intl.DateTimeFormat(undefined, {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${fmt.format(new Date(startIso))} - ${fmt.format(
      new Date(endIso)
    )}`;
  } catch {
    return `${startIso} - ${endIso}`;
  }
}

function formatSlotDateTimeInZone(startIso, endIso, timeZone) {
  return `${formatDayHeading(startIso, timeZone)}, ${formatTimeRangeInZone(
    startIso,
    endIso,
    timeZone
  )}`;
}

function formatCountdown(msRemaining) {
  const totalSeconds = Math.max(0, Math.ceil(msRemaining / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function isTakenConflictMessage(message) {
  const lower = (message || "").toLowerCase();
  return (
    lower.includes("already booked") ||
    lower.includes("held by another candidate") ||
    lower.includes("no longer available")
  );
}

function splitAndDeduplicateWindows(windows, durationMinutes) {
  const durationMs = Number(durationMinutes) * 60 * 1000;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];

  const nowMs = Date.now();
  const byTimeKey = new Map();

  for (const win of windows) {
    let cursor = Date.parse(win.startTime);
    const winEnd = Date.parse(win.endTime);
    if (Number.isNaN(cursor) || Number.isNaN(winEnd)) continue;

    while (cursor + durationMs <= winEnd) {
      if (cursor > nowMs) {
        const endCursor = cursor + durationMs;
        const timeKey = `${cursor}-${endCursor}`;
        if (!byTimeKey.has(timeKey)) {
          byTimeKey.set(timeKey, {
            availabilityId: String(win.availabilityId),
            startTime: new Date(cursor).toISOString(),
            endTime: new Date(endCursor).toISOString(),
          });
        }
      }
      cursor += durationMs;
    }
  }

  return [...byTimeKey.values()].sort(
    (a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)
  );
}

function getHoldStorageKey(userId, eventId) {
  return `trialkeeper_hold_${userId}_${eventId}`;
}

function readStoredHold(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed?.holdId ||
      !parsed?.expiresAt ||
      Date.parse(parsed.expiresAt) <= Date.now()
    ) {
      sessionStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export default function CandidateEventDetailPage() {
  const { id: eventId } = useParams();
  const { user } = useAuth();
  const holdStorageKey = user?.id ? getHoldStorageKey(user.id, eventId) : null;

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // Booking section state (independent from AvailabilityCalendar)
  const [rounds, setRounds] = useState([]);
  const [roundsLoading, setRoundsLoading] = useState(false);
  const [roundsError, setRoundsError] = useState("");
  const [selectedRoundId, setSelectedRoundId] = useState("");

  const [windows, setWindows] = useState([]);
  const [myBookings, setMyBookings] = useState([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState("");

  const [activeHold, setActiveHold] = useState(() =>
    holdStorageKey ? readStoredHold(holdStorageKey) : null
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [holdingSlotKey, setHoldingSlotKey] = useState(null);
  const [releasingHold, setReleasingHold] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [bookingError, setBookingError] = useState("");
  const [bookingSuccess, setBookingSuccess] = useState("");
  const [hadConfirmNetworkError, setHadConfirmNetworkError] = useState(false);

  const [shortHoldDemo, setShortHoldDemo] = useState(() => {
    try {
      return sessionStorage.getItem("trialkeeper_mock_short_hold") === "true";
    } catch {
      return false;
    }
  });

  const clearBookingError = useCallback(() => setBookingError(""), []);
  const clearBookingSuccess = useCallback(() => setBookingSuccess(""), []);

  const loadEvent = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getEventById(eventId);
      if (!isMountedRef.current) return;
      setEvent(data.event);
    } catch (err) {
      if (!isMountedRef.current) return;
      setLoadError(err.message || "Could not load event details.");
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [eventId]);

  useEffect(() => {
    loadEvent();
  }, [loadEvent]);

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
      ? `Your browser timezone (${userTz}) differs from the event timezone (${event.timeZone}). Calendar times are shown in your local timezone, while event dates (${formatDisplayDateRange(event.startDate, event.endDate)}) are in ${event.timeZone}.`
      : "";

    return {
      initialDate: initDate,
      isEventEnded: ended,
      timezoneNote: note,
    };
  }, [event]);

  const loadRoundsAndBookings = useCallback(async () => {
    setRoundsLoading(true);
    setRoundsError("");
    try {
      const [roundsRes, bookingsRes] = await Promise.all([
        api.getRounds(eventId),
        api.getMyBookings("confirmed").catch((err) => {
          if (err.status === 404) return { bookings: [] };
          return { bookings: [] };
        }),
      ]);
      if (!isMountedRef.current) return;
      const sorted = [...roundsRes.rounds].sort((a, b) => a.order - b.order);
      setRounds(sorted);
      setMyBookings(bookingsRes.bookings);
      if (sorted.length > 0) {
        setSelectedRoundId((prev) =>
          sorted.some((r) => r.roundId === prev) ? prev : sorted[0].roundId
        );
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.status === 403 || err.status === 404) {
        setRoundsError("Booking isn't available yet.");
      } else {
        setRoundsError(err.message || "Could not load interview rounds.");
      }
    } finally {
      if (isMountedRef.current) {
        setRoundsLoading(false);
      }
    }
  }, [eventId]);

  useEffect(() => {
    if (event && !isEventEnded) {
      loadRoundsAndBookings();
    }
  }, [event, isEventEnded, loadRoundsAndBookings]);

  const selectedRound = useMemo(
    () => rounds.find((r) => r.roundId === selectedRoundId) || null,
    [rounds, selectedRoundId]
  );

  const isRoundAlreadyBooked = useMemo(() => {
    if (!selectedRound) return false;
    return myBookings.some(
      (b) =>
        b.status === "confirmed" &&
        String(b.eventId) === String(eventId) &&
        b.roundId === selectedRound.roundId
    );
  }, [myBookings, eventId, selectedRound]);

  const loadBookingData = useCallback(
    async ({ silent = false } = {}) => {
      if (!selectedRoundId) return;
      if (!silent) {
        setSlotsLoading(true);
      }
      setSlotsError("");
      try {
        const [slotsRes, bookingsRes] = await Promise.all([
          api.getEventSlots(eventId, selectedRoundId),
          api.getMyBookings("confirmed").catch(() => ({ bookings: [] })),
        ]);
        if (!isMountedRef.current) return;
        setWindows(slotsRes.slots);
        setMyBookings(bookingsRes.bookings);
      } catch (err) {
        if (!isMountedRef.current) return;
        if (!silent) {
          setSlotsError(err.message || "Could not load available slots.");
        }
      } finally {
        if (!silent && isMountedRef.current) {
          setSlotsLoading(false);
        }
      }
    },
    [eventId, selectedRoundId]
  );

  useEffect(() => {
    if (event && !isEventEnded && selectedRoundId && !isRoundAlreadyBooked) {
      loadBookingData();
    }
  }, [
    event,
    isEventEnded,
    selectedRoundId,
    isRoundAlreadyBooked,
    loadBookingData,
  ]);

  const clearStoredHold = useCallback(() => {
    setActiveHold(null);
    setHadConfirmNetworkError(false);
    if (holdStorageKey) {
      try {
        sessionStorage.removeItem(holdStorageKey);
      } catch {
        // Ignore storage errors.
      }
    }
  }, [holdStorageKey]);

  // Countdown timer for active hold; cleans up on unmount.
  useEffect(() => {
    if (!activeHold?.expiresAt) return;

    const updateTimer = () => {
      const current = Date.now();
      setNowMs(current);
      if (Date.parse(activeHold.expiresAt) <= current) {
        clearStoredHold();
        setBookingError("Your hold expired");
        loadBookingData({ silent: true });
      }
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [activeHold, clearStoredHold, loadBookingData]);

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

  const discreteSlots = useMemo(() => {
    if (!selectedRound || windows.length === 0) return [];
    return splitAndDeduplicateWindows(windows, selectedRound.durationMinutes);
  }, [windows, selectedRound]);

  const groupedBookableSlots = useMemo(() => {
    if (!discreteSlots.length || !event) return [];
    const groups = [];
    const byKey = new Map();
    for (const slot of discreteSlots) {
      const key = getEventDayKey(slot.startTime, event.timeZone);
      let group = byKey.get(key);
      if (!group) {
        group = {
          key,
          heading: formatDayHeading(slot.startTime, event.timeZone),
          items: [],
        };
        byKey.set(key, group);
        groups.push(group);
      }
      group.items.push(slot);
    }
    return groups;
  }, [discreteSlots, event]);

  async function handleHoldSlot(slot) {
    if (holdingSlotKey || confirming || releasingHold || activeHold || !selectedRound) {
      return;
    }
    const slotKey = `${slot.availabilityId}-${slot.startTime}`;
    setBookingError("");
    setBookingSuccess("");
    setHoldingSlotKey(slotKey);

    try {
      const data = await api.createBookingHold({
        availabilityId: String(slot.availabilityId),
        startTime: slot.startTime,
        endTime: slot.endTime,
        eventId: String(eventId),
        roundId: selectedRound.roundId,
      });
      if (!isMountedRef.current) return;

      const holdObj = {
        holdId: data.hold.holdId,
        availabilityId: String(data.hold.availabilityId),
        startTime: data.hold.startTime || slot.startTime,
        endTime: data.hold.endTime || slot.endTime,
        eventId: String(eventId),
        roundId: selectedRound.roundId,
        expiresAt: data.hold.expiresAt,
      };
      setActiveHold(holdObj);
      setNowMs(Date.now());
      setHadConfirmNetworkError(false);
      if (holdStorageKey) {
        try {
          sessionStorage.setItem(holdStorageKey, JSON.stringify(holdObj));
        } catch {
          // Ignore storage errors.
        }
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.status === 409) {
        setBookingError(
          isTakenConflictMessage(err.message)
            ? "This slot was just taken. Please choose another."
            : err.message
        );
        await loadBookingData({ silent: true });
      } else {
        setBookingError(err.message || "Could not hold this slot.");
      }
    } finally {
      if (isMountedRef.current) {
        setHoldingSlotKey(null);
      }
    }
  }

  async function handleReleaseHold() {
    if (!activeHold?.holdId || releasingHold || confirming) return;
    setBookingError("");
    setBookingSuccess("");
    setReleasingHold(true);

    try {
      await api.releaseBookingHold(activeHold.holdId);
      if (!isMountedRef.current) return;
      clearStoredHold();
      setBookingSuccess("Hold released.");
      await loadBookingData({ silent: true });
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.status === 404) {
        clearStoredHold();
        setBookingError("Your hold expired");
        await loadBookingData({ silent: true });
      } else {
        setBookingError(err.message || "Could not release hold.");
      }
    } finally {
      if (isMountedRef.current) {
        setReleasingHold(false);
      }
    }
  }

  async function handleConfirmHold() {
    if (!activeHold?.holdId || confirming || releasingHold) return;
    setBookingError("");
    setBookingSuccess("");
    setConfirming(true);

    const confirmedLabel =
      activeHold.startTime && activeHold.endTime && event
        ? ` for ${formatSlotDateTimeInZone(
            activeHold.startTime,
            activeHold.endTime,
            event.timeZone
          )}`
        : "";

    try {
      if (hadConfirmNetworkError) {
        const bookingsRes = await api.getMyBookings("confirmed");
        if (!isMountedRef.current) return;
        setMyBookings(bookingsRes.bookings);
        const alreadyConfirmed = bookingsRes.bookings.some(
          (b) =>
            String(b.eventId) === String(eventId) &&
            b.roundId === activeHold.roundId &&
            b.status === "confirmed"
        );
        if (alreadyConfirmed) {
          clearStoredHold();
          setBookingSuccess(`Interview booking confirmed${confirmedLabel}.`);
          await loadBookingData({ silent: true });
          return;
        }
      }

      const data = await api.confirmBooking(String(activeHold.holdId));
      if (!isMountedRef.current) return;
      clearStoredHold();
      setBookingSuccess(
        confirmedLabel
          ? `Interview booking confirmed${confirmedLabel}.`
          : data.message || "Interview booking confirmed."
      );
      await loadBookingData({ silent: true });
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.isNetworkError) {
        setHadConfirmNetworkError(true);
        setBookingError(err.message);
      } else if (err.status === 410) {
        clearStoredHold();
        setBookingError("Your hold expired");
        await loadBookingData({ silent: true });
      } else if (err.status === 409) {
        clearStoredHold();
        setBookingError(
          isTakenConflictMessage(err.message)
            ? "This slot was just taken. Please choose another."
            : err.message
        );
        await loadBookingData({ silent: true });
      } else {
        setBookingError(err.message || "Could not confirm booking.");
      }
    } finally {
      if (isMountedRef.current) {
        setConfirming(false);
      }
    }
  }

  function handleShortHoldToggle(checked) {
    setShortHoldDemo(checked);
    try {
      sessionStorage.setItem(
        "trialkeeper_mock_short_hold",
        checked ? "true" : "false"
      );
    } catch {
      // Ignore storage errors.
    }
  }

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

  const remainingMs = activeHold
    ? Math.max(0, Date.parse(activeHold.expiresAt) - nowMs)
    : 0;

  return (
    <div>
      <div className="event-hero-card">
        <Link to="/candidate/events" className="breadcrumb-link">
          <span aria-hidden="true">&larr;</span> Back to my events
        </Link>

        <div className="event-hero-top">
          <div>
            <div className="event-hero-title-group">
              <h1 className="event-hero-title">{event.name}</h1>
              <span
                className={`status-badge ${
                  isEventEnded ? "status-badge-inactive" : "status-badge-active"
                }`}
              >
                {isEventEnded ? "Ended" : "Open"}
              </span>
            </div>

            <div className="event-meta-pills">
              <span className="meta-pill">
                {formatDisplayDateRange(event.startDate, event.endDate)}
              </span>
              <span className="meta-pill">
                Event timezone: {event.timeZone}
              </span>
            </div>

            {isEventEnded && (
              <div
                className="warning-inline"
                style={{ marginTop: "var(--space-3)" }}
              >
                This event has ended.
              </div>
            )}
          </div>

          <Link to="/candidate/interviews" className="btn btn-secondary">
            My interviews
          </Link>
        </div>
      </div>

      {!isEventEnded && (
        <div
          className="schedule-workspace-card"
          style={{ marginBottom: "var(--space-6)" }}
        >
          <div className="schedule-workspace-header">
            <div className="schedule-workspace-title-wrap">
              <span className="workspace-icon-badge" aria-hidden="true">
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
              </span>
              <div>
                <h2 className="schedule-workspace-title">Book interview</h2>
                <p className="schedule-workspace-subtitle">
                  1. Choose a round &middot; 2. Hold an open slot &middot; 3.
                  Confirm before the hold expires ({event.timeZone}).
                </p>
              </div>
            </div>

            {USE_MOCKS && (
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "var(--space-2)",
                  fontSize: "var(--font-size-xs)",
                  color: "var(--color-text-muted)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={shortHoldDemo}
                  onChange={(e) => handleShortHoldToggle(e.target.checked)}
                />
                Short 10s hold (demo)
              </label>
            )}
          </div>

          <AlertBanner
            type="error"
            message={bookingError}
            autoHideMs={0}
            onClose={clearBookingError}
          />
          <AlertBanner
            type="success"
            message={bookingSuccess}
            onClose={clearBookingSuccess}
          />

          {bookingSuccess && (
            <div style={{ marginBottom: "var(--space-4)" }}>
              <Link to="/candidate/interviews" className="btn btn-secondary">
                View My interviews
              </Link>
            </div>
          )}

          {activeHold && (
            <div className="hold-banner" role="status" aria-live="polite">
              <div
                className="schedule-summary-bar"
                style={{ marginBottom: "var(--space-2)" }}
              >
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
                    <strong style={{ color: "var(--color-text)" }}>
                      Held slot
                      {activeHold.roundId ? ` (${activeHold.roundId})` : ""}:{" "}
                      {activeHold.startTime && activeHold.endTime
                        ? formatSlotDateTimeInZone(
                            activeHold.startTime,
                            activeHold.endTime,
                            event.timeZone
                          )
                        : `Slot #${activeHold.availabilityId}`}
                    </strong>
                    <span className="meta-pill room-badge-assigned">
                      Expires in {formatCountdown(remainingMs)}
                    </span>
                  </div>
                </div>
                <div className="form-actions-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={confirming || releasingHold}
                    onClick={handleConfirmHold}
                  >
                    {confirming
                      ? "Confirming..."
                      : hadConfirmNetworkError
                        ? "Retry confirm"
                        : "Confirm booking"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={confirming || releasingHold}
                    onClick={handleReleaseHold}
                  >
                    {releasingHold ? "Releasing..." : "Release hold"}
                  </button>
                </div>
              </div>
              <p className="form-hint">
                Release the hold to choose a different time, or wait for it to
                expire automatically.
              </p>
            </div>
          )}

          {roundsLoading ? (
            <LoadingState message="Loading interview rounds..." />
          ) : roundsError ? (
            <ErrorState message={roundsError} onRetry={loadRoundsAndBookings} />
          ) : rounds.length === 0 ? (
            <EmptyState message="No interview rounds have been configured for this event yet." />
          ) : (
            <div>
              <div
                className="form-field"
                style={{ maxWidth: "22rem", marginBottom: "var(--space-4)" }}
              >
                <label className="form-label" htmlFor="booking-round-select">
                  Interview round
                </label>
                <select
                  id="booking-round-select"
                  className="form-select"
                  value={selectedRoundId}
                  onChange={(e) => {
                    setSelectedRoundId(e.target.value);
                    setBookingError("");
                  }}
                >
                  {rounds.map((r) => (
                    <option key={r.roundId} value={r.roundId}>
                      #{r.order} &middot; {r.roundId} ({r.durationMinutes} min)
                    </option>
                  ))}
                </select>
              </div>

              {isRoundAlreadyBooked ? (
                <div className="empty-inline">
                  <p style={{ marginTop: 0 }}>
                    You already have a confirmed booking for{" "}
                    <strong>{selectedRound?.roundId}</strong>.
                  </p>
                  <Link
                    to="/candidate/interviews"
                    className="btn btn-secondary"
                  >
                    View My interviews
                  </Link>
                </div>
              ) : slotsLoading ? (
                <LoadingState message="Loading available slots..." />
              ) : slotsError ? (
                <ErrorState
                  message={slotsError}
                  onRetry={() => loadBookingData()}
                />
              ) : groupedBookableSlots.length === 0 ? (
                <EmptyState message="No open interview slots are available for this round right now." />
              ) : (
                groupedBookableSlots.map((group) => (
                  <div key={group.key} className="schedule-day-group">
                    <h3 className="schedule-day-title">{group.heading}</h3>
                    <div className="config-list">
                      {group.items.map((slot) => {
                        const slotKey = `${slot.availabilityId}-${slot.startTime}`;
                        const isThisHeld =
                          activeHold &&
                          String(activeHold.availabilityId) ===
                            String(slot.availabilityId) &&
                          activeHold.startTime === slot.startTime;
                        const hasOtherHold = Boolean(activeHold) && !isThisHeld;
                        const overlapsBooking = myBookings.some(
                          (b) =>
                            b.status === "confirmed" &&
                            Date.parse(b.startTime) < Date.parse(slot.endTime) &&
                            Date.parse(b.endTime) > Date.parse(slot.startTime)
                        );
                        const isDisabled =
                          Boolean(holdingSlotKey) ||
                          confirming ||
                          releasingHold ||
                          Boolean(activeHold) ||
                          overlapsBooking;

                        return (
                          <div key={slotKey} className="assignment-row">
                            <div>
                              <span className="schedule-time-pill">
                                {formatTimeRangeInZone(
                                  slot.startTime,
                                  slot.endTime,
                                  event.timeZone
                                )}
                              </span>
                              {hasOtherHold && (
                                <p
                                  className="event-meta"
                                  style={{ marginTop: "var(--space-1)" }}
                                >
                                  Confirm or release your current hold to book
                                  this slot.
                                </p>
                              )}
                              {overlapsBooking && !hasOtherHold && (
                                <p
                                  className="event-meta"
                                  style={{ marginTop: "var(--space-1)" }}
                                >
                                  You already have an interview at this time.
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={isDisabled}
                              onClick={() => handleHoldSlot(slot)}
                            >
                              {holdingSlotKey === slotKey
                                ? "Holding..."
                                : isThisHeld
                                  ? "Held"
                                  : "Hold slot"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      <div style={{ marginBottom: "var(--space-3)" }}>
        <h2 className="card-title" style={{ margin: 0 }}>
          Your availability
        </h2>
        {!isEventEnded && (
          <p
            className="page-description"
            style={{ marginTop: "var(--space-1)" }}
          >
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
