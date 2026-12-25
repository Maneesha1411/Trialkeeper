import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock
from zoneinfo import ZoneInfo

from ortools.sat.python import cp_model

from app.schemas.scheduling import SchedulingRequest, ScheduleStatus
from app.services.scheduling_solver import generate_schedule


EVENT_DATE = "2026-11-01"
OFFSET = "+05:30"


def timestamp(hour: int, minute: int = 0) -> str:
    return f"{EVENT_DATE}T{hour:02d}:{minute:02d}:00{OFFSET}"


def interval(start_hour: int, start_minute: int, end_hour: int, end_minute: int) -> dict:
    return {
        "startTime": timestamp(start_hour, start_minute),
        "endTime": timestamp(end_hour, end_minute),
    }


def round_input(round_id: str, order: int, skills: list[str] | None = None) -> dict:
    return {
        "roundId": round_id,
        "order": order,
        "durationMinutes": 30,
        "requiredSkills": skills or ["node.js"],
    }


def candidate_input(
    candidate_id: str,
    availability: list[dict] | None = None,
    breaks: list[dict] | None = None,
) -> dict:
    return {
        "candidateId": candidate_id,
        "availabilityIntervals": availability or [interval(9, 0, 12, 0)],
        "breaks": breaks or [],
    }


def interviewer_input(
    interviewer_id: str,
    skills: list[str] | None = None,
    availability: list[dict] | None = None,
    breaks: list[dict] | None = None,
) -> dict:
    return {
        "interviewerId": interviewer_id,
        "skills": skills or ["Node.js"],
        "availabilityIntervals": availability or [interval(9, 0, 12, 0)],
        "breaks": breaks or [],
    }


def scheduling_request(
    *,
    rounds: list[dict],
    candidates: list[dict],
    interviewers: list[dict],
    working_start: str = "09:00",
    working_end: str = "12:00",
    candidate_buffer: int = 0,
    interviewer_buffer: int = 0,
) -> SchedulingRequest:
    return SchedulingRequest.model_validate(
        {
            "eventId": "event-one",
            "timeZone": "Asia/Kolkata",
            "dateRange": {
                "startDate": EVENT_DATE,
                "endDate": EVENT_DATE,
            },
            "workingHours": [
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": working_start,
                    "endTime": working_end,
                }
            ],
            "bufferMinutes": {
                "candidate": candidate_buffer,
                "interviewer": interviewer_buffer,
            },
            "rounds": rounds,
            "candidates": candidates,
            "interviewers": interviewers,
        }
    )


def assert_no_overlap(test_case: unittest.TestCase, first, second) -> None:
    first_start = first.start_time.astimezone(timezone.utc)
    first_end = first.end_time.astimezone(timezone.utc)
    second_start = second.start_time.astimezone(timezone.utc)
    second_end = second.end_time.astimezone(timezone.utc)
    test_case.assertTrue(first_end <= second_start or second_end <= first_start)


