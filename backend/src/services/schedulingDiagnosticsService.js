const { normalizeSkill } = require("./schedulingValidation");

const buildCandidateDiagnostics = ({
  excludedCandidates = [],
  candidateDiagnosticsById = new Map(),
  rounds = [],
  candidateBufferMinutes = 0,
}) => {
  const diagnostics = [];

  for (const excluded of excludedCandidates) {
    const candidateId = String(excluded.candidateId);
    const info = candidateDiagnosticsById.get(candidateId) || {
      hasAnyAvailability: false,
      rawIntervalCount: 0,
      futureRawIntervalCount: 0,
      conflictIntervalCount: 0,
      conflictEliminatedFuture: false,
    };

    let primaryReasonCode = "CANDIDATE_AVAILABILITY_MISSING";
    let confidence = "proven";
    let summary = "Candidate has no availability configured for this event.";
    let detail = "No candidate availability intervals exist for this event.";
    let action = "Ask the candidate to submit availability for this event.";

    if (info.rawIntervalCount === 0 && info.hasAnyAvailability) {
      primaryReasonCode = "CANDIDATE_AVAILABILITY_OUTSIDE_EVENT";
      summary = "Candidate availability is entirely outside the event date range.";
      detail =
        "Configured availability records exist, but none overlap the event date range.";
      action = "Ask the candidate to add availability within the event dates.";
    } else if (info.rawIntervalCount > 0 && info.futureRawIntervalCount === 0) {
      primaryReasonCode = "CANDIDATE_AVAILABILITY_IN_PAST";
      summary = "Candidate availability is entirely in the past.";
      detail =
        "Configured availability exists within the event range, but all intervals have already passed.";
      action = "Ask the candidate to add future availability within the event dates.";
    } else if (info.futureRawIntervalCount > 0 && info.conflictEliminatedFuture) {
      primaryReasonCode = "CANDIDATE_AVAILABILITY_CONFLICT";
      summary =
        "Candidate future availability is fully consumed by existing bookings or active holds.";
      detail =
        "Configured future availability was eliminated after subtracting confirmed bookings, active holds, and candidate buffers.";
      action =
        "Ask the candidate to add more availability or review existing bookings and holds.";
    } else if (info.futureRawIntervalCount > 0) {
      primaryReasonCode = "CANDIDATE_AVAILABILITY_CONFLICT";
      confidence = "possible";
      summary =
        "Candidate future availability did not leave any usable scheduling interval.";
      detail =
        "Future availability existed in the event range, but no valid future interval remained after preprocessing.";
      action = "Ask the candidate to add broader availability intervals.";
    }

    for (const round of rounds) {
      diagnostics.push({
        candidateId,
        roundId: round.roundId,
        severity: "blocker",
        confidence,
        primaryReasonCode,
        reasonCodes: [primaryReasonCode],
        summary,
        evidence: {
          hasAnyAvailability: info.hasAnyAvailability,
          rawIntervalCount: info.rawIntervalCount,
          futureRawIntervalCount: info.futureRawIntervalCount,
          conflictIntervalCount: info.conflictIntervalCount,
          conflictEliminatedFuture: info.conflictEliminatedFuture,
          candidateBufferMinutes,
        },
        checks: [
          {
            constraint: "candidate_availability",
            status: "failed",
            detail,
          },
        ],
        suggestedActions: [
          {
            action,
            targetArea: "candidates",
          },
        ],
      });
    }
  }

  return diagnostics;
};

const classifyInterviewerBlocker = (iv) => {
  if (iv.futureFreeIntervalCount > 0) {
    return "usable";
  }
  if (iv.rawIntervalCount === 0) {
    return iv.hasAnyAvailability ? "outside_event" : "no_availability";
  }
  if (iv.futureRawIntervalCount === 0) {
    return "past";
  }
  if (iv.conflictEliminatedFuture) {
    return "conflict";
  }
  return "other";
};

