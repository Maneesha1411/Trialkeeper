const REASON_CATALOG = {
  CANDIDATE_AVAILABILITY_MISSING: {
    label: "No candidate availability",
    description: "This candidate has not submitted any availability for the event.",
  },
  CANDIDATE_AVAILABILITY_OUTSIDE_EVENT: {
    label: "Availability outside event dates",
    description: "The candidate's submitted availability falls outside the event date range.",
  },
  CANDIDATE_AVAILABILITY_IN_PAST: {
    label: "Candidate availability in the past",
    description: "All configured availability for this candidate has already passed.",
  },
  CANDIDATE_AVAILABILITY_CONFLICT: {
    label: "Candidate availability blocked",
    description: "Existing bookings, active holds, or buffer rules leave no open candidate slots.",
  },
  SKILL_SHORTAGE: {
    label: "Missing interviewer skills",
    description: "No interviewer has all the skills required for this round.",
  },
  INTERVIEWER_AVAILABILITY_MISSING: {
    label: "No interviewer availability",
    description: "Qualified interviewers exist, but none have added availability.",
  },
  INTERVIEWER_AVAILABILITY_SHORTAGE: {
    label: "Interviewer availability shortage",
    description: "Qualified interviewers do not have usable future availability for this event.",
  },
  WORKING_HOURS_MISSING: {
    label: "No working hours on event days",
    description: "Configured working hours do not fall on any day in the event date range.",
  },
  WORKING_HOURS_TOO_SHORT: {
    label: "Working hours too short",
    description: "No working-hour window is long enough to fit this round's duration.",
  },
  NO_COMMON_TIME_SLOT: {
    label: "No overlapping availability",
    description: "Candidate and qualified interviewer availability do not overlap within working hours.",
  },
  DURATION_OR_BREAK_CONFLICT: {
    label: "Duration or break conflict",
    description: "Overlapping availability exists, but breaks prevent fitting the full interview duration.",
  },
  ROOM_BOOKING_CONFLICT: {
    label: "All rooms booked",
    description: "Existing room bookings or holds occupy all rooms during valid time slots.",
  },
  INTERVIEWER_CAPACITY_SHORTAGE: {
    label: "Interviewer capacity full",
    description: "Qualified interviewers are already assigned to other interviews during valid slots.",
  },
  ROOM_CAPACITY_SHORTAGE: {
    label: "Room capacity full",
    description: "All available rooms are occupied by other interviews during valid slots.",
  },
  CANDIDATE_ROUND_ORDER_OR_BUFFER: {
    label: "Round order or break buffer",
    description: "This round could not be placed while respecting round ordering and candidate break buffers.",
  },
  GLOBAL_RESOURCE_CONTENTION: {
    label: "Schedule capacity contention",
    description: "Competing interviews prevented fitting this interview into the overall schedule.",
  },
  NO_AVAILABILITY: {
    label: "No usable availability",
    description: "No usable future availability remains for this candidate.",
  },
  NO_COMPATIBLE_ASSIGNMENT: {
    label: "No compatible assignment",
    description: "No combination of interviewer, availability, and working hours satisfied all rules.",
  },
  RESOURCE_CONFLICT: {
    label: "Scheduling conflict",
    description: "No conflict-free assignment could be selected for this interview.",
  },
};

const CONFIDENCE_CATALOG = {
  proven: {
    label: "Proven cause",
    tone: "proven",
    description: "The available scheduling evidence establishes this blocker.",
  },
  contributing: {
    label: "Contributing factor",
    tone: "contributing",
    description: "This factor contributes to why the interview could not be placed.",
  },
  possible: {
    label: "Possible cause",
    tone: "possible",
    description: "A plausible explanation, not conclusively established as the sole cause.",
  },
};

const CHECK_STATUS_CATALOG = {
  passed: { label: "Passed", tone: "passed" },
  failed: { label: "Failed", tone: "failed" },
  contributing: { label: "Contributing", tone: "contributing" },
  unknown: { label: "Unknown", tone: "unknown" },
};

const CONSTRAINT_LABELS = {
  candidate_availability: "Candidate availability",
  interviewer_skills: "Interviewer skills",
  interviewer_availability: "Interviewer availability",
  working_hours: "Event working hours",
  common_time_slot: "Overlapping availability",
  breaks: "Breaks & duration",
  room_availability: "Room availability",
  interviewer_capacity: "Interviewer capacity",
  room_capacity: "Room capacity",
  candidate_round_order_and_buffer: "Round order & buffer",
  global_optimization: "Overall schedule capacity",
};

export function getReasonPresentation(reasonCode) {
  const code = typeof reasonCode === "string" ? reasonCode.trim() : "";
  if (code && REASON_CATALOG[code]) {
    return { code, ...REASON_CATALOG[code] };
  }
  const readable = code
    ? code
        .toLowerCase()
        .replace(/_/g, " ")
        .replace(/^\w/, (c) => c.toUpperCase())
    : "Unscheduled";
  return {
    code: code || "UNKNOWN",
    label: readable,
    description: "This interview could not be placed in the schedule.",
  };
}

export function getConfidencePresentation(confidence) {
  const key = typeof confidence === "string" ? confidence.toLowerCase() : "";
  if (CONFIDENCE_CATALOG[key]) {
    return CONFIDENCE_CATALOG[key];
  }
  return {
    label: "Unclassified",
    tone: "possible",
    description: "Confidence level was not specified.",
  };
}