class SchedulingSolverTests(unittest.TestCase):
    def test_schedules_one_candidate_round_with_exact_duration(self) -> None:
        request = SchedulingRequest.model_validate(
            {
                "eventId": "event-one",
                "timeZone": "Asia/Kolkata",
                "dateRange": {
                    "startDate": "2026-11-01",
                    "endDate": "2026-11-01",
                },
                "workingHours": [
                    {
                        "dayOfWeek": "SUNDAY",
                        "startTime": "09:00",
                        "endTime": "12:00",
                    }
                ],
                "bufferMinutes": {
                    "candidate": 10,
                    "interviewer": 10,
                },
                "rounds": [
                    {
                        "roundId": "technical",
                        "order": 1,
                        "durationMinutes": 30,
                        "requiredSkills": [" Node.js "],
                    }
                ],
                "candidates": [
                    {
                        "candidateId": "candidate-1",
                        "availabilityIntervals": [
                            {
                                "startTime": "2026-11-01T09:00:00+05:30",
                                "endTime": "2026-11-01T12:00:00+05:30",
                            }
                        ],
                        "breaks": [],
                    }
                ],
                "interviewers": [
                    {
                        "interviewerId": "interviewer-1",
                        "skills": ["node.js"],
                        "availabilityIntervals": [
                            {
                                "startTime": "2026-11-01T09:00:00+05:30",
                                "endTime": "2026-11-01T12:00:00+05:30",
                            }
                        ],
                        "breaks": [],
                    }
                ],
            }
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 1)
        self.assertEqual(response.unscheduled, [])

        interview = response.schedule[0]
        self.assertEqual(interview.candidate_id, "candidate-1")
        self.assertEqual(interview.round_id, "technical")
        self.assertEqual(interview.interviewer_id, "interviewer-1")
        self.assertEqual(interview.end_time - interview.start_time, timedelta(minutes=30))
        self.assertIsNotNone(interview.start_time.tzinfo)
        self.assertIsNotNone(interview.end_time.tzinfo)
        self.assertEqual(interview.start_time.utcoffset(), timezone.utc.utcoffset(None))

    def test_interviewer_without_required_skill_is_not_assigned(self) -> None:
        request = scheduling_request(
            rounds=[round_input("technical", 1, ["python"])],
            candidates=[candidate_input("candidate-1")],
            interviewers=[
                interviewer_input("interviewer-1", ["node.js"]),
            ],
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.UNSCHEDULABLE)
        self.assertEqual(response.schedule, [])
        self.assertEqual(len(response.unscheduled), 1)
        self.assertEqual(response.unscheduled[0].candidate_id, "candidate-1")
        self.assertEqual(response.unscheduled[0].round_id, "technical")
        self.assertNotIn(
            "interviewer-1",
            [interview.interviewer_id for interview in response.schedule],
        )

    def test_candidate_rounds_do_not_overlap(self) -> None:
        request = scheduling_request(
            rounds=[
                round_input("technical", 1),
                round_input("behavioral", 2),
            ],
            candidates=[candidate_input("candidate-1")],
            interviewers=[
                interviewer_input("interviewer-1"),
                interviewer_input("interviewer-2"),
            ],
            working_end="10:00",
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 2)
        assert_no_overlap(self, response.schedule[0], response.schedule[1])

    def test_interviewer_is_not_assigned_overlapping_interviews(self) -> None:
        request = scheduling_request(
            rounds=[round_input("technical", 1)],
            candidates=[
                candidate_input("candidate-1"),
                candidate_input("candidate-2"),
            ],
            interviewers=[interviewer_input("interviewer-1")],
            working_end="10:00",
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 2)
        self.assertTrue(
            all(item.interviewer_id == "interviewer-1" for item in response.schedule)
        )
        assert_no_overlap(self, response.schedule[0], response.schedule[1])

    def test_candidate_buffer_is_respected_between_rounds(self) -> None:
        request = scheduling_request(
            rounds=[
                round_input("technical", 1),
                round_input("behavioral", 2),
            ],
            candidates=[candidate_input("candidate-1")],
            interviewers=[
                interviewer_input("interviewer-1"),
                interviewer_input("interviewer-2"),
            ],
            working_end="10:10",
            candidate_buffer=10,
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        by_round = {item.round_id: item for item in response.schedule}
        gap = by_round["behavioral"].start_time - by_round["technical"].end_time
        self.assertGreaterEqual(gap, timedelta(minutes=10))

    def test_interviewer_buffer_is_respected_between_interviews(self) -> None:
        request = scheduling_request(
            rounds=[round_input("technical", 1)],
            candidates=[
                candidate_input("candidate-1"),
                candidate_input("candidate-2"),
            ],
            interviewers=[interviewer_input("interviewer-1")],
            working_end="10:10",
            interviewer_buffer=10,
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 2)
        first, second = sorted(response.schedule, key=lambda item: item.start_time)
        self.assertEqual(first.interviewer_id, second.interviewer_id)
        self.assertGreaterEqual(
            second.start_time - first.end_time,
            timedelta(minutes=10),
        )

    def test_round_order_is_respected(self) -> None:
        request = scheduling_request(
            rounds=[
                round_input("first", 1),
                round_input("second", 2),
            ],
            candidates=[candidate_input("candidate-1")],
            interviewers=[
                interviewer_input("interviewer-1"),
                interviewer_input("interviewer-2"),
            ],
            working_end="10:00",
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        by_round = {item.round_id: item for item in response.schedule}
        self.assertLessEqual(
            by_round["first"].end_time,
            by_round["second"].start_time,
        )

    def test_schedule_respects_breaks_and_working_hours(self) -> None:
        request = scheduling_request(
            rounds=[round_input("technical", 1)],
            candidates=[
                candidate_input(
                    "candidate-1",
                    breaks=[interval(10, 0, 10, 30)],
                )
            ],
            interviewers=[interviewer_input("interviewer-1")],
            working_start="10:00",
            working_end="11:00",
        )

        response = generate_schedule(request)

        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 1)
        interview = response.schedule[0]
        event_zone = ZoneInfo("Asia/Kolkata")
        start_local = interview.start_time.astimezone(event_zone)
        end_local = interview.end_time.astimezone(event_zone)
        self.assertGreaterEqual(start_local.time().isoformat(), "10:00:00")
        self.assertLessEqual(end_local.time().isoformat(), "11:00:00")
        self.assertFalse(
            interview.start_time < datetime.fromisoformat(timestamp(10, 30))
            and interview.end_time > datetime.fromisoformat(timestamp(10, 0))
        )

    def test_partial_and_unschedulable_results_include_unscheduled_interviews(self) -> None:
        partial_request = scheduling_request(
            rounds=[round_input("technical", 1)],
            candidates=[
                candidate_input("candidate-1", [interval(9, 0, 9, 30)]),
                candidate_input("candidate-2", [interval(9, 0, 9, 30)]),
            ],
            interviewers=[
                interviewer_input("interviewer-1", availability=[interval(9, 0, 9, 30)])
            ],
            working_end="10:00",
        )
        partial_response = generate_schedule(partial_request)

        self.assertEqual(partial_response.status, ScheduleStatus.PARTIAL)
        self.assertEqual(len(partial_response.schedule), 1)
        self.assertEqual(len(partial_response.unscheduled), 1)
        self.assertEqual(
            partial_response.unscheduled[0].round_id,
            "technical",
        )
        self.assertIn(
            partial_response.unscheduled[0].candidate_id,
            {"candidate-1", "candidate-2"},
        )

        unschedulable_request = scheduling_request(
            rounds=[round_input("technical", 1)],
            candidates=[
                candidate_input("candidate-3", [interval(9, 0, 9, 20)]),
            ],
            interviewers=[
                interviewer_input("interviewer-2", availability=[interval(9, 0, 9, 20)])
            ],
            working_end="10:00",
        )
        unschedulable_response = generate_schedule(unschedulable_request)

        self.assertEqual(unschedulable_response.status, ScheduleStatus.UNSCHEDULABLE)
        self.assertEqual(unschedulable_response.schedule, [])
        self.assertEqual(len(unschedulable_response.unscheduled), 1)
        self.assertEqual(
            unschedulable_response.unscheduled[0].candidate_id,
            "candidate-3",
        )
        self.assertEqual(
            unschedulable_response.unscheduled[0].round_id,
            "technical",
        )

    def test_rooms_prevent_double_booking_and_respect_busy_intervals(self) -> None:
        # Two candidates and two interviewers are available at 09:00-09:30,
        # but only one room is free at 09:00-09:30 (room-2 is busy 09:00-09:30).
        request_data = {
            "eventId": "event-rooms",
            "timeZone": "Asia/Kolkata",
            "dateRange": {"startDate": EVENT_DATE, "endDate": EVENT_DATE},
            "workingHours": [
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": "09:00:00",
                    "endTime": "10:00:00",
                }
            ],
            "bufferMinutes": {"candidate": 0, "interviewer": 0},
            "rounds": [round_input("technical", 1)],
            "candidates": [
                candidate_input("cand-1", [interval(9, 0, 9, 30)]),
                candidate_input("cand-2", [interval(9, 0, 10, 0)]),
            ],
            "interviewers": [
                interviewer_input("int-1", availability=[interval(9, 0, 10, 0)]),
                interviewer_input("int-2", availability=[interval(9, 0, 10, 0)]),
            ],
            "rooms": [
                {"roomId": "room-1", "busyIntervals": []},
                {"roomId": "room-2", "busyIntervals": [interval(9, 0, 9, 30)]},
            ],
        }
        response = generate_schedule(SchedulingRequest.model_validate(request_data))
        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 2)
        for item in response.schedule:
            self.assertIn(item.room_id, {"room-1", "room-2"})

        # Verify no two interviews overlap in the same room
        for i in range(len(response.schedule)):
            for j in range(i + 1, len(response.schedule)):
                left = response.schedule[i]
                right = response.schedule[j]
                if left.room_id == right.room_id:
                    self.assertTrue(
                        left.end_time <= right.start_time
                        or right.end_time <= left.start_time
                    )


