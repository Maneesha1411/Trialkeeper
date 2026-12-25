import assert from "node:assert/strict";
import test from "node:test";
import { normalizeScheduleDraft } from "../src/api/client.js";
import {
  buildDiagnosticsViewModel,
  getCheckPresentation,
  getConfidencePresentation,
  getReasonPresentation,
  getSuggestedActionTarget,
} from "../src/utils/scheduleDiagnostics.js";

const ALL_REASON_CODES = [
  "CANDIDATE_AVAILABILITY_MISSING",
  "CANDIDATE_AVAILABILITY_OUTSIDE_EVENT",
  "CANDIDATE_AVAILABILITY_IN_PAST",
  "CANDIDATE_AVAILABILITY_CONFLICT",
  "SKILL_SHORTAGE",
  "INTERVIEWER_AVAILABILITY_MISSING",
  "INTERVIEWER_AVAILABILITY_SHORTAGE",
  "WORKING_HOURS_MISSING",
  "WORKING_HOURS_TOO_SHORT",
  "NO_COMMON_TIME_SLOT",
  "DURATION_OR_BREAK_CONFLICT",
  "ROOM_BOOKING_CONFLICT",
  "INTERVIEWER_CAPACITY_SHORTAGE",
  "ROOM_CAPACITY_SHORTAGE",
  "CANDIDATE_ROUND_ORDER_OR_BUFFER",
  "GLOBAL_RESOURCE_CONTENTION",
  "NO_AVAILABILITY",
  "NO_COMPATIBLE_ASSIGNMENT",
  "RESOURCE_CONFLICT",
];

test("supports all documented reason codes and safely handles unknown fallback codes", () => {
  for (const code of ALL_REASON_CODES) {
    const info = getReasonPresentation(code);
    assert.equal(info.code, code);
    assert.ok(info.label.length > 0);
    assert.ok(info.description.length > 0);
    assert.notEqual(info.label, code);
  }

  const unknown = getReasonPresentation("SOME_FUTURE_REASON_CODE");
  assert.equal(unknown.code, "SOME_FUTURE_REASON_CODE");
  assert.equal(unknown.label, "Some future reason code");
  assert.ok(unknown.description.length > 0);

  const empty = getReasonPresentation(null);
  assert.equal(empty.code, "UNKNOWN");
  assert.equal(empty.label, "Unscheduled");
});

test("distinguishes proven, contributing, and possible confidence presentations", () => {
  const proven = getConfidencePresentation("proven");
  const contributing = getConfidencePresentation("contributing");
  const possible = getConfidencePresentation("possible");

  assert.equal(proven.tone, "proven");
  assert.equal(proven.label, "Proven cause");

  assert.equal(contributing.tone, "contributing");
  assert.equal(contributing.label, "Contributing factor");

  assert.equal(possible.tone, "possible");
  assert.equal(possible.label, "Possible cause");
  assert.match(possible.description, /not conclusively/i);
});

test("builds view model for multiple unscheduled interviews with checks and empty suggestedActions", () => {
  const candidateNameById = new Map([
    ["21", "Alex Rivera"],
    ["22", "Samira Chen"],
  ]);

  const vm = buildDiagnosticsViewModel({
    candidateNameById,
    scheduleResult: {
      status: "partial",
      schedule: [
        {
          candidateId: "21",
          roundId: "screen",
          interviewerId: "31",
          interviewerName: "Jordan Lee",
          startTime: "2027-01-04T09:00:00.000Z",
          endTime: "2027-01-04T09:30:00.000Z",
        },
      ],
      unscheduled: [
        {
          candidateId: "21",
          roundId: "system",
          reasonCode: "NO_COMPATIBLE_ASSIGNMENT",
          message: "No qualified interviewer.",
        },
        {
          candidateId: "22",
          roundId: "screen",
          reasonCode: "NO_AVAILABILITY",
          message: "Candidate has no usable availability.",
        },
      ],
      diagnostics: {
        summary: {
          totalRequested: 3,
          scheduledCount: 1,
          unscheduledCount: 2,
          byReason: {
            SKILL_SHORTAGE: 1,
            CANDIDATE_AVAILABILITY_OUTSIDE_EVENT: 1,
          },
        },
        interviews: [
          {
            candidateId: "21",
            roundId: "system",
            severity: "blocker",
            confidence: "proven",
            primaryReasonCode: "SKILL_SHORTAGE",
            reasonCodes: ["SKILL_SHORTAGE"],
            summary: "No interviewer has all required skills (distributed).",
            checks: [
              {
                constraint: "interviewer_skills",
                status: "failed",
                detail: "0 qualified interviewers.",
              },
            ],
            suggestedActions: [
              {
                action: "Update round skills or assign a qualified interviewer.",
                targetArea: "rounds",
              },
            ],
          },
          {
            candidateId: "22",
            roundId: "screen",
            severity: "warning",
            confidence: "possible",
            primaryReasonCode: "CANDIDATE_AVAILABILITY_OUTSIDE_EVENT",
            reasonCodes: ["CANDIDATE_AVAILABILITY_OUTSIDE_EVENT"],
            summary: "Availability falls outside event dates.",
            checks: [],
            suggestedActions: [],
          },
        ],
        execution: null,
      },
    },
  });

  assert.equal(vm.hasDiagnostics, true);
  assert.equal(vm.isExecutionError, false);
  assert.equal(vm.summary.totalRequested, 3);
  assert.equal(vm.summary.scheduledCount, 1);
  assert.equal(vm.summary.unscheduledCount, 2);
  assert.equal(vm.interviews.length, 2);

  assert.equal(vm.interviews[0].candidateName, "Alex Rivera");
  assert.equal(vm.interviews[0].primaryReason.label, "Missing interviewer skills");
  assert.equal(vm.interviews[0].confidence.tone, "proven");
  assert.equal(vm.interviews[0].checks[0].statusLabel, "Failed");
  assert.equal(vm.interviews[0].suggestedActions[0].target.tab, "rounds");

  assert.equal(vm.interviews[1].candidateName, "Samira Chen");
  assert.equal(vm.interviews[1].severity, "warning");
  assert.equal(vm.interviews[1].confidence.tone, "possible");
  assert.equal(vm.interviews[1].suggestedActions.length, 0);
});

