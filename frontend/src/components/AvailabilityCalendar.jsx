import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import {
  formatDisplayDate,
  formatDisplayDateFromIso,
} from "../utils/dateFormat";
import { getBrowserTimeZone } from "../utils/timezone";
import { AlertBanner } from "./AlertBanner";
import { ConfirmModal } from "./ConfirmModal";
import { EmptyState, ErrorState, LoadingState } from "./StatusViews";

function toLocalDateTimeInput(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

function formatSlotRange(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const datePart = formatDisplayDateFromIso(startIso);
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

function isSameDayOrMidnightEnd(startDate, endDate) {
  const sameDay =
    startDate.getFullYear() === endDate.getFullYear() &&
    startDate.getMonth() === endDate.getMonth() &&
    startDate.getDate() === endDate.getDate();

  if (sameDay) {
    return true;
  }

  const nextDayMidnight = new Date(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate() + 1,
    0,
    0,
    0,
    0
  );
  return endDate.getTime() === nextDayMidnight.getTime();
}

function getDatePartsInZone(date, timeZone) {
  const opts = timeZone ? { timeZone } : {};
  const ymd = new Intl.DateTimeFormat("en-CA", {
    ...opts,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const hms = new Intl.DateTimeFormat("en-GB", {
    ...opts,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return { ymd, hms };
}

function nextYmd(ymd) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function isWithinEventRange(startDate, endDate, minDate, maxDate, timeZone) {
  if (!minDate || !maxDate) return true;
  try {
    const startParts = getDatePartsInZone(startDate, timeZone);
    const endParts = getDatePartsInZone(endDate, timeZone);

    if (startParts.ymd < minDate || startParts.ymd > maxDate) {
      return false;
    }

    if (endParts.ymd <= maxDate) {
      return true;
    }

    return endParts.ymd === nextYmd(maxDate) && endParts.hms === "00:00:00";
  } catch {
    return true;
  }
}

function formatDayHeader(arg) {
  const date = arg.date;
  const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
  const day = date.getDate();
  const month = date.getMonth() + 1;
  return `${weekday} ${day}/${month}`;
}

function renderEventContent(eventInfo) {
  const { start, end, title } = eventInfo.event;
  const durationMinutes =
    start && end ? (end.getTime() - start.getTime()) / 60000 : 60;
  const isShort = durationMinutes < 60 && eventInfo.view.type !== "listWeek";
  const timeText = eventInfo.timeText;
  const fullTooltip = timeText ? `${timeText} — ${title}` : title;

  return (
    <div className="fc-slot-content" title={fullTooltip}>
      {isShort ? (
        <span>{timeText}</span>
      ) : (
        <span>
          {timeText ? `${timeText} ` : ""}
          {title}
        </span>
      )}
    </div>
  );
}

export function AvailabilityCalendar({
  loadSlots,
  createSlot,
  deleteSlot,
  initialDate,
  minDate,
  maxDate,
  eventTimeZone,
  readOnly = false,
  emptyMessage = "No availability slots yet. Drag on the calendar or use the form to add your first slot.",
  timezoneNote = "",
}) {
  const calendarRef = useRef(null);
  const formRef = useRef(null);

  const localTimeZone = useMemo(() => getBrowserTimeZone(), []);

  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 720 : false
  );

  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [startInput, setStartInput] = useState("");
  const [endInput, setEndInput] = useState("");
  const [fromDrag, setFromDrag] = useState(false);

  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");

  const [slotToDelete, setSlotToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const clearActionError = useCallback(() => setActionError(""), []);
  const clearActionSuccess = useCallback(() => setActionSuccess(""), []);

  const loadAvailability = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) {
        setLoading(true);
      }
      setLoadError("");
      try {
        const data = await loadSlots();
        setSlots(data.availability || []);
      } catch (err) {
        if (!silent) {
          setLoadError(err.message || "Could not load availability.");
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [loadSlots]
  );

  useEffect(() => {
    loadAvailability();
  }, [loadAvailability]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 719px)");
    const handleChange = (event) => {
      const mobile = event.matches;
      setIsMobile(mobile);
      const calApi = calendarRef.current?.getApi();
      if (calApi) {
        calApi.changeView(mobile ? "listWeek" : "timeGridWeek");
      }
    };
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  const events = useMemo(() => {
    const now = Date.now();
    return slots.map((slot) => {
      const isPast = Date.parse(slot.startTime) <= now;
      return {
        id: String(slot.id),
        title: isPast ? "Past slot" : "Available",
        start: slot.startTime,
        end: slot.endTime,
        classNames: [
          isPast || readOnly ? "fc-event-past-slot" : "fc-event-future-slot",
        ],
        extendedProps: { slot, isPast },
      };
    });
  }, [slots, readOnly]);

  function resetFormAndSelection() {
    setStartInput("");
    setEndInput("");
    setFromDrag(false);
    calendarRef.current?.getApi().unselect();
  }

  function handleCalendarSelect(selectInfo) {
    setActionError("");
    setActionSuccess("");

    if (readOnly) {
      selectInfo.view.calendar.unselect();
      return;
    }

    if (selectInfo.start.getTime() <= Date.now()) {
      setActionError("You cannot add availability in the past.");
      selectInfo.view.calendar.unselect();
      return;
    }

    if (!isSameDayOrMidnightEnd(selectInfo.start, selectInfo.end)) {
      setActionError("Start and end must be on the same day");
      selectInfo.view.calendar.unselect();
      return;
    }

    if (
      minDate &&
      maxDate &&
      !isWithinEventRange(
        selectInfo.start,
        selectInfo.end,
        minDate,
        maxDate,
        eventTimeZone
      )
    ) {
      setActionError(
        `Choose a time between ${formatDisplayDate(minDate)} and ${formatDisplayDate(maxDate)}.`
      );
      selectInfo.view.calendar.unselect();
      return;
    }

    setStartInput(toLocalDateTimeInput(selectInfo.start));
    setEndInput(toLocalDateTimeInput(selectInfo.end));
    setFromDrag(true);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function handleCancelSelection() {
    resetFormAndSelection();
    setActionError("");
    setActionSuccess("");
  }

  async function handleCreateSubmit(event) {
    event.preventDefault();
    setActionError("");
    setActionSuccess("");

    if (!startInput || !endInput) {
      setActionError("Please choose both a start and end time.");
      return;
    }

    const startDate = new Date(startInput);
    const endDate = new Date(endInput);

    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      setActionError("Please enter valid dates and times.");
      return;
    }

    if (startDate.getTime() <= Date.now()) {
      setActionError("You cannot add availability in the past.");
      return;
    }

    if (endDate.getTime() <= startDate.getTime()) {
      setActionError("End time must be later than start time.");
      return;
    }

    if (!isSameDayOrMidnightEnd(startDate, endDate)) {
      setActionError("Start and end must be on the same day");
      return;
    }

    if (
      minDate &&
      maxDate &&
      !isWithinEventRange(startDate, endDate, minDate, maxDate, eventTimeZone)
    ) {
      setActionError(
        `Choose a time between ${formatDisplayDate(minDate)} and ${formatDisplayDate(maxDate)}.`
      );
      return;
    }

    setSaving(true);
    try {
      const data = await createSlot({
        startTime: startDate.toISOString(),
        endTime: endDate.toISOString(),
      });
      setSlots((prev) =>
        [...prev, data.availability].sort(
          (a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)
        )
      );
      resetFormAndSelection();
      setActionSuccess(data.message || "Availability created successfully.");
    } catch (err) {
      setActionError(err.message || "Could not create availability.");
      if (err.status === 409) {
        resetFormAndSelection();
        await loadAvailability({ silent: true });
      } else if (err.status === 404) {
        await loadAvailability({ silent: true });
      }
    } finally {
      setSaving(false);
    }
  }

  function handleEventClick(clickInfo) {
    setActionError("");
    setActionSuccess("");

    if (readOnly) {
      return;
    }

    const { slot, isPast } = clickInfo.event.extendedProps;
    if (isPast) {
      setActionError("Past availability slots cannot be deleted.");
      return;
    }
    setSlotToDelete(slot);
  }

  async function handleConfirmDelete() {
    if (!slotToDelete) return;
    setDeleting(true);
    setActionError("");
    setActionSuccess("");

    try {
      const data = await deleteSlot(slotToDelete.id);
      setSlots((prev) => prev.filter((s) => s.id !== slotToDelete.id));
      setSlotToDelete(null);
      setActionSuccess(data.message || "Availability deleted successfully.");
    } catch (err) {
      setActionError(err.message || "Could not delete availability.");
      if (err.status === 404 || err.status === 409) {
        await loadAvailability({ silent: true });
      }
      setSlotToDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return <LoadingState message="Loading availability..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={() => loadAvailability()} />
      </div>
    );
  }

  return (
    <div>
      <div style={{ marginBottom: "var(--space-4)" }}>
        <span className="availability-tz">
          Your timezone: {localTimeZone}
        </span>
        {timezoneNote && (
          <div className="warning-inline" style={{ marginTop: "var(--space-2)" }}>
            {timezoneNote}
          </div>
        )}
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

      {slots.length === 0 && (
        <div style={{ marginBottom: "var(--space-4)" }}>
          <EmptyState message={emptyMessage} />
        </div>
      )}

      <div
        className={readOnly ? undefined : "availability-grid"}
      >
        <div className="card">
          <FullCalendar
            ref={calendarRef}
            plugins={[timeGridPlugin, listPlugin, interactionPlugin]}
            initialView={isMobile ? "listWeek" : "timeGridWeek"}
            initialDate={initialDate || undefined}
            headerToolbar={{
              left: "prev,next today",
              center: "title",
              right: isMobile ? "listWeek,timeGridDay" : "timeGridWeek,listWeek",
            }}
            timeZone="local"
            allDaySlot={false}
            scrollTime="08:00:00"
            height={isMobile ? "auto" : 560}
            dayHeaderContent={formatDayHeader}
            selectable={!readOnly}
            selectMirror={!readOnly}
            unselectAuto={false}
            selectAllow={(selectInfo) =>
              !readOnly &&
              selectInfo.start.getTime() > Date.now() &&
              isSameDayOrMidnightEnd(selectInfo.start, selectInfo.end) &&
              isWithinEventRange(
                selectInfo.start,
                selectInfo.end,
                minDate,
                maxDate,
                eventTimeZone
              )
            }
            select={handleCalendarSelect}
            editable={false}
            eventStartEditable={false}
            eventDurationEditable={false}
            events={events}
            eventContent={renderEventContent}
            eventClick={handleEventClick}
            nowIndicator
          />
        </div>

        {!readOnly && (
          <div className="card" ref={formRef}>
            <h2 className="card-title">
              {fromDrag ? "Review selected slot" : "Add availability slot"}
            </h2>
            <p className="form-hint" style={{ marginBottom: "var(--space-4)" }}>
              {fromDrag
                ? "Adjust the selected times below or cancel."
                : "Times are shown in your local timezone. Keyboard users can add slots directly using the date and time fields below."}
            </p>

            <form className="form-stack" onSubmit={handleCreateSubmit}>
              <div className="form-field">
                <label className="form-label" htmlFor="slot-start">
                  Start time
                </label>
                <input
                  id="slot-start"
                  className="form-input"
                  type="datetime-local"
                  value={startInput}
                  onChange={(e) => {
                    setStartInput(e.target.value);
                    setActionError("");
                    setActionSuccess("");
                  }}
                  required
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="slot-end">
                  End time
                </label>
                <input
                  id="slot-end"
                  className="form-input"
                  type="datetime-local"
                  value={endInput}
                  onChange={(e) => {
                    setEndInput(e.target.value);
                    setActionError("");
                    setActionSuccess("");
                  }}
                  required
                />
              </div>

              <div className="form-actions-row">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={saving}
                >
                  {saving ? "Saving..." : "Save slot"}
                </button>

                {(fromDrag || startInput || endInput) && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleCancelSelection}
                    disabled={saving}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(slotToDelete)}
        title="Delete availability slot?"
        message={
          slotToDelete
            ? formatSlotRange(slotToDelete.startTime, slotToDelete.endTime)
            : ""
        }
        confirmLabel={deleting ? "Deleting..." : "Delete slot"}
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setSlotToDelete(null)}
      />
    </div>
  );
}