class ScheduleDiagnosticsTests(unittest.TestCase):
    def _base_request(self, **overrides) -> dict:
        data = {
            "eventId": "evt-diag",
            "timeZone": "Asia/Kolkata",
            "dateRange": {"startDate": "2026-11-01", "endDate": "2026-11-01"},
            "workingHours": [
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": "09:00:00",
                    "endTime": "12:00:00",
                }
            ],
            "bufferMinutes": {"candidate": 0, "interviewer": 0},
            "rounds": [round_input("technical", 1)],
            "candidates": [candidate_input("cand-1", [interval(9, 0, 12, 0)])],
            "interviewers": [
                interviewer_input("int-1", availability=[interval(9, 0, 12, 0)])
            ],
            "rooms": [],
        }
        data.update(overrides)
        return data

    def test_all_success_diagnostics_summary_and_optional_rooms(self) -> None:
        response = generate_schedule(
            SchedulingRequest.model_validate(self._base_request())
        )
        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertIsNone(response.schedule[0].room_id)
        self.assertIsNotNone(response.diagnostics)
        self.assertEqual(response.diagnostics.summary.total_requested, 1)
        self.assertEqual(response.diagnostics.summary.scheduled_count, 1)
        self.assertEqual(response.diagnostics.summary.unscheduled_count, 0)
        self.assertEqual(response.diagnostics.interviews, [])

    def test_skill_shortage_is_proven_with_missing_skills(self) -> None:
        req = self._base_request(
            rounds=[round_input("sys", 1, skills=["rust", "distributed"])],
            interviewers=[
                interviewer_input(
                    "int-1", skills=["rust"], availability=[interval(9, 0, 12, 0)]
                )
            ],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        self.assertEqual(response.status, ScheduleStatus.UNSCHEDULABLE)
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "SKILL_SHORTAGE")
        self.assertEqual(diag.confidence.value, "proven")
        self.assertEqual(diag.evidence["qualifiedInterviewerCount"], 0)
        self.assertEqual(diag.evidence["missingSkills"], ["distributed"])

    def test_working_hours_missing_on_event_day(self) -> None:
        req = self._base_request(
            workingHours=[
                {
                    "dayOfWeek": "MONDAY",
                    "startTime": "09:00:00",
                    "endTime": "12:00:00",
                }
            ]
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "WORKING_HOURS_MISSING")
        self.assertEqual(diag.confidence.value, "proven")

    def test_working_hours_too_short_for_duration(self) -> None:
        req = self._base_request(
            workingHours=[
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": "09:00:00",
                    "endTime": "09:25:00",
                }
            ],
            rounds=[round_input("technical", 1)],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "WORKING_HOURS_TOO_SHORT")
        self.assertEqual(diag.confidence.value, "proven")

    def test_candidate_availability_conflict_outside_working_hours(self) -> None:
        req = self._base_request(
            candidates=[candidate_input("cand-1", [interval(13, 0, 15, 0)])]
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "CANDIDATE_AVAILABILITY_CONFLICT")
        self.assertEqual(diag.confidence.value, "proven")

    def test_interviewer_availability_shortage_outside_working_hours(self) -> None:
        req = self._base_request(
            interviewers=[
                interviewer_input("int-1", availability=[interval(13, 0, 15, 0)])
            ]
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "INTERVIEWER_AVAILABILITY_SHORTAGE")
        self.assertEqual(diag.confidence.value, "proven")

    def test_no_common_time_slot_between_candidate_and_interviewer(self) -> None:
        req = self._base_request(
            candidates=[candidate_input("cand-1", [interval(9, 0, 10, 0)])],
            interviewers=[
                interviewer_input("int-1", availability=[interval(10, 0, 11, 0)])
            ],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "NO_COMMON_TIME_SLOT")
        self.assertEqual(diag.confidence.value, "proven")

    def test_breaks_eliminate_overlapping_slots(self) -> None:
        req = self._base_request(
            candidates=[
                {
                    "candidateId": "cand-1",
                    "availabilityIntervals": [interval(9, 0, 10, 0)],
                    "breaks": [interval(9, 15, 9, 45)],
                }
            ],
            interviewers=[
                interviewer_input("int-1", availability=[interval(9, 0, 10, 0)])
            ],
            rounds=[round_input("technical", 1)],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "DURATION_OR_BREAK_CONFLICT")
        self.assertEqual(diag.confidence.value, "proven")

    def test_room_booking_conflict_blocks_all_slots(self) -> None:
        req = self._base_request(
            candidates=[candidate_input("cand-1", [interval(9, 0, 10, 0)])],
            interviewers=[
                interviewer_input("int-1", availability=[interval(9, 0, 10, 0)])
            ],
            rooms=[{"roomId": "room-1", "busyIntervals": [interval(9, 0, 10, 0)]}],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "ROOM_BOOKING_CONFLICT")
        self.assertEqual(diag.confidence.value, "proven")

    def test_interviewer_capacity_shortage_contention(self) -> None:
        req = self._base_request(
            workingHours=[
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": "09:00:00",
                    "endTime": "09:30:00",
                }
            ],
            candidates=[
                candidate_input("cand-1", [interval(9, 0, 9, 30)]),
                candidate_input("cand-2", [interval(9, 0, 9, 30)]),
            ],
            interviewers=[
                interviewer_input("int-1", availability=[interval(9, 0, 9, 30)])
            ],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        self.assertEqual(response.status, ScheduleStatus.PARTIAL)
        self.assertEqual(len(response.schedule), 1)
        self.assertEqual(len(response.unscheduled), 1)
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "INTERVIEWER_CAPACITY_SHORTAGE")
        self.assertEqual(diag.confidence.value, "contributing")

    def test_room_capacity_shortage_contention(self) -> None:
        req = self._base_request(
            workingHours=[
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": "09:00:00",
                    "endTime": "09:30:00",
                }
            ],
            candidates=[
                candidate_input("cand-1", [interval(9, 0, 9, 30)]),
                candidate_input("cand-2", [interval(9, 0, 9, 30)]),
            ],
            interviewers=[
                interviewer_input("int-1", availability=[interval(9, 0, 9, 30)]),
                interviewer_input("int-2", availability=[interval(9, 0, 9, 30)]),
            ],
            rooms=[{"roomId": "room-1", "busyIntervals": []}],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        self.assertEqual(response.status, ScheduleStatus.PARTIAL)
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.primary_reason_code, "ROOM_CAPACITY_SHORTAGE")
        self.assertEqual(diag.confidence.value, "contributing")

    def test_candidate_round_order_or_buffer_contention(self) -> None:
        req = self._base_request(
            workingHours=[
                {
                    "dayOfWeek": "SUNDAY",
                    "startTime": "09:00:00",
                    "endTime": "10:00:00",
                }
            ],
            bufferMinutes={"candidate": 15, "interviewer": 0},
            rounds=[
                round_input("r1", 1),
                round_input("r2", 2),
            ],
            candidates=[candidate_input("cand-1", [interval(9, 0, 10, 0)])],
            interviewers=[
                interviewer_input("int-1", availability=[interval(9, 0, 10, 0)]),
                interviewer_input("int-2", availability=[interval(9, 0, 10, 0)]),
            ],
        )
        response = generate_schedule(SchedulingRequest.model_validate(req))
        self.assertEqual(response.status, ScheduleStatus.PARTIAL)
        diag = response.diagnostics.interviews[0]
        self.assertIn("CANDIDATE_ROUND_ORDER_OR_BUFFER", diag.reason_codes)

    def test_solver_unknown_status_returns_execution_diagnostic_only(self) -> None:
        req = SchedulingRequest.model_validate(self._base_request())
        with mock.patch(
            "app.services.scheduling_solver._solve_model",
            return_value=(cp_model.UNKNOWN, []),
        ):
            response = generate_schedule(req)
        self.assertEqual(response.status, ScheduleStatus.ERROR)
        self.assertIsNotNone(response.diagnostics)
        self.assertEqual(response.diagnostics.interviews, [])
        self.assertIsNotNone(response.diagnostics.execution)
        self.assertEqual(response.diagnostics.execution.category, "solver_no_solution")
        self.assertEqual(response.diagnostics.execution.solver_status, "UNKNOWN")

    def test_solver_infeasible_and_model_invalid_execution_diagnostics(self) -> None:
        req = SchedulingRequest.model_validate(self._base_request())
        for status, expected_name in (
            (cp_model.INFEASIBLE, "INFEASIBLE"),
            (cp_model.MODEL_INVALID, "MODEL_INVALID"),
        ):
            with mock.patch(
                "app.services.scheduling_solver._solve_model",
                return_value=(status, []),
            ):
                response = generate_schedule(req)
            self.assertEqual(response.status, ScheduleStatus.ERROR)
            self.assertEqual(response.diagnostics.interviews, [])
            self.assertEqual(response.diagnostics.execution.solver_status, expected_name)

    def test_feasible_status_uses_warning_severity_and_possible_confidence(self) -> None:
        req = SchedulingRequest.model_validate(
            self._base_request(
                workingHours=[
                    {"dayOfWeek": "SUNDAY", "startTime": "09:00:00", "endTime": "09:30:00"}
                ],
                candidates=[
                    candidate_input("cand-1", [interval(9, 0, 9, 30)]),
                    candidate_input("cand-2", [interval(9, 0, 9, 30)]),
                ],
                interviewers=[
                    interviewer_input("int-1", availability=[interval(9, 0, 9, 30)])
                ],
            )
        )
        selected_one = [
            {
                "candidate_id": "cand-1",
                "round_id": "technical",
                "round_order": 1,
                "interviewer_id": "int-1",
                "room_id": None,
                "start": datetime(2026, 11, 1, 3, 30, tzinfo=timezone.utc),
                "end": datetime(2026, 11, 1, 4, 0, tzinfo=timezone.utc),
            }
        ]
        with mock.patch(
            "app.services.scheduling_solver._solve_model",
            return_value=(cp_model.FEASIBLE, selected_one),
        ):
            response = generate_schedule(req)
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.severity.value, "warning")
        self.assertEqual(diag.confidence.value, "possible")
        self.assertEqual(diag.evidence["solverStatus"], "FEASIBLE")

    def test_multi_resource_contention_and_global_fallback(self) -> None:
        req = SchedulingRequest.model_validate(
            self._base_request(
                workingHours=[
                    {"dayOfWeek": "SUNDAY", "startTime": "09:00:00", "endTime": "09:30:00"}
                ],
                candidates=[
                    candidate_input("cand-1", [interval(9, 0, 9, 30)]),
                    candidate_input("cand-2", [interval(9, 0, 9, 30)]),
                ],
                interviewers=[
                    interviewer_input("int-1", availability=[interval(9, 0, 9, 30)])
                ],
                rooms=[{"roomId": "room-1", "busyIntervals": []}],
            )
        )
        response = generate_schedule(req)
        diag = response.diagnostics.interviews[0]
        self.assertEqual(diag.confidence.value, "possible")
        self.assertIn("INTERVIEWER_CAPACITY_SHORTAGE", diag.reason_codes)
        self.assertIn("ROOM_CAPACITY_SHORTAGE", diag.reason_codes)

        # Fallback GLOBAL_RESOURCE_CONTENTION when solver returns FEASIBLE with empty selection
        with mock.patch(
            "app.services.scheduling_solver._solve_model",
            return_value=(cp_model.FEASIBLE, []),
        ):
            fallback_res = generate_schedule(req)
        fallback_diag = fallback_res.diagnostics.interviews[0]
        self.assertEqual(fallback_diag.primary_reason_code, "GLOBAL_RESOURCE_CONTENTION")
        self.assertEqual(fallback_diag.confidence.value, "possible")


if __name__ == "__main__":
    unittest.main()
