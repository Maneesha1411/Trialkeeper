import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, USE_MOCKS } from "../api/client";
import { AlertBanner } from "../components/AlertBanner";
import { ConfirmModal } from "../components/ConfirmModal";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import {
  formatDisplayDateFromIso,
  formatDisplayDateRange,
  formatDisplayDateTime,
} from "../utils/dateFormat";

const DAYS_ORDER = [
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
];

const DAY_LABELS = {
  MONDAY: "Monday",
  TUESDAY: "Tuesday",
  WEDNESDAY: "Wednesday",
  THURSDAY: "Thursday",
  FRIDAY: "Friday",
  SATURDAY: "Saturday",
  SUNDAY: "Sunday",
};

function formatHhMm(timeStr) {
  return typeof timeStr === "string" ? timeStr.slice(0, 5) : "";
}

function toMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== "string") return null;
  const [h, m] = hhmm.slice(0, 5).split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

function getNextRoundOrder(roundsList) {
  if (!roundsList || roundsList.length === 0) return 1;
  return Math.max(...roundsList.map((r) => Number(r.order) || 0)) + 1;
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

export function EventDetailPage() {
  const { id: eventId } = useParams();

  const [activeTab, setActiveTab] = useState("overview");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [event, setEvent] = useState(null);
  const [workingHours, setWorkingHours] = useState([]);
  const [rounds, setRounds] = useState([]);
  const [candidates, setCandidates] = useState([]);

  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const clearActionError = useCallback(() => setActionError(""), []);
  const clearActionSuccess = useCallback(() => setActionSuccess(""), []);

  // Overview edit form
  const [editName, setEditName] = useState("");
  const [editTimeZone, setEditTimeZone] = useState("");
  const [editStartDate, setEditStartDate] = useState("");
  const [editEndDate, setEditEndDate] = useState("");
  const [editCandBuffer, setEditCandBuffer] = useState("0");
  const [editIntBuffer, setEditIntBuffer] = useState("0");
  const [savingEvent, setSavingEvent] = useState(false);
  const [togglingActive, setTogglingActive] = useState(false);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);

  // Working hours form
  const [whDay, setWhDay] = useState("MONDAY");
  const [whStart, setWhStart] = useState("09:00");
  const [whEnd, setWhEnd] = useState("17:00");
  const [savingWh, setSavingWh] = useState(false);
  const [whToDelete, setWhToDelete] = useState(null);
  const [deletingWh, setDeletingWh] = useState(false);

  // Rounds form (add or edit)
  const [editingRoundId, setEditingRoundId] = useState(null);
  const [roundIdInput, setRoundIdInput] = useState("");
  const [roundOrder, setRoundOrder] = useState("1");
  const [roundDuration, setRoundDuration] = useState("45");
  const [roundSkills, setRoundSkills] = useState([]);
  const [roundSkillInput, setRoundSkillInput] = useState("");
  const [roundSkillError, setRoundSkillError] = useState("");
  const [savingRound, setSavingRound] = useState(false);
  const [roundToDelete, setRoundToDelete] = useState(null);
  const [deletingRound, setDeletingRound] = useState(false);

  // Candidates search & enrol
  const [candidateSearch, setCandidateSearch] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searchingCandidates, setSearchingCandidates] = useState(false);
  const [searchError, setSearchError] = useState("");
  const searchRequestIdRef = useRef(0);
  const [enrollingCandidateId, setEnrollingCandidateId] = useState(null);
  const [candidateToRemove, setCandidateToRemove] = useState(null);
  const [removingCandidate, setRemovingCandidate] = useState(false);

  // Event bookings tab
  const [eventBookings, setEventBookings] = useState([]);
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const [bookingsError, setBookingsError] = useState("");
  const [eventBookingToCancel, setEventBookingToCancel] = useState(null);
  const [cancellingEventBooking, setCancellingEventBooking] = useState(false);
  const [copiedBookingLink, setCopiedBookingLink] = useState(false);

  // Schedule generation & persistence state
  const isMountedRef = useRef(true);
  const scheduleRequestIdRef = useRef(0);
  const activeEventIdRef = useRef(eventId);
  activeEventIdRef.current = eventId;
  const [generatingSchedule, setGeneratingSchedule] = useState(false);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleResult, setScheduleResult] = useState(null);
  const [scheduleHistory, setScheduleHistory] = useState([]);
  const [scheduleError, setScheduleError] = useState("");
  const [scheduleActionBusy, setScheduleActionBusy] = useState("");
  const [scheduleActionSuccess, setScheduleActionSuccess] = useState("");
  const [scheduleActionError, setScheduleActionError] = useState("");
  const [publishConflicts, setPublishConflicts] = useState([]);
  const [confirmDiscardSchedule, setConfirmDiscardSchedule] = useState(false);
  const [confirmPublishSchedule, setConfirmPublishSchedule] = useState(false);
  const [scheduleStale, setScheduleStale] = useState(false);
  const [roomOptionsByAssignment, setRoomOptionsByAssignment] = useState({});
  const [updatingRoomByAssignment, setUpdatingRoomByAssignment] = useState({});
  const roomFetchReqIdRef = useRef({});
  const tabListRef = useRef(null);
  const tabRefs = useRef({});
  const hasPendingRoomUpdates = useMemo(
    () => Object.values(updatingRoomByAssignment).some(Boolean),
    [updatingRoomByAssignment]
  );
  const [mockScenario, setMockScenario] = useState(() => {
    try {
      return (
        sessionStorage.getItem("trialkeeper_mock_schedule_scenario") || "success"
      );
    } catch {
      return "success";
    }
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const listEl = tabListRef.current;
    const activeEl = tabRefs.current[activeTab];
    if (!listEl || !activeEl) return;
    const elLeft = activeEl.offsetLeft;
    const elRight = elLeft + activeEl.offsetWidth;
    const viewLeft = listEl.scrollLeft;
    const viewRight = viewLeft + listEl.clientWidth;
    if (elLeft < viewLeft) {
      listEl.scrollTo({ left: Math.max(0, elLeft - 8) });
    } else if (elRight > viewRight) {
      listEl.scrollTo({ left: elRight - listEl.clientWidth + 8 });
    }
  }, [activeTab]);

  const syncOverviewForm = useCallback((ev) => {
    setEditName(ev.name || "");
    setEditTimeZone(ev.timeZone || "Asia/Kolkata");
    setEditStartDate(ev.startDate || "");
    setEditEndDate(ev.endDate || "");
    setEditCandBuffer(String(ev.candidateBufferMinutes ?? 0));
    setEditIntBuffer(String(ev.interviewerBufferMinutes ?? 0));
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [evRes, whRes, roundRes, candRes] = await Promise.all([
        api.getEventById(eventId),
        api.getWorkingHours(eventId),
        api.getRounds(eventId),
        api.getEventCandidates(eventId),
      ]);
      setEvent(evRes.event);
      syncOverviewForm(evRes.event);
      setWorkingHours(whRes.workingHours);
      setRounds(roundRes.rounds);
      setRoundOrder(String(getNextRoundOrder(roundRes.rounds)));
      setCandidates(candRes.candidates);
    } catch (err) {
      setLoadError(err.message || "Could not load event details.");
    } finally {
      setLoading(false);
    }
  }, [eventId, syncOverviewForm]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const loadEventBookings = useCallback(async () => {
    setBookingsLoading(true);
    setBookingsError("");
    try {
      const data = await api.getEventBookings(eventId, "all");
      if (!isMountedRef.current) return;
      setEventBookings(data.bookings);
    } catch (err) {
      if (!isMountedRef.current) return;
      setBookingsError(err.message || "Could not load event bookings.");
    } finally {
      if (isMountedRef.current) {
        setBookingsLoading(false);
      }
    }
  }, [eventId]);

  const loadScheduleState = useCallback(async () => {
    const reqId = ++scheduleRequestIdRef.current;
    const targetEventId = eventId;
    setScheduleLoading(true);
    setScheduleError("");
    try {
      const [latestRes, historyRes] = await Promise.all([
        api.getLatestDraftSchedule(targetEventId),
        api.getEventSchedules(targetEventId),
      ]);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setScheduleResult(latestRes.schedule);
      setScheduleHistory(historyRes.schedules);
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setScheduleError(err.message || "Could not load saved schedules.");
    } finally {
      if (
        isMountedRef.current &&
        reqId === scheduleRequestIdRef.current &&
        activeEventIdRef.current === targetEventId
      ) {
        setScheduleLoading(false);
      }
    }
  }, [eventId]);

  useEffect(() => {
    setScheduleResult(null);
    setScheduleHistory([]);
    setScheduleError("");
    setScheduleActionBusy("");
    setScheduleActionSuccess("");
    setScheduleActionError("");
    setPublishConflicts([]);
    setConfirmDiscardSchedule(false);
    setConfirmPublishSchedule(false);
    setScheduleStale(false);
    setGeneratingSchedule(false);
    setRoomOptionsByAssignment({});
    setUpdatingRoomByAssignment({});
    roomFetchReqIdRef.current = {};

    loadScheduleState();

    return () => {
      scheduleRequestIdRef.current += 1;
    };
  }, [loadScheduleState]);

  useEffect(() => {
    if (activeTab === "bookings") {
      loadEventBookings();
    }
  }, [activeTab, loadEventBookings]);

  const sortedWorkingHours = useMemo(() => {
    return [...workingHours].sort((a, b) => {
      const dayDiff =
        DAYS_ORDER.indexOf(a.dayOfWeek) - DAYS_ORDER.indexOf(b.dayOfWeek);
      if (dayDiff !== 0) return dayDiff;
      return formatHhMm(a.startTime).localeCompare(formatHhMm(b.startTime));
    });
  }, [workingHours]);

  const workingHourOverlap = useMemo(() => {
    const startMin = toMinutes(whStart);
    const endMin = toMinutes(whEnd);
    if (startMin === null || endMin === null || endMin <= startMin) {
      return false;
    }
    return workingHours.some((wh) => {
      if (wh.dayOfWeek !== whDay) return false;
      const existingStart = toMinutes(wh.startTime);
      const existingEnd = toMinutes(wh.endTime);
      return existingStart < endMin && existingEnd > startMin;
    });
  }, [workingHours, whDay, whStart, whEnd]);

  const sortedRounds = useMemo(() => {
    return [...rounds].sort((a, b) => a.order - b.order);
  }, [rounds]);

  const candidateNameById = useMemo(() => {
    const map = new Map();
    for (const c of candidates) {
      map.set(String(c.candidateId), c.name);
    }
    return map;
  }, [candidates]);

  const scheduleBlockers = useMemo(() => {
    if (!event) return [];
    const reasons = [];
    if (!event.isActive) reasons.push("the event is inactive");
    if (workingHours.length === 0) reasons.push("working hours are missing");
    if (rounds.length === 0) reasons.push("rounds are missing");
    if (candidates.length === 0) reasons.push("candidates are missing");
    return reasons;
  }, [event, workingHours.length, rounds.length, candidates.length]);

  const groupedSchedule = useMemo(() => {
    if (!scheduleResult?.schedule?.length || !event) return [];
    const sorted = [...scheduleResult.schedule].sort(
      (a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)
    );
    const groups = [];
    const byKey = new Map();
    for (const item of sorted) {
      const key = getEventDayKey(item.startTime, event.timeZone);
      let group = byKey.get(key);
      if (!group) {
        group = {
          key,
          heading: formatDayHeading(item.startTime, event.timeZone),
          items: [],
        };
        byKey.set(key, group);
        groups.push(group);
      }
      group.items.push(item);
    }
    return groups;
  }, [scheduleResult, event]);

  const markScheduleStaleIfNeeded = useCallback(() => {
    setScheduleStale((prev) => (scheduleResult ? true : prev));
  }, [scheduleResult]);

  // Overview handlers
  async function handleSaveOverview(e) {
    e.preventDefault();
    setActionError("");
    setActionSuccess("");

    if (!editName.trim()) {
      setActionError("Event name is required.");
      return;
    }
    if (!editTimeZone.trim()) {
      setActionError("Timezone is required.");
      return;
    }
    if (!editStartDate || !editEndDate) {
      setActionError("Start date and end date are required.");
      return;
    }
    if (editEndDate < editStartDate) {
      setActionError("End date must be on or after start date.");
      return;
    }

    const candBuf = Number(editCandBuffer);
    const intBuf = Number(editIntBuffer);
    if (
      !Number.isInteger(candBuf) ||
      candBuf < 0 ||
      !Number.isInteger(intBuf) ||
      intBuf < 0
    ) {
      setActionError("Buffer minutes must be non-negative whole numbers.");
      return;
    }

    const changes = {};
    if (editName.trim() !== event.name) changes.name = editName.trim();
    if (editTimeZone.trim() !== event.timeZone) {
      changes.timeZone = editTimeZone.trim();
    }
    if (editStartDate !== event.startDate) changes.startDate = editStartDate;
    if (editEndDate !== event.endDate) changes.endDate = editEndDate;
    if (candBuf !== event.candidateBufferMinutes) {
      changes.candidateBufferMinutes = candBuf;
    }
    if (intBuf !== event.interviewerBufferMinutes) {
      changes.interviewerBufferMinutes = intBuf;
    }

    if (Object.keys(changes).length === 0) {
      setActionSuccess("No changes to save.");
      return;
    }

    setSavingEvent(true);
    try {
      const data = await api.updateEvent(eventId, changes);
      setEvent(data.event);
      syncOverviewForm(data.event);
      markScheduleStaleIfNeeded();
      setActionSuccess("Event details updated.");
    } catch (err) {
      setActionError(err.message || "Could not update event.");
    } finally {
      setSavingEvent(false);
    }
  }

  async function applyActiveChange(nextActive) {
    setTogglingActive(true);
    setActionError("");
    setActionSuccess("");
    try {
      const data = await api.updateEvent(eventId, { isActive: nextActive });
      setEvent(data.event);
      markScheduleStaleIfNeeded();
      setActionSuccess(
        nextActive ? "Event activated." : "Event deactivated."
      );
      setConfirmDeactivate(false);
    } catch (err) {
      setActionError(err.message || "Could not update event status.");
      setConfirmDeactivate(false);
    } finally {
      setTogglingActive(false);
    }
  }

  // Working hours handlers
  async function handleAddWorkingHour(e) {
    e.preventDefault();
    setActionError("");
    setActionSuccess("");

    const startMin = toMinutes(whStart);
    const endMin = toMinutes(whEnd);
    if (startMin === null || endMin === null) {
      setActionError("Please enter valid start and end times.");
      return;
    }
    if (endMin <= startMin) {
      setActionError("End time must be later than start time.");
      return;
    }

    setSavingWh(true);
    try {
      const data = await api.createWorkingHour(eventId, {
        dayOfWeek: whDay,
        startTime: whStart.slice(0, 5),
        endTime: whEnd.slice(0, 5),
      });
      setWorkingHours((prev) => [...prev, data.workingHour]);
      markScheduleStaleIfNeeded();
      setActionSuccess("Working hour added.");
    } catch (err) {
      setActionError(err.message || "Could not add working hour.");
    } finally {
      setSavingWh(false);
    }
  }

  async function handleDeleteWorkingHour() {
    if (!whToDelete) return;
    setDeletingWh(true);
    setActionError("");
    setActionSuccess("");
    try {
      await api.deleteWorkingHour(eventId, whToDelete.id);
      setWorkingHours((prev) => prev.filter((w) => w.id !== whToDelete.id));
      markScheduleStaleIfNeeded();
      setWhToDelete(null);
      setActionSuccess("Working hour deleted.");
    } catch (err) {
      setActionError(err.message || "Could not delete working hour.");
      setWhToDelete(null);
    } finally {
      setDeletingWh(false);
    }
  }

  // Rounds handlers
  function resetRoundForm(roundsList = rounds) {
    setEditingRoundId(null);
    setRoundIdInput("");
    setRoundOrder(String(getNextRoundOrder(roundsList)));
    setRoundDuration("45");
    setRoundSkills([]);
    setRoundSkillInput("");
    setRoundSkillError("");
  }

  function startEditRound(round) {
    clearActionError();
    clearActionSuccess();
    setEditingRoundId(round.roundId);
    setRoundIdInput(round.roundId);
    setRoundOrder(String(round.order));
    setRoundDuration(String(round.durationMinutes));
    setRoundSkills([...(round.requiredSkills || [])]);
    setRoundSkillInput("");
    setRoundSkillError("");
  }

  function handleAddRoundSkill() {
    setRoundSkillError("");
    const trimmed = roundSkillInput.trim();
    if (!trimmed) {
      setRoundSkillError("Enter a skill before adding.");
      return;
    }
    if (trimmed.length > 100) {
      setRoundSkillError("Each skill must be at most 100 characters.");
      return;
    }
    if (roundSkills.length >= 50) {
      setRoundSkillError("At most 50 skills can be added.");
      return;
    }
    if (roundSkills.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      setRoundSkillError(`"${trimmed}" is already added.`);
      return;
    }
    setRoundSkills((prev) => [...prev, trimmed]);
    setRoundSkillInput("");
  }

  async function handleSaveRound(e) {
    e.preventDefault();
    setActionError("");
    setActionSuccess("");

    const orderNum = Number(roundOrder);
    const durationNum = Number(roundDuration);
    if (!Number.isInteger(orderNum) || orderNum < 1) {
      setActionError("Round order must be a positive whole number.");
      return;
    }
    if (!Number.isInteger(durationNum) || durationNum < 1) {
      setActionError("Duration must be a positive whole number.");
      return;
    }

    if (editingRoundId) {
      const existing = rounds.find((r) => r.roundId === editingRoundId);
      if (!existing) return;

      const changes = {};
      if (orderNum !== existing.order) changes.order = orderNum;
      if (durationNum !== existing.durationMinutes) {
        changes.durationMinutes = durationNum;
      }
      if (!arraysEqual(roundSkills, existing.requiredSkills || [])) {
        changes.requiredSkills = roundSkills;
      }

      if (Object.keys(changes).length === 0) {
        setActionSuccess("No round changes to save.");
        return;
      }

      setSavingRound(true);
      try {
        const data = await api.updateRound(eventId, editingRoundId, changes);
        const nextRounds = rounds.map((r) =>
          r.roundId === editingRoundId ? data.round : r
        );
        setRounds(nextRounds);
        markScheduleStaleIfNeeded();
        resetRoundForm(nextRounds);
        setActionSuccess("Round updated.");
      } catch (err) {
        setActionError(err.message || "Could not update round.");
      } finally {
        setSavingRound(false);
      }
      return;
    }

    if (!roundIdInput.trim()) {
      setActionError("Round name is required.");
      return;
    }

    setSavingRound(true);
    try {
      const data = await api.createRound(eventId, {
        roundId: roundIdInput.trim(),
        order: orderNum,
        durationMinutes: durationNum,
        requiredSkills: roundSkills,
      });
      const nextRounds = [...rounds, data.round];
      setRounds(nextRounds);
      markScheduleStaleIfNeeded();
      resetRoundForm(nextRounds);
      setActionSuccess("Round added.");
    } catch (err) {
      setActionError(err.message || "Could not add round.");
    } finally {
      setSavingRound(false);
    }
  }

  async function handleDeleteRound() {
    if (!roundToDelete) return;
    setDeletingRound(true);
    setActionError("");
    setActionSuccess("");
    try {
      await api.deleteRound(eventId, roundToDelete.roundId);
      const nextRounds = rounds.filter(
        (r) => r.roundId !== roundToDelete.roundId
      );
      setRounds(nextRounds);
      markScheduleStaleIfNeeded();
      if (editingRoundId === roundToDelete.roundId) {
        resetRoundForm(nextRounds);
      } else if (!editingRoundId) {
        setRoundOrder(String(getNextRoundOrder(nextRounds)));
      }
      setRoundToDelete(null);
      setActionSuccess("Round deleted.");
    } catch (err) {
      setActionError(err.message || "Could not delete round.");
      setRoundToDelete(null);
    } finally {
      setDeletingRound(false);
    }
  }

  // Candidates handlers
  useEffect(() => {
    const trimmed = candidateSearch.trim();
    if (trimmed.length < 2) {
      searchRequestIdRef.current += 1;
      setSearchResults([]);
      setSearchingCandidates(false);
      setSearchError("");
      return;
    }

    const requestId = ++searchRequestIdRef.current;
    setSearchingCandidates(true);
    setSearchError("");

    const timer = setTimeout(async () => {
      try {
        const data = await api.searchCandidates(trimmed);
        if (!isMountedRef.current || requestId !== searchRequestIdRef.current) {
          return;
        }
        setSearchResults(data.candidates);
      } catch (err) {
        if (!isMountedRef.current || requestId !== searchRequestIdRef.current) {
          return;
        }
        setSearchError(err.message || "Could not search candidates.");
        setSearchResults([]);
      } finally {
        if (isMountedRef.current && requestId === searchRequestIdRef.current) {
          setSearchingCandidates(false);
        }
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [candidateSearch]);

  async function handleEnrollCandidate(candidate) {
    setActionError("");
    setActionSuccess("");
    const candIdStr = String(candidate.id);
    setEnrollingCandidateId(candIdStr);

    try {
      await api.enrollCandidate(eventId, Number(candidate.id));
      const listRes = await api.getEventCandidates(eventId);
      setCandidates(listRes.candidates);
      markScheduleStaleIfNeeded();
      setActionSuccess(`${candidate.name} enrolled.`);
    } catch (err) {
      setActionError(err.message || "Could not enrol candidate.");
    } finally {
      setEnrollingCandidateId(null);
    }
  }

  async function handleRemoveCandidate() {
    if (!candidateToRemove) return;
    setRemovingCandidate(true);
    setActionError("");
    setActionSuccess("");
    try {
      await api.removeCandidate(eventId, candidateToRemove.candidateId);
      setCandidates((prev) =>
        prev.filter((c) => c.candidateId !== candidateToRemove.candidateId)
      );
      markScheduleStaleIfNeeded();
      setCandidateToRemove(null);
      setActionSuccess("Candidate removed from event.");
    } catch (err) {
      setActionError(err.message || "Could not remove candidate.");
      setCandidateToRemove(null);
    } finally {
      setRemovingCandidate(false);
    }
  }

  function handleMockScenarioChange(nextScenario) {
    setMockScenario(nextScenario);
    try {
      sessionStorage.setItem(
        "trialkeeper_mock_schedule_scenario",
        nextScenario
      );
    } catch {
      // Ignore storage errors.
    }
  }

  async function handleGenerateSchedule() {
    if (generatingSchedule || scheduleBlockers.length > 0) return;

    const reqId = ++scheduleRequestIdRef.current;
    const targetEventId = eventId;

    // Clear old result, stale flag, and errors before starting a new request.
    setScheduleResult(null);
    setScheduleError("");
    setScheduleActionSuccess("");
    setScheduleActionError("");
    setPublishConflicts([]);
    setScheduleStale(false);
    setRoomOptionsByAssignment({});
    setUpdatingRoomByAssignment({});
    roomFetchReqIdRef.current = {};
    setGeneratingSchedule(true);

    try {
      const result = await api.generateSchedule(targetEventId);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }

      // POST /api/schedules/generate does not return schedule_assignments.id;
      // fetch the persisted draft by scheduleId so assignments are immediately editable.
      const [persistedRes, historyResult] = await Promise.all([
        api.getScheduleById(result.scheduleId),
        api.getEventSchedules(targetEventId).catch(() => null),
      ]);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setScheduleResult(persistedRes.schedule);
      if (historyResult && Array.isArray(historyResult.schedules)) {
        setScheduleHistory(historyResult.schedules);
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }

      let msg = err.message || "Could not generate schedule.";
      if (err.status === 409 && err.path) {
        const candMatch = /candidates?[^\d]*(\d+)/i.exec(err.path);
        if (candMatch) {
          const candName = candidateNameById.get(String(candMatch[1]));
          if (candName) {
            msg = `${msg} (${candName})`;
          }
        }
      }
      setScheduleError(msg);
    } finally {
      if (
        isMountedRef.current &&
        reqId === scheduleRequestIdRef.current &&
        activeEventIdRef.current === targetEventId
      ) {
        setGeneratingSchedule(false);
      }
    }
  }

  async function handleSelectScheduleVersion(scheduleId) {
    const reqId = ++scheduleRequestIdRef.current;
    const targetEventId = eventId;
    setScheduleActionError("");
    setScheduleActionSuccess("");
    setPublishConflicts([]);
    setRoomOptionsByAssignment({});
    setUpdatingRoomByAssignment({});
    roomFetchReqIdRef.current = {};
    setScheduleLoading(true);
    try {
      const data = await api.getScheduleById(scheduleId);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setScheduleResult(data.schedule);
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setScheduleActionError(err.message || "Could not load selected schedule.");
    } finally {
      if (
        isMountedRef.current &&
        reqId === scheduleRequestIdRef.current &&
        activeEventIdRef.current === targetEventId
      ) {
        setScheduleLoading(false);
      }
    }
  }

  async function loadAssignmentAvailableRooms(scheduleId, assignmentId) {
    const key = String(assignmentId);
    const targetEventId = eventId;
    const nextFetchId = (roomFetchReqIdRef.current[key] || 0) + 1;
    roomFetchReqIdRef.current[key] = nextFetchId;

    setRoomOptionsByAssignment((prev) => ({
      ...prev,
      [key]: {
        status: "loading",
        rooms: prev[key]?.rooms || [],
        error: "",
      },
    }));

    try {
      const data = await api.getAssignmentAvailableRooms(scheduleId, key);
      if (
        !isMountedRef.current ||
        activeEventIdRef.current !== targetEventId ||
        roomFetchReqIdRef.current[key] !== nextFetchId
      ) {
        return;
      }
      setRoomOptionsByAssignment((prev) => ({
        ...prev,
        [key]: {
          status: "loaded",
          rooms: data.rooms,
          error: "",
        },
      }));
    } catch (err) {
      if (
        !isMountedRef.current ||
        activeEventIdRef.current !== targetEventId ||
        roomFetchReqIdRef.current[key] !== nextFetchId
      ) {
        return;
      }
      setRoomOptionsByAssignment((prev) => ({
        ...prev,
        [key]: {
          status: "error",
          rooms: prev[key]?.rooms || [],
          error: err.message || "Could not load available rooms.",
        },
      }));
    }
  }

  async function handleChangeAssignmentRoom(scheduleId, assignmentId, rawRoomId) {
    const key = String(assignmentId);
    if (updatingRoomByAssignment[key] || scheduleActionBusy || generatingSchedule) {
      return;
    }
    const targetEventId = eventId;
    const nextRoomId = rawRoomId === "" ? null : String(rawRoomId);

    setUpdatingRoomByAssignment((prev) => ({ ...prev, [key]: true }));
    setScheduleActionError("");
    setScheduleActionSuccess("");
    setPublishConflicts([]);

    try {
      const res = await api.updateAssignmentRoom(scheduleId, key, nextRoomId);
      if (!isMountedRef.current || activeEventIdRef.current !== targetEventId) {
        return;
      }
      setScheduleResult((prev) => {
        if (!prev || String(prev.scheduleId) !== String(scheduleId)) {
          return prev;
        }
        return {
          ...prev,
          schedule: (prev.schedule || []).map((item) =>
            String(item.id) === key
              ? {
                  ...item,
                  roomId: res.assignment.roomId,
                  roomName: res.assignment.roomName,
                  interviewerName:
                    res.assignment.interviewerName ??
                    item.interviewerName ??
                    null,
                }
              : item
          ),
        };
      });
      // Reset cached room options for other assignments so they re-fetch fresh availability.
      setRoomOptionsByAssignment((prev) =>
        prev[key] ? { [key]: prev[key] } : {}
      );
      setScheduleActionSuccess(res.message || "Assignment room updated.");
      await loadAssignmentAvailableRooms(scheduleId, key);
    } catch (err) {
      if (!isMountedRef.current || activeEventIdRef.current !== targetEventId) {
        return;
      }
      let message = err.message || "Could not update assignment room.";
      if (err.code === "ROOM_CONFLICT") {
        message =
          err.message ||
          "That room is no longer available for this time slot. Available rooms have been refreshed.";
        loadAssignmentAvailableRooms(scheduleId, key);
      } else if (err.code === "ROOM_NOT_FOUND") {
        message = err.message || "Selected room no longer exists.";
        loadAssignmentAvailableRooms(scheduleId, key);
      } else if (err.code === "SCHEDULE_NOT_EDITABLE") {
        message =
          err.message || "Only draft schedules can have their rooms updated.";
      }
      setScheduleActionError(message);
    } finally {
      if (isMountedRef.current && activeEventIdRef.current === targetEventId) {
        setUpdatingRoomByAssignment((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
  }

  async function handleDiscardSchedule() {
    if (
      !scheduleResult?.scheduleId ||
      scheduleActionBusy ||
      scheduleLoading ||
      hasPendingRoomUpdates
    ) {
      return;
    }
    const reqId = ++scheduleRequestIdRef.current;
    const targetEventId = eventId;
    setScheduleActionBusy("discard");
    setScheduleActionError("");
    setScheduleActionSuccess("");
    setPublishConflicts([]);
    try {
      await api.discardSchedule(scheduleResult.scheduleId);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setConfirmDiscardSchedule(false);
      setScheduleActionSuccess("Schedule draft discarded.");
      await loadScheduleState();
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setConfirmDiscardSchedule(false);
      setScheduleActionError(err.message || "Could not discard schedule draft.");
    } finally {
      if (
        isMountedRef.current &&
        activeEventIdRef.current === targetEventId
      ) {
        setScheduleActionBusy("");
      }
    }
  }

  async function handlePublishSchedule() {
    if (
      !scheduleResult?.scheduleId ||
      scheduleActionBusy ||
      scheduleLoading ||
      hasPendingRoomUpdates
    ) {
      return;
    }
    const reqId = ++scheduleRequestIdRef.current;
    const targetEventId = eventId;
    const targetId = scheduleResult.scheduleId;
    setScheduleActionBusy("publish");
    setScheduleActionError("");
    setScheduleActionSuccess("");
    setPublishConflicts([]);
    try {
      const res = await api.publishSchedule(targetId);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setConfirmPublishSchedule(false);
      setScheduleActionSuccess(
        `${res.message || "Schedule published successfully."} (${res.bookings.length} booking${res.bookings.length === 1 ? "" : "s"} confirmed)`
      );
      const [detailRes, historyRes] = await Promise.all([
        api.getScheduleById(targetId),
        api.getEventSchedules(targetEventId),
        loadEventBookings(),
      ]);
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setScheduleResult(detailRes.schedule);
      setScheduleHistory(historyRes.schedules);
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== scheduleRequestIdRef.current ||
        activeEventIdRef.current !== targetEventId
      ) {
        return;
      }
      setConfirmPublishSchedule(false);
      setScheduleActionError(err.message || "Could not publish schedule.");
      setPublishConflicts(Array.isArray(err.conflicts) ? err.conflicts : []);
    } finally {
      if (
        isMountedRef.current &&
        activeEventIdRef.current === targetEventId
      ) {
        setScheduleActionBusy("");
      }
    }
  }

  async function handleCopyBookingLink() {
    const url = `${window.location.origin}/candidate/events/${eventId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedBookingLink(true);
      setTimeout(() => setCopiedBookingLink(false), 2000);
    } catch {
      setCopiedBookingLink(false);
    }
  }

  async function handleCancelEventBooking() {
    if (!eventBookingToCancel) return;
    setCancellingEventBooking(true);
    setActionError("");
    setActionSuccess("");
    try {
      await api.cancelBooking(eventBookingToCancel.id);
      setEventBookings((prev) =>
        prev.map((b) =>
          b.id === eventBookingToCancel.id
            ? {
                ...b,
                status: "cancelled",
                cancelledAt: new Date().toISOString(),
              }
            : b
        )
      );
      setEventBookingToCancel(null);
      setActionSuccess("Booking cancelled successfully.");
    } catch (err) {
      setActionError(err.message || "Could not cancel booking.");
      setEventBookingToCancel(null);
    } finally {
      setCancellingEventBooking(false);
    }
  }

  if (loading) {
    return <LoadingState message="Loading event..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={loadAll} />
        <div style={{ textAlign: "center", marginTop: "var(--space-2)" }}>
          <Link to="/coordinator/events" className="btn btn-secondary">
            Back to events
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
    <div className="event-detail-page">
      <div className="event-hero-card">
        <Link to="/coordinator/events" className="breadcrumb-link">
          <span aria-hidden="true">&larr;</span> Back to events
        </Link>

        <div className="event-hero-top">
          <div>
            <div className="event-hero-title-group">
              <h1 className="event-hero-title">{event.name}</h1>
              <span
                className={`status-badge ${
                  event.isActive ? "status-badge-active" : "status-badge-inactive"
                }`}
              >
                {event.isActive ? "Active" : "Inactive"}
              </span>
            </div>

            <div className="event-meta-pills">
              <span className="meta-pill">
                {formatDisplayDateRange(event.startDate, event.endDate)}
              </span>
              <span className="meta-pill">{event.timeZone}</span>
              <span className="meta-pill">
                {rounds.length} round{rounds.length === 1 ? "" : "s"}
              </span>
              <span className="meta-pill">
                {candidates.length} candidate{candidates.length === 1 ? "" : "s"}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleCopyBookingLink}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </svg>
            {copiedBookingLink ? "Copied!" : "Copy booking link"}
          </button>
        </div>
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

      <div
        ref={tabListRef}
        className="tabs-bar"
        role="tablist"
        aria-label="Event sections"
      >
        {(() => {
          const eventTabs = [
            { key: "overview", label: "Overview" },
            {
              key: "working-hours",
              label: `Working hours (${workingHours.length})`,
            },
            { key: "rounds", label: `Rounds (${rounds.length})` },
            { key: "candidates", label: `Candidates (${candidates.length})` },
            { key: "bookings", label: "Bookings" },
            { key: "schedule", label: "Schedule" },
          ];

          function handleTabKeyDown(event, index) {
            let nextIndex = null;
            if (event.key === "ArrowRight") {
              nextIndex = (index + 1) % eventTabs.length;
            } else if (event.key === "ArrowLeft") {
              nextIndex = (index - 1 + eventTabs.length) % eventTabs.length;
            } else if (event.key === "Home") {
              nextIndex = 0;
            } else if (event.key === "End") {
              nextIndex = eventTabs.length - 1;
            }
            if (nextIndex === null) return;
            event.preventDefault();
            const nextKey = eventTabs[nextIndex].key;
            setActiveTab(nextKey);
            clearActionError();
            clearActionSuccess();
            tabRefs.current[nextKey]?.focus();
          }

          return eventTabs.map((tab, index) => (
            <button
              key={tab.key}
              id={`event-tab-${tab.key}`}
              ref={(el) => {
                tabRefs.current[tab.key] = el;
              }}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              aria-controls={`event-panel-${tab.key}`}
              tabIndex={activeTab === tab.key ? 0 : -1}
              className={`tab-btn${activeTab === tab.key ? " active" : ""}`}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              onClick={() => {
                setActiveTab(tab.key);
                clearActionError();
                clearActionSuccess();
              }}
            >
              {tab.label}
            </button>
          ));
        })()}
      </div>

      {activeTab === "overview" && (
        <div
          id="event-panel-overview"
          role="tabpanel"
          aria-labelledby="event-tab-overview"
          tabIndex={0}
        >
          <div className="card">
            <h2 className="card-title">Setup checklist</h2>
            <div className="checklist-grid">
              <div className="checklist-item">
                <strong>Working hours</strong>
                <span
                  className={`status-badge ${
                    workingHours.length > 0
                      ? "status-badge-active"
                      : "status-badge-missing"
                  }`}
                >
                  {workingHours.length > 0
                    ? `Added (${workingHours.length})`
                    : "Missing"}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setActiveTab("working-hours")}
                >
                  Configure
                </button>
              </div>

              <div className="checklist-item">
                <strong>Rounds</strong>
                <span
                  className={`status-badge ${
                    rounds.length > 0
                      ? "status-badge-active"
                      : "status-badge-missing"
                  }`}
                >
                  {rounds.length > 0 ? `Added (${rounds.length})` : "Missing"}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setActiveTab("rounds")}
                >
                  Configure
                </button>
              </div>

              <div className="checklist-item">
                <strong>Candidates</strong>
                <span
                  className={`status-badge ${
                    candidates.length > 0
                      ? "status-badge-active"
                      : "status-badge-missing"
                  }`}
                >
                  {candidates.length > 0
                    ? `Added (${candidates.length})`
                    : "Missing"}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setActiveTab("candidates")}
                >
                  Configure
                </button>
              </div>
            </div>
          </div>

          <div className="card">
            <h2 className="card-title">Event status</h2>
            <p style={{ marginTop: 0, color: "var(--color-text-muted)" }}>
              {event.isActive
                ? "This event is active and visible to enrolled candidates and matching interviewers."
                : "This event is inactive. Candidates and interviewers cannot see it, and schedules cannot be generated."}
            </p>
            <button
              type="button"
              className={`btn ${event.isActive ? "btn-secondary" : "btn-primary"}`}
              disabled={togglingActive}
              onClick={() => {
                if (event.isActive) {
                  setConfirmDeactivate(true);
                } else {
                  applyActiveChange(true);
                }
              }}
            >
              {togglingActive
                ? "Updating..."
                : event.isActive
                  ? "Deactivate event"
                  : "Activate event"}
            </button>
          </div>

          <div className="card">
            <h2 className="card-title">Edit details</h2>
            <form className="form-stack" onSubmit={handleSaveOverview}>
              <div className="form-field">
                <label className="form-label" htmlFor="edit-ev-name">
                  Event name
                </label>
                <input
                  id="edit-ev-name"
                  className="form-input"
                  type="text"
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                    clearActionError();
                  }}
                  required
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="edit-ev-tz">
                  Timezone
                </label>
                <input
                  id="edit-ev-tz"
                  className="form-input"
                  type="text"
                  value={editTimeZone}
                  onChange={(e) => {
                    setEditTimeZone(e.target.value);
                    clearActionError();
                  }}
                  required
                />
              </div>

              <div className="form-grid-2">
                <div className="form-field">
                  <label className="form-label" htmlFor="edit-ev-start">
                    Start date
                  </label>
                  <input
                    id="edit-ev-start"
                    className="form-input"
                    type="date"
                    value={editStartDate}
                    onChange={(e) => {
                      setEditStartDate(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>

                <div className="form-field">
                  <label className="form-label" htmlFor="edit-ev-end">
                    End date
                  </label>
                  <input
                    id="edit-ev-end"
                    className="form-input"
                    type="date"
                    value={editEndDate}
                    onChange={(e) => {
                      setEditEndDate(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>
              </div>

              <div className="form-grid-2">
                <div className="form-field">
                  <label className="form-label" htmlFor="edit-ev-cand-buf">
                    Candidate buffer (min)
                  </label>
                  <input
                    id="edit-ev-cand-buf"
                    className="form-input"
                    type="number"
                    min="0"
                    step="1"
                    value={editCandBuffer}
                    onChange={(e) => {
                      setEditCandBuffer(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>

                <div className="form-field">
                  <label className="form-label" htmlFor="edit-ev-int-buf">
                    Interviewer buffer (min)
                  </label>
                  <input
                    id="edit-ev-int-buf"
                    className="form-input"
                    type="number"
                    min="0"
                    step="1"
                    value={editIntBuffer}
                    onChange={(e) => {
                      setEditIntBuffer(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>
              </div>

              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingEvent}
                >
                  {savingEvent ? "Saving..." : "Save details"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {activeTab === "working-hours" && (
        <div
          id="event-panel-working-hours"
          role="tabpanel"
          aria-labelledby="event-tab-working-hours"
          tabIndex={0}
          className="events-grid"
        >
          <div className="card">
            <h2 className="card-title">Working hours</h2>
            {sortedWorkingHours.length === 0 ? (
              <EmptyState message="No working hours configured yet." />
            ) : (
              <div className="config-list">
                {sortedWorkingHours.map((wh) => (
                  <div key={wh.id} className="config-row">
                    <div>
                      <strong>{DAY_LABELS[wh.dayOfWeek] || wh.dayOfWeek}</strong>
                      <p className="event-meta">
                        {formatHhMm(wh.startTime)} &ndash;{" "}
                        {formatHhMm(wh.endTime)}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setWhToDelete(wh)}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <h2 className="card-title">Add working hour</h2>
            <form className="form-stack" onSubmit={handleAddWorkingHour}>
              <div className="form-field">
                <label className="form-label" htmlFor="wh-day">
                  Day of week
                </label>
                <select
                  id="wh-day"
                  className="form-select"
                  value={whDay}
                  onChange={(e) => {
                    setWhDay(e.target.value);
                    clearActionError();
                  }}
                >
                  {DAYS_ORDER.map((day) => (
                    <option key={day} value={day}>
                      {DAY_LABELS[day]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-grid-2">
                <div className="form-field">
                  <label className="form-label" htmlFor="wh-start">
                    Start time
                  </label>
                  <input
                    id="wh-start"
                    className="form-input"
                    type="time"
                    value={whStart}
                    onChange={(e) => {
                      setWhStart(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>

                <div className="form-field">
                  <label className="form-label" htmlFor="wh-end">
                    End time
                  </label>
                  <input
                    id="wh-end"
                    className="form-input"
                    type="time"
                    value={whEnd}
                    onChange={(e) => {
                      setWhEnd(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>
              </div>

              {workingHourOverlap && (
                <div className="warning-inline">
                  Warning: this time overlaps existing working hours on{" "}
                  {DAY_LABELS[whDay]}.
                </div>
              )}

              <button
                type="submit"
                className="btn btn-primary btn-full"
                disabled={savingWh}
              >
                {savingWh ? "Adding..." : "Add working hour"}
              </button>
            </form>
          </div>
        </div>
      )}

      {activeTab === "rounds" && (
        <div
          id="event-panel-rounds"
          role="tabpanel"
          aria-labelledby="event-tab-rounds"
          tabIndex={0}
          className="events-grid"
        >
          <div className="card">
            <h2 className="card-title">Interview rounds</h2>
            {sortedRounds.length === 0 ? (
              <EmptyState message="No interview rounds configured yet." />
            ) : (
              <div className="config-list">
                {sortedRounds.map((round) => (
                  <div key={round.roundId} className="config-row">
                    <div>
                      <strong>
                        #{round.order} &middot; {round.roundId}
                      </strong>
                      <p className="event-meta">
                        {round.durationMinutes} minutes
                      </p>
                      {round.requiredSkills?.length > 0 && (
                        <div className="tag-list">
                          {round.requiredSkills.map((skill) => (
                            <span key={skill} className="tag-pill">
                              {skill}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="form-actions-row">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => startEditRound(round)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setRoundToDelete(round)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <h2 className="card-title">
              {editingRoundId ? `Edit round: ${editingRoundId}` : "Add round"}
            </h2>
            <form className="form-stack" onSubmit={handleSaveRound}>
              <div className="form-field">
                <label className="form-label" htmlFor="round-id">
                  Round name
                </label>
                <input
                  id="round-id"
                  className="form-input"
                  type="text"
                  value={roundIdInput}
                  disabled={Boolean(editingRoundId)}
                  onChange={(e) => {
                    setRoundIdInput(e.target.value);
                    clearActionError();
                  }}
                  placeholder="Technical Screen"
                  maxLength={100}
                  required
                />
              </div>

              <div className="form-grid-2">
                <div className="form-field">
                  <label className="form-label" htmlFor="round-order">
                    Order
                  </label>
                  <input
                    id="round-order"
                    className="form-input"
                    type="number"
                    min="1"
                    step="1"
                    value={roundOrder}
                    onChange={(e) => {
                      setRoundOrder(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>

                <div className="form-field">
                  <label className="form-label" htmlFor="round-duration">
                    Duration (min)
                  </label>
                  <input
                    id="round-duration"
                    className="form-input"
                    type="number"
                    min="1"
                    step="1"
                    value={roundDuration}
                    onChange={(e) => {
                      setRoundDuration(e.target.value);
                      clearActionError();
                    }}
                    required
                  />
                </div>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="round-skill-input">
                  Required skills
                </label>
                <div className="form-row-inline">
                  <input
                    id="round-skill-input"
                    className="form-input"
                    type="text"
                    value={roundSkillInput}
                    onChange={(e) => {
                      setRoundSkillInput(e.target.value);
                      setRoundSkillError("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddRoundSkill();
                      }
                    }}
                    placeholder="Add skill"
                    maxLength={100}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleAddRoundSkill}
                  >
                    Add
                  </button>
                </div>
                {roundSkillError && (
                  <p
                    className="form-hint"
                    style={{ color: "var(--color-error)" }}
                  >
                    {roundSkillError}
                  </p>
                )}
                {roundSkills.length > 0 && (
                  <div className="tag-list">
                    {roundSkills.map((skill) => (
                      <span key={skill} className="tag-pill">
                        <span>{skill}</span>
                        <button
                          type="button"
                          className="tag-remove"
                          aria-label={`Remove ${skill}`}
                          onClick={() =>
                            setRoundSkills((prev) =>
                              prev.filter((s) => s !== skill)
                            )
                          }
                        >
                          &times;
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="form-actions-row">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingRound}
                >
                  {savingRound
                    ? "Saving..."
                    : editingRoundId
                      ? "Save round"
                      : "Add round"}
                </button>
                {editingRoundId && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => resetRoundForm()}
                    disabled={savingRound}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {activeTab === "candidates" && (
        <div
          id="event-panel-candidates"
          role="tabpanel"
          aria-labelledby="event-tab-candidates"
          tabIndex={0}
          className="events-grid"
        >
          <div className="card">
            <h2 className="card-title">Enrolled candidates</h2>
            {candidates.length === 0 ? (
              <EmptyState message="No candidates enrolled yet." />
            ) : (
              <div className="config-list">
                {candidates.map((cand) => (
                  <div key={cand.candidateId} className="config-row">
                    <div>
                      <strong>
                        {cand.name} (ID: {cand.candidateId})
                      </strong>
                      <p className="event-meta">{cand.email}</p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setCandidateToRemove(cand)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <h2 className="card-title">Enrol candidate</h2>
            <div className="form-stack">
              <div className="form-field">
                <label className="form-label" htmlFor="candidate-search-input">
                  Search candidates
                </label>
                <input
                  id="candidate-search-input"
                  className="form-input"
                  type="search"
                  value={candidateSearch}
                  maxLength={100}
                  onChange={(e) => {
                    setCandidateSearch(e.target.value);
                    clearActionError();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                    }
                  }}
                  placeholder="Search by name or email..."
                />
                <p className="form-hint">
                  Type at least 2 characters to search registered candidates.
                </p>
              </div>

              {candidateSearch.trim().length >= 2 && (
                <div>
                  {searchingCandidates ? (
                    <LoadingState message="Searching candidates..." />
                  ) : searchError ? (
                    <div className="alert alert-error" role="alert">
                      <span>{searchError}</span>
                    </div>
                  ) : searchResults.length === 0 ? (
                    <EmptyState message="No matching candidates found." />
                  ) : (
                    <div className="config-list">
                      {searchResults.length >= 20 && (
                        <div className="warning-inline">
                          Showing the first 20 matches. Type more to narrow it
                          down.
                        </div>
                      )}
                      {searchResults.map((cand) => {
                        const isEnrolled = candidateNameById.has(
                          String(cand.id)
                        );
                        const isEnrollingThis =
                          enrollingCandidateId === String(cand.id);
                        return (
                          <div key={cand.id} className="config-row">
                            <div>
                              <strong>{cand.name}</strong>
                              <p className="event-meta">{cand.email}</p>
                            </div>
                            {isEnrolled ? (
                              <span className="status-badge status-badge-active">
                                Already enrolled
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-primary"
                                disabled={isEnrollingThis}
                                onClick={() => handleEnrollCandidate(cand)}
                              >
                                {isEnrollingThis ? "Enrolling..." : "Enrol"}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === "bookings" && (
        <div
          id="event-panel-bookings"
          role="tabpanel"
          aria-labelledby="event-tab-bookings"
          tabIndex={0}
          className="card"
        >
          <h2 className="card-title">Event bookings</h2>
          <p className="event-meta" style={{ marginBottom: "var(--space-4)" }}>
            Times are shown in {event.timeZone}.
          </p>
          {bookingsLoading ? (
            <LoadingState message="Loading bookings..." />
          ) : bookingsError ? (
            <ErrorState message={bookingsError} onRetry={loadEventBookings} />
          ) : eventBookings.length === 0 ? (
            <EmptyState message="No bookings for this event yet." />
          ) : (
            <div className="config-list">
              {eventBookings.map((booking) => {
                const isConfirmed = booking.status !== "cancelled";
                const isFuture = Date.parse(booking.startTime) > Date.now();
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
                          {formatDayHeading(booking.startTime, event.timeZone)},{" "}
                          {formatTimeRangeInZone(
                            booking.startTime,
                            booking.endTime,
                            event.timeZone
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
                        Candidate:{" "}
                        {booking.candidateName ||
                          `#${booking.candidateId}`}{" "}
                        &middot; Interviewer:{" "}
                        {booking.interviewerName ||
                          `#${booking.interviewerId}`}
                        {booking.roundId ? ` · ${booking.roundId}` : ""}
                        {booking.roomName ? ` · Room: ${booking.roomName}` : ""}
                      </p>
                    </div>
                    {isConfirmed && isFuture && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setEventBookingToCancel(booking)}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === "schedule" && (
        <div
          id="event-panel-schedule"
          role="tabpanel"
          aria-labelledby="event-tab-schedule"
          tabIndex={0}
        >
          <div className="schedule-workspace-card">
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
                  <h2 className="schedule-workspace-title">
                    Schedule workspace
                  </h2>
                  <p className="schedule-workspace-subtitle">
                    Generate an optimized draft schedule, review room
                    assignments, and publish bookings in {event.timeZone}.
                  </p>
                </div>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  generatingSchedule ||
                  scheduleLoading ||
                  Boolean(scheduleActionBusy) ||
                  scheduleBlockers.length > 0
                }
                onClick={handleGenerateSchedule}
              >
                {generatingSchedule
                  ? "Generating schedule..."
                  : "Generate schedule"}
              </button>
            </div>

            {scheduleBlockers.length > 0 && (
              <div className="warning-inline" style={{ marginBottom: "var(--space-4)" }}>
                Cannot generate schedule because{" "}
                {scheduleBlockers.join(", ")}.
              </div>
            )}

            {USE_MOCKS && (
              <div className="schedule-demo-bar">
                <label
                  className="schedule-demo-label"
                  htmlFor="mock-schedule-scenario"
                >
                  <span className="demo-badge">Demo scenario</span>
                  <span>Simulation mode</span>
                </label>
                <select
                  id="mock-schedule-scenario"
                  className="form-select schedule-demo-select"
                  value={mockScenario}
                  onChange={(e) => handleMockScenarioChange(e.target.value)}
                  disabled={generatingSchedule}
                >
                  <option value="success">Success</option>
                  <option value="partial">Partial</option>
                  <option value="unschedulable">Unschedulable</option>
                  <option value="missing_data">Missing data (409)</option>
                  <option value="timeout">Timeout (504)</option>
                </select>
              </div>
            )}

            {(generatingSchedule || scheduleLoading) && (
              <LoadingState
                message={
                  generatingSchedule
                    ? "Generating schedule... This may take up to 30 seconds."
                    : "Loading saved schedules..."
                }
              />
            )}

            {scheduleActionSuccess && (
              <AlertBanner
                type="success"
                message={scheduleActionSuccess}
                onClose={() => setScheduleActionSuccess("")}
              />
            )}

            {scheduleActionError && (
              <AlertBanner
                type="error"
                message={scheduleActionError}
                autoHideMs={0}
                onClose={() => {
                  setScheduleActionError("");
                  setPublishConflicts([]);
                }}
              />
            )}

            {publishConflicts.length > 0 && (
              <div className="warning-inline" style={{ marginBottom: "var(--space-4)" }}>
                <strong>Publishing conflicts ({publishConflicts.length}):</strong>
                <ul style={{ margin: "var(--space-2) 0 0", paddingLeft: "var(--space-5)" }}>
                  {publishConflicts.map((c, idx) => {
                    const candName =
                      c.candidateId
                        ? candidateNameById.get(String(c.candidateId)) || `Candidate #${c.candidateId}`
                        : null;
                    return (
                      <li key={`${c.assignmentId || ""}-${c.code}-${idx}`}>
                        {candName ? `${candName}${c.roundId ? ` (${c.roundId})` : ""}: ` : ""}
                        {c.message} [{c.code}]
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {scheduleError && (
              <div>
                <AlertBanner
                  type="error"
                  message={scheduleError}
                  autoHideMs={0}
                  onClose={() => setScheduleError("")}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={
                    generatingSchedule ||
                    scheduleLoading ||
                    Boolean(scheduleActionBusy) ||
                    scheduleBlockers.length > 0
                  }
                  onClick={handleGenerateSchedule}
                >
                  Try again
                </button>
              </div>
            )}

            {!generatingSchedule && !scheduleLoading && !scheduleError && !scheduleResult && (
              <div className="schedule-empty-state">
                <div className="empty-state-icon" aria-hidden="true">
                  <svg
                    width="24"
                    height="24"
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
                    <path d="M8 14h.01" />
                    <path d="M12 14h.01" />
                    <path d="M16 14h.01" />
                    <path d="M8 18h.01" />
                    <path d="M12 18h.01" />
                  </svg>
                </div>
                <h3 className="empty-state-title">
                  No active draft schedule yet
                </h3>
                <p className="empty-state-description">
                  {scheduleBlockers.length > 0
                    ? `Complete the missing setup items (${scheduleBlockers.join(", ")}) before generating your first schedule.`
                    : "Run the scheduler to match enrolled candidates, interview rounds, interviewer availability, and rooms into a reviewable draft."}
                </p>
                {scheduleBlockers.length === 0 && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={
                      generatingSchedule ||
                      scheduleLoading ||
                      Boolean(scheduleActionBusy)
                    }
                    onClick={handleGenerateSchedule}
                  >
                    Generate first draft
                  </button>
                )}
              </div>
            )}
          </div>

          {scheduleResult && (
            <div className="card">
              <div className="schedule-toolbar">
                <div className="schedule-counts">
                  <span
                    className={`status-badge ${
                      scheduleResult.draftStatus === "published" || scheduleResult.draftStatus === "draft"
                        ? "status-badge-active"
                        : "status-badge-inactive"
                    }`}
                  >
                    {(scheduleResult.draftStatus || "draft").replace(/^./, (c) => c.toUpperCase())} v{scheduleResult.version ?? 1}
                  </span>
                  <span className="meta-pill">
                    Scheduled: {scheduleResult.schedule?.length || 0}
                  </span>
                  <span
                    className={`status-badge ${
                      (scheduleResult.unscheduled?.length || 0) > 0
                        ? "status-badge-missing"
                        : "status-badge-inactive"
                    }`}
                  >
                    Unscheduled: {scheduleResult.unscheduled?.length || 0}
                  </span>
                </div>

                <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
                  {scheduleResult.draftStatus === "draft" && (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        disabled={
                          Boolean(scheduleActionBusy) ||
                          generatingSchedule ||
                          scheduleLoading ||
                          hasPendingRoomUpdates
                        }
                        onClick={() => setConfirmDiscardSchedule(true)}
                      >
                        {scheduleActionBusy === "discard" ? "Discarding..." : "Discard draft"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          Boolean(scheduleActionBusy) ||
                          generatingSchedule ||
                          scheduleLoading ||
                          hasPendingRoomUpdates ||
                          (scheduleResult.schedule?.length || 0) === 0
                        }
                        onClick={() => setConfirmPublishSchedule(true)}
                      >
                        {scheduleActionBusy === "publish" ? "Publishing..." : "Publish schedule"}
                      </button>
                    </>
                  )}
                  {(scheduleResult.status === "partial" ||
                    scheduleResult.status === "unschedulable") && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={
                        generatingSchedule ||
                        scheduleLoading ||
                        Boolean(scheduleActionBusy) ||
                        scheduleBlockers.length > 0
                      }
                      onClick={handleGenerateSchedule}
                    >
                      Try again
                    </button>
                  )}
                </div>
              </div>

              {scheduleStale && (
                <div
                  className="warning-inline"
                  style={{ marginBottom: "var(--space-4)" }}
                >
                  Setup has changed. Generate again to update this schedule.
                </div>
              )}

              <p
                style={{
                  marginTop: 0,
                  color: "var(--color-text-muted)",
                  fontSize: "var(--font-size-sm)",
                }}
              >
                {scheduleResult.message}
              </p>

              <h3 className="card-title" style={{ marginTop: "var(--space-4)" }}>
                Scheduled interviews
              </h3>
              {groupedSchedule.length === 0 ? (
                <EmptyState message="No interviews were scheduled." />
              ) : (
                groupedSchedule.map((group) => (
                  <div key={group.key} className="schedule-day-group">
                    <h4 className="schedule-day-title">{group.heading}</h4>
                    <div className="config-list">
                      {group.items.map((item, idx) => {
                        const candName =
                          candidateNameById.get(String(item.candidateId)) ||
                          `Candidate #${item.candidateId}`;
                        const isEditableDraft =
                          scheduleResult.draftStatus === "draft" && Boolean(item.id);
                        const assignmentKey = item.id ? String(item.id) : "";
                        const roomState = assignmentKey
                          ? roomOptionsByAssignment[assignmentKey]
                          : null;
                        const isUpdatingRoom = Boolean(
                          assignmentKey && updatingRoomByAssignment[assignmentKey]
                        );
                        const isLoadingRooms = roomState?.status === "loading";
                        const availableRooms = roomState?.rooms || [];
                        const currentRoomInList =
                          item.roomId &&
                          availableRooms.some((r) => String(r.id) === String(item.roomId));
                        const selectId = `assignment-room-${assignmentKey || idx}`;

                        return (
                          <div
                            key={`${item.candidateId}-${item.roundId}-${assignmentKey || idx}`}
                            className="assignment-row"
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
                                <span className="schedule-time-pill">
                                  {formatTimeRangeInZone(
                                    item.startTime,
                                    item.endTime,
                                    event.timeZone
                                  )}
                                </span>
                                <span
                                  className={`meta-pill ${
                                    item.roomId
                                      ? "room-badge-assigned"
                                      : "room-badge-unassigned"
                                  }`}
                                >
                                  {item.roomName || (item.roomId ? `Room #${item.roomId}` : "Unassigned")}
                                </span>
                              </div>
                              <p className="event-meta">
                                {candName} &middot; {item.roundId}
                              </p>
                              {isEditableDraft && roomState?.status === "error" && (
                                <p
                                  className="event-meta"
                                  style={{ color: "var(--color-error)" }}
                                >
                                  {roomState.error}
                                </p>
                              )}
                              {isEditableDraft &&
                                roomState?.status === "loaded" &&
                                availableRooms.length === 0 && (
                                  <p className="event-meta">
                                    No rooms available for this time slot.
                                  </p>
                                )}
                            </div>
                            <div className="assignment-room-control">
                              {isEditableDraft && (
                                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-1)" }}>
                                  <label
                                    htmlFor={selectId}
                                    className="event-meta"
                                    style={{ margin: 0 }}
                                  >
                                    Room:
                                  </label>
                                  <select
                                    id={selectId}
                                    className="form-select"
                                    style={{ width: "auto", minWidth: "11rem" }}
                                    value={item.roomId ? String(item.roomId) : ""}
                                    disabled={
                                      isUpdatingRoom ||
                                      Boolean(scheduleActionBusy) ||
                                      generatingSchedule
                                    }
                                    onFocus={() => {
                                      if (
                                        !roomState ||
                                        roomState.status === "idle" ||
                                        roomState.status === "error"
                                      ) {
                                        loadAssignmentAvailableRooms(
                                          scheduleResult.scheduleId,
                                          assignmentKey
                                        );
                                      }
                                    }}
                                    onChange={(e) =>
                                      handleChangeAssignmentRoom(
                                        scheduleResult.scheduleId,
                                        assignmentKey,
                                        e.target.value
                                      )
                                    }
                                  >
                                    <option value="">
                                      {isUpdatingRoom
                                        ? "Updating room..."
                                        : isLoadingRooms
                                          ? "Loading rooms..."
                                          : "Unassigned"}
                                    </option>
                                    {item.roomId && !currentRoomInList && (
                                      <option
                                        value={String(item.roomId)}
                                        disabled={roomState?.status === "loaded"}
                                      >
                                        {item.roomName || `Room #${item.roomId}`}
                                        {roomState?.status === "loaded" ? " (unavailable)" : ""}
                                      </option>
                                    )}
                                    {availableRooms.map((room) => (
                                      <option key={room.id} value={room.id}>
                                        {room.name}
                                        {room.location ? ` (${room.location})` : ""}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                              <span className="status-badge status-badge-inactive">
                                {item.interviewerName ||
                                  `Interviewer #${item.interviewerId}`}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}

              {(scheduleResult.unscheduled?.length || 0) > 0 && (
                <div style={{ marginTop: "var(--space-6)" }}>
                  <h3 className="card-title">Unscheduled interviews</h3>
                  <div className="config-list">
                    {scheduleResult.unscheduled.map((item, idx) => {
                      const candName =
                        candidateNameById.get(String(item.candidateId)) ||
                        `Candidate #${item.candidateId}`;
                      return (
                        <div
                          key={`${item.candidateId}-${item.roundId}-${idx}`}
                          className="config-row"
                        >
                          <div>
                            <strong>
                              {candName} &middot; {item.roundId}
                            </strong>
                            <p className="event-meta">{item.message}</p>
                          </div>
                          <span className="status-badge status-badge-missing">
                            {item.reasonCode}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {scheduleHistory.length > 0 && (
            <div className="card">
              <div className="section-header" style={{ marginBottom: "var(--space-4)" }}>
                <div>
                  <h3 className="card-title">Schedule history</h3>
                  <p className="section-subtitle">
                    Inspect previously generated drafts, published schedules, or discarded versions.
                  </p>
                </div>
              </div>
              <div className="config-list">
                {scheduleHistory.map((item) => {
                  const isSelected =
                    scheduleResult &&
                    String(scheduleResult.scheduleId) === String(item.id);
                  return (
                    <div
                      key={item.id}
                      className={`config-row${isSelected ? " history-row-active" : ""}`}
                    >
                      <div>
                        <strong>
                          Version {item.version} &middot; {item.draftStatus}
                        </strong>
                        <p className="event-meta">
                          Solver: {item.solverStatus}
                          {item.createdAt ? ` · Created ${formatDisplayDateTime(item.createdAt)}` : ""}
                          {item.publishedAt ? ` · Published ${formatDisplayDateTime(item.publishedAt)}` : ""}
                        </p>
                      </div>
                      <button
                        type="button"
                        className={`btn ${isSelected ? "btn-primary" : "btn-secondary"}`}
                        disabled={
                          scheduleLoading ||
                          generatingSchedule ||
                          Boolean(scheduleActionBusy) ||
                          isSelected
                        }
                        onClick={() => handleSelectScheduleVersion(item.id)}
                      >
                        {isSelected ? "Viewing" : "View"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmModal
        open={confirmDeactivate}
        title="Deactivate event?"
        message="Candidates and interviewers will not see this event, and schedules cannot be generated while it is inactive."
        confirmLabel={togglingActive ? "Deactivating..." : "Deactivate event"}
        busy={togglingActive}
        onConfirm={() => applyActiveChange(false)}
        onCancel={() => setConfirmDeactivate(false)}
      />

      <ConfirmModal
        open={Boolean(whToDelete)}
        title="Delete working hour?"
        message={
          whToDelete
            ? `${DAY_LABELS[whToDelete.dayOfWeek] || whToDelete.dayOfWeek} (${formatHhMm(
                whToDelete.startTime
              )} - ${formatHhMm(whToDelete.endTime)})`
            : ""
        }
        confirmLabel={deletingWh ? "Deleting..." : "Delete"}
        busy={deletingWh}
        onConfirm={handleDeleteWorkingHour}
        onCancel={() => setWhToDelete(null)}
      />

      <ConfirmModal
        open={Boolean(roundToDelete)}
        title="Delete round?"
        message={
          roundToDelete
            ? `Delete round "${roundToDelete.roundId}" (#${roundToDelete.order})?`
            : ""
        }
        confirmLabel={deletingRound ? "Deleting..." : "Delete round"}
        busy={deletingRound}
        onConfirm={handleDeleteRound}
        onCancel={() => setRoundToDelete(null)}
      />

      <ConfirmModal
        open={Boolean(candidateToRemove)}
        title="Remove candidate?"
        message={
          candidateToRemove
            ? `Removing ${candidateToRemove.name} (ID: ${candidateToRemove.candidateId}) will also delete their availability for this event.`
            : ""
        }
        confirmLabel={removingCandidate ? "Removing..." : "Remove candidate"}
        busy={removingCandidate}
        onConfirm={handleRemoveCandidate}
        onCancel={() => setCandidateToRemove(null)}
      />

      <ConfirmModal
        open={confirmPublishSchedule}
        title="Publish schedule draft?"
        message={
          scheduleResult
            ? `Publishing Draft v${scheduleResult.version} will immediately create ${
                scheduleResult.schedule?.length || 0
              } confirmed booking(s) and notify participants.`
            : ""
        }
        confirmLabel={scheduleActionBusy === "publish" ? "Publishing..." : "Publish schedule"}
        busy={scheduleActionBusy === "publish"}
        onConfirm={handlePublishSchedule}
        onCancel={() => setConfirmPublishSchedule(false)}
      />

      <ConfirmModal
        open={confirmDiscardSchedule}
        title="Discard schedule draft?"
        message={
          scheduleResult
            ? `Discard Draft v${scheduleResult.version}? Discarded drafts remain in history and cannot be published.`
            : ""
        }
        confirmLabel={scheduleActionBusy === "discard" ? "Discarding..." : "Discard draft"}
        busy={scheduleActionBusy === "discard"}
        onConfirm={handleDiscardSchedule}
        onCancel={() => setConfirmDiscardSchedule(false)}
      />

      <ConfirmModal
        open={Boolean(eventBookingToCancel)}
        title="Cancel interview booking?"
        message={
          eventBookingToCancel
            ? `Cancel booking #${eventBookingToCancel.id} for ${
                eventBookingToCancel.candidateName ||
                `Candidate #${eventBookingToCancel.candidateId}`
              }?`
            : ""
        }
        confirmLabel={cancellingEventBooking ? "Cancelling..." : "Cancel booking"}
        busy={cancellingEventBooking}
        onConfirm={handleCancelEventBooking}
        onCancel={() => setEventBookingToCancel(null)}
      />
    </div>
  );
}