const reconcileInterviewerDiagnostic = (
  diag,
  { round, interviewerDiagnosticsPool = [] }
) => {
  if (
    !diag ||
    (diag.primaryReasonCode !== "SKILL_SHORTAGE" &&
      diag.evidence?.qualifiedInterviewerCount !== 0)
  ) {
    return diag;
  }

  const requiredSkills = (round?.requiredSkills || []).map(normalizeSkill);
  const qualified = interviewerDiagnosticsPool.filter((iv) =>
    requiredSkills.every((skill) =>
      (iv.skills || []).some((s) => normalizeSkill(s) === skill)
    )
  );

  if (qualified.length === 0) {
    return diag;
  }

  const classifications = qualified.map(classifyInterviewerBlocker);
  const uniqueCauses = new Set(classifications);
  const counts = {
    noAvailabilityCount: classifications.filter((c) => c === "no_availability").length,
    outsideEventCount: classifications.filter((c) => c === "outside_event").length,
    pastOnlyCount: classifications.filter((c) => c === "past").length,
    conflictConsumedCount: classifications.filter((c) => c === "conflict").length,
    usableCount: classifications.filter((c) => c === "usable").length,
  };

  let primaryReasonCode = "INTERVIEWER_AVAILABILITY_SHORTAGE";
  let confidence = "possible";
  let summary =
    "Qualified interviewer(s) exist, but their availability could not be used.";
  let detail =
    "Configured interviewers possess the required skills, but mixed or undetermined availability constraints prevented scheduling.";

  if (uniqueCauses.size === 1) {
    const soleCause = [...uniqueCauses][0];
    if (soleCause === "no_availability") {
      primaryReasonCode = "INTERVIEWER_AVAILABILITY_MISSING";
      confidence = "proven";
      summary =
        "Qualified interviewer(s) exist, but none have configured availability.";
      detail =
        "Configured interviewers match the required skills, but zero availability intervals exist.";
    } else if (soleCause === "outside_event") {
      confidence = "proven";
      summary =
        "Qualified interviewer(s) exist, but their availability is entirely outside the event date range.";
      detail =
        "Configured interviewers match the required skills, but none have availability overlapping the event dates.";
    } else if (soleCause === "past") {
      confidence = "proven";
      summary =
        "Qualified interviewer(s) exist, but their availability is entirely in the past.";
      detail =
        "Configured interviewers match the required skills, but all event-range availability has already passed.";
    } else if (soleCause === "conflict") {
      confidence = "proven";
      summary =
        "Qualified interviewer(s) exist, but their future availability is consumed by existing bookings or holds.";
      detail =
        "Bookings/holds and interviewer buffers eliminated all future availability for every qualified interviewer.";
    }
  } else {
    const causeLabels = [];
    if (counts.noAvailabilityCount > 0) causeLabels.push("missing availability");
    if (counts.outsideEventCount > 0) causeLabels.push("outside-event availability");
    if (counts.pastOnlyCount > 0) causeLabels.push("past availability");
    if (counts.conflictConsumedCount > 0) causeLabels.push("booking/hold conflicts");
    if (causeLabels.length > 0) {
      summary = `Qualified interviewers have mixed availability blockers (${causeLabels.join(", ")}).`;
      detail = `Across ${qualified.length} qualified interviewer(s): ${causeLabels.join("; ")}.`;
    }
  }

  return {
    ...diag,
    severity: "blocker",
    confidence,
    primaryReasonCode,
    reasonCodes: [primaryReasonCode],
    summary,
    evidence: {
      ...(diag.evidence || {}),
      qualifiedInterviewerCount: qualified.length,
      ...counts,
      qualifiedConflictIntervalCount: qualified.reduce(
        (sum, iv) => sum + iv.conflictIntervalCount,
        0
      ),
    },
    checks: [
      {
        constraint: "interviewer_skills",
        status: "passed",
        detail: `${qualified.length} configured interviewer(s) match required skills.`,
      },
      {
        constraint: "interviewer_availability",
        status: "failed",
        detail,
      },
    ],
    suggestedActions: [
      {
        action:
          "Expand future availability for qualified interviewers or review their existing bookings and holds.",
        targetArea: "working-hours",
      },
    ],
  };
};