test("handles missing diagnostics (older backend response) without fabricating explanations", () => {
  const vm = buildDiagnosticsViewModel({
    candidateNameById: new Map([["21", "Alex Rivera"]]),
    scheduleResult: {
      status: "partial",
      schedule: [],
      unscheduled: [
        {
          candidateId: "21",
          roundId: "screen",
          reasonCode: "NO_COMPATIBLE_ASSIGNMENT",
          message: "No compatible assignment found.",
        },
      ],
      diagnostics: null,
    },
  });

  assert.equal(vm.hasDiagnostics, false);
  assert.equal(vm.interviews.length, 1);
  assert.equal(vm.interviews[0].hasDetailedDiagnostics, false);
  assert.equal(vm.interviews[0].confidence, null);
  assert.equal(vm.interviews[0].checks.length, 0);
  assert.equal(vm.interviews[0].suggestedActions.length, 0);
  assert.equal(vm.interviews[0].primaryReason.label, "No compatible assignment");
});

test("handles all-scheduled responses and execution errors cleanly", () => {
  const successVm = buildDiagnosticsViewModel({
    scheduleResult: {
      status: "success",
      schedule: [
        {
          candidateId: "21",
          roundId: "screen",
          interviewerId: "31",
          startTime: "2027-01-04T09:00:00.000Z",
          endTime: "2027-01-04T09:30:00.000Z",
        },
      ],
      unscheduled: [],
      diagnostics: {
        summary: {
          totalRequested: 1,
          scheduledCount: 1,
          unscheduledCount: 0,
          byReason: {},
        },
        interviews: [],
        execution: null,
      },
    },
  });

  assert.equal(successVm.summary.scheduledCount, 1);
  assert.equal(successVm.summary.unscheduledCount, 0);
  assert.equal(successVm.interviews.length, 0);

  const errorVm = buildDiagnosticsViewModel({
    scheduleResult: {
      status: "error",
      message: "Solver timed out.",
      schedule: [],
      unscheduled: [],
      diagnostics: {
        summary: {
          totalRequested: 2,
          scheduledCount: 0,
          unscheduledCount: 0,
          byReason: {},
        },
        interviews: [],
        execution: {
          category: "solver_no_solution",
          solverStatus: "UNKNOWN",
          message: "CP-SAT finished with status UNKNOWN.",
        },
      },
    },
  });

  assert.equal(errorVm.isExecutionError, true);
  assert.equal(errorVm.interviews.length, 0);
  assert.equal(errorVm.execution.solverStatus, "UNKNOWN");
});

test("normalizeScheduleDraft preserves diagnostics when present and defaults to null when absent", () => {
  const withDiag = normalizeScheduleDraft({
    scheduleId: "10",
    eventId: "5",
    status: "partial",
    message: "Partial",
    schedule: [],
    unscheduled: [],
    errors: [],
    diagnostics: {
      summary: { totalRequested: 1, scheduledCount: 0, unscheduledCount: 1 },
      interviews: [{ candidateId: "21", roundId: "screen" }],
      execution: null,
    },
  });
  assert.ok(withDiag.diagnostics);
  assert.equal(withDiag.diagnostics.interviews.length, 1);

  const withoutDiag = normalizeScheduleDraft({
    id: "10",
    eventId: "5",
    status: "draft",
    solverStatus: "success",
    message: "OK",
    assignments: [],
    unscheduled: [],
  });
  assert.equal(withoutDiag.diagnostics, null);

  assert.equal(getSuggestedActionTarget("rooms")?.to, "/coordinator/rooms");
  assert.equal(getSuggestedActionTarget("working-hours")?.tab, "working-hours");
  assert.equal(getSuggestedActionTarget("unknown"), null);
  assert.equal(
    getCheckPresentation({ constraint: "breaks", status: "contributing" }).tone,
    "contributing"
  );
});
