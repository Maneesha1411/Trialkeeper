import time
import unittest

from app.schemas.scheduling import ScheduleStatus, SchedulingRequest
from app.services.scheduling_solver import generate_schedule


def build_request(candidates, interviewers, rooms, rounds=3):
    """One event day, 09:00-17:00 in India, with everyone free all day."""
    day = [{"startTime": "2027-01-11T03:30:00Z", "endTime": "2027-01-11T11:30:00Z"}]
    return SchedulingRequest.model_validate(
        {
            "eventId": "1",
            "timeZone": "Asia/Kolkata",
            "dateRange": {"startDate": "2027-01-11", "endDate": "2027-01-11"},
            "workingHours": [
                {"dayOfWeek": "MONDAY", "startTime": "09:00", "endTime": "17:00"}
            ],
            "bufferMinutes": {"candidate": 0, "interviewer": 0},
            "rounds": [
                {"roundId": f"R{n}", "order": n, "durationMinutes": 45}
                for n in range(1, rounds + 1)
            ],
            "candidates": [
                {"candidateId": f"c{n}", "availabilityIntervals": day}
                for n in range(candidates)
            ],
            "interviewers": [
                {"interviewerId": f"i{n}", "availabilityIntervals": day}
                for n in range(interviewers)
            ],
            "rooms": [{"roomId": f"room{n}"} for n in range(rooms)],
        }
    )


class SchedulingScaleTests(unittest.TestCase):
    def assert_no_double_booking(self, schedule):
        for field in ("candidate_id", "interviewer_id", "room_id"):
            by_resource = {}
            for item in schedule:
                by_resource.setdefault(getattr(item, field), []).append(item)
            for items in by_resource.values():
                items.sort(key=lambda item: item.start_time)
                for previous, current in zip(items, items[1:]):
                    self.assertLessEqual(previous.end_time, current.start_time)

    def test_twenty_candidates_three_rounds_with_rooms_is_fast(self):
        started = time.monotonic()
        response = generate_schedule(build_request(20, 8, 8))
        self.assertLess(time.monotonic() - started, 10)
        self.assertEqual(response.status, ScheduleStatus.SUCCESS)
        self.assertEqual(len(response.schedule), 60)
        self.assert_no_double_booking(response.schedule)

    def test_overcrowded_event_returns_best_partial_schedule(self):
        # Two rooms fit at most 10 interviews of 45 minutes each in 8 hours.
        response = generate_schedule(build_request(10, 4, 2))
        self.assertEqual(response.status, ScheduleStatus.PARTIAL)
        self.assertEqual(len(response.schedule), 20)
        self.assertEqual(len(response.unscheduled), 10)
        self.assert_no_double_booking(response.schedule)


if __name__ == "__main__":
    unittest.main()