export function getCheckPresentation(check) {
  const statusKey =
    typeof check?.status === "string" ? check.status.toLowerCase() : "unknown";
  const statusInfo = CHECK_STATUS_CATALOG[statusKey] || CHECK_STATUS_CATALOG.unknown;
  const constraintKey =
    typeof check?.constraint === "string" ? check.constraint : "";
  const label =
    CONSTRAINT_LABELS[constraintKey] ||
    (constraintKey
      ? constraintKey
          .replace(/_/g, " ")
          .replace(/^\w/, (c) => c.toUpperCase())
      : "Constraint check");
  return {
    constraint: constraintKey,
    label,
    status: statusKey,
    statusLabel: statusInfo.label,
    tone: statusInfo.tone,
    detail: check?.detail || "",
  };
}

export function getSuggestedActionTarget(targetArea) {
  if (targetArea === "rooms") {
    return { type: "route", to: "/coordinator/rooms", label: "Open Rooms" };
  }
  if (
    targetArea === "rounds" ||
    targetArea === "candidates" ||
    targetArea === "working-hours"
  ) {
    const labelByTab = {
      rounds: "Review Rounds",
      candidates: "Review Candidates",
      "working-hours": "Adjust Working Hours",
    };
    return { type: "tab", tab: targetArea, label: labelByTab[targetArea] };
  }
  return null;
}

export function buildDiagnosticsViewModel({
  scheduleResult,
  candidateNameById = new Map(),
}) {
  if (!scheduleResult) return null;

  const scheduleCount = Array.isArray(scheduleResult.schedule)
    ? scheduleResult.schedule.length
    : 0;
  const unscheduledList = Array.isArray(scheduleResult.unscheduled)
    ? scheduleResult.unscheduled
    : [];
  const rawDiag = scheduleResult.diagnostics || null;

  if (scheduleResult.status === "error" || rawDiag?.execution) {
    return {
      hasDiagnostics: Boolean(rawDiag),
      isExecutionError: true,
      execution: rawDiag?.execution || {
        category: "solver_failure",
        message:
          scheduleResult.message ||
          "The schedule could not be generated due to a system error.",
      },
      summary: {
        totalRequested:
          rawDiag?.summary?.totalRequested ?? scheduleCount + unscheduledList.length,
        scheduledCount: rawDiag?.summary?.scheduledCount ?? scheduleCount,
        unscheduledCount:
          rawDiag?.summary?.unscheduledCount ?? unscheduledList.length,
        headline:
          rawDiag?.execution?.message ||
          scheduleResult.message ||
          "Schedule generation did not complete.",
      },
      interviews: [],
    };
  }

  const diagByKey = new Map();
  for (const item of rawDiag?.interviews || []) {
    diagByKey.set(`${String(item.candidateId)}:${String(item.roundId)}`, item);
  }

  const items = [];
  const seenKeys = new Set();

  for (const u of unscheduledList) {
    const key = `${String(u.candidateId)}:${String(u.roundId)}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const diag = diagByKey.get(key) || null;
    const candidateName =
      candidateNameById.get(String(u.candidateId)) ||
      `Candidate #${u.candidateId}`;
    const primaryReason = getReasonPresentation(
      diag?.primaryReasonCode || u.reasonCode
    );
    const confidence = diag
      ? getConfidencePresentation(diag.confidence)
      : null;
    const severity = diag?.severity === "warning" ? "warning" : "blocker";
    const checks = Array.isArray(diag?.checks)
      ? diag.checks.map(getCheckPresentation)
      : [];
    const suggestedActions = Array.isArray(diag?.suggestedActions)
      ? diag.suggestedActions.map((act) => ({
          action: act?.action || "",
          target: getSuggestedActionTarget(act?.targetArea),
        })).filter((act) => act.action)
      : [];

    items.push({
      key,
      candidateId: String(u.candidateId),
      candidateName,
      roundId: String(u.roundId),
      primaryReason,
      severity,
      confidence,
      summary: diag?.summary || u.message || primaryReason.description,
      checks,
      suggestedActions,
      hasDetailedDiagnostics: Boolean(diag),
    });
  }

  const totalRequested =
    rawDiag?.summary?.totalRequested ?? scheduleCount + unscheduledList.length;
  const scheduledCount = rawDiag?.summary?.scheduledCount ?? scheduleCount;
  const unscheduledCount =
    rawDiag?.summary?.unscheduledCount ?? unscheduledList.length;

  let headline = "All requested interviews were scheduled.";
  if (unscheduledCount > 0) {
    headline = rawDiag
      ? `${scheduledCount} of ${totalRequested} interviews scheduled. Review the explanations below for the ${unscheduledCount} unscheduled interview${unscheduledCount === 1 ? "" : "s"}.`
      : `${scheduledCount} of ${totalRequested} interviews scheduled. Detailed diagnostics are not stored for previously saved drafts.`;
  }

  return {
    hasDiagnostics: Boolean(rawDiag),
    isExecutionError: false,
    execution: null,
    summary: {
      totalRequested,
      scheduledCount,
      unscheduledCount,
      headline,
    },
    interviews: items,
  };
}