const fallbackDiagnosticFromUnscheduled = (
  item,
  { round, interviewerDiagnosticsPool = [] }
) => {
  const base = {
    candidateId: String(item.candidateId),
    roundId: String(item.roundId),
    severity: "blocker",
    confidence: "possible",
    primaryReasonCode: item.reasonCode,
    reasonCodes: [item.reasonCode],
    summary: item.message,
    evidence: {},
    checks: [],
    suggestedActions: [],
  };

  if (item.reasonCode === "NO_COMPATIBLE_ASSIGNMENT") {
    const requiredSkills = (round?.requiredSkills || []).map(normalizeSkill);
    const qualified = interviewerDiagnosticsPool.filter((iv) =>
      requiredSkills.every((skill) =>
        (iv.skills || []).some((s) => normalizeSkill(s) === skill)
      )
    );
    if (qualified.length === 0) {
      return {
        ...base,
        confidence: "proven",
        primaryReasonCode: "SKILL_SHORTAGE",
        reasonCodes: ["SKILL_SHORTAGE"],
        summary: "No configured interviewer has all required skills for this round.",
        evidence: {
          requiredSkills: round?.requiredSkills || [],
          qualifiedInterviewerCount: 0,
        },
        checks: [
          {
            constraint: "interviewer_skills",
            status: "failed",
            detail: "No configured interviewer has all required skills.",
          },
        ],
        suggestedActions: [
          {
            action: "Add an interviewer with the required skills or update round requirements.",
            targetArea: "rounds",
          },
        ],
      };
    }
    return reconcileInterviewerDiagnostic(
      {
        ...base,
        evidence: { qualifiedInterviewerCount: 0 },
      },
      { round, interviewerDiagnosticsPool }
    );
  }

  return base;
};

const mergeScheduleDiagnostics = ({
  finalResponse,
  pythonDiagnostics = null,
  excludedCandidates = [],
  candidateDiagnosticsById = new Map(),
  interviewerDiagnosticsPool = [],
  fullRequest,
}) => {
  if (!finalResponse || finalResponse.status === "error") {
    return pythonDiagnostics || null;
  }

  const roundsById = new Map(
    (fullRequest?.rounds || []).map((r) => [String(r.roundId), r])
  );
  const scheduledKeys = new Set(
    (finalResponse.schedule || []).map(
      (item) => `${String(item.candidateId)}:${String(item.roundId)}`
    )
  );
  const unscheduledByKey = new Map(
    (finalResponse.unscheduled || []).map((item) => [
      `${String(item.candidateId)}:${String(item.roundId)}`,
      item,
    ])
  );

  const interviewsByKey = new Map();

  const nodeExcluded = buildCandidateDiagnostics({
    excludedCandidates,
    candidateDiagnosticsById,
    rounds: fullRequest?.rounds || [],
    candidateBufferMinutes: Number(fullRequest?.bufferMinutes?.candidate || 0),
  });
  for (const diag of nodeExcluded) {
    const key = `${diag.candidateId}:${diag.roundId}`;
    if (!scheduledKeys.has(key) && unscheduledByKey.has(key)) {
      interviewsByKey.set(key, diag);
    }
  }

  for (const diag of pythonDiagnostics?.interviews || []) {
    const key = `${String(diag.candidateId)}:${String(diag.roundId)}`;
    if (scheduledKeys.has(key) || !unscheduledByKey.has(key) || interviewsByKey.has(key)) {
      continue;
    }
    const round = roundsById.get(String(diag.roundId));
    interviewsByKey.set(
      key,
      reconcileInterviewerDiagnostic(diag, {
        round,
        interviewerDiagnosticsPool,
      })
    );
  }

  for (const [key, item] of unscheduledByKey.entries()) {
    if (scheduledKeys.has(key) || interviewsByKey.has(key)) {
      continue;
    }
    const round = roundsById.get(String(item.roundId));
    interviewsByKey.set(
      key,
      fallbackDiagnosticFromUnscheduled(item, {
        round,
        interviewerDiagnosticsPool,
      })
    );
  }

  const interviews = [...interviewsByKey.values()];
  const byReason = {};
  for (const diag of interviews) {
    byReason[diag.primaryReasonCode] = (byReason[diag.primaryReasonCode] || 0) + 1;
  }

  const scheduledCount = (finalResponse.schedule || []).length;
  const unscheduledCount = (finalResponse.unscheduled || []).length;

  return {
    summary: {
      totalRequested: scheduledCount + unscheduledCount,
      scheduledCount,
      unscheduledCount,
      byReason,
    },
    interviews,
    execution: pythonDiagnostics?.execution ?? null,
  };
};

module.exports = {
  buildCandidateDiagnostics,
  mergeScheduleDiagnostics,
  reconcileInterviewerDiagnostic,
};
