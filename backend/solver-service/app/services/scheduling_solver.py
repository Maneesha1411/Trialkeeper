from collections import defaultdict
from datetime import datetime, time, timedelta, timezone
import math
from zoneinfo import ZoneInfo

from ortools.sat.python import cp_model

from app.schemas.scheduling import (
    ScheduleStatus,
    ScheduledInterview,
    SchedulingError,
    SchedulingRequest,
    SchedulingResponse,
    UnscheduledInterview,
)


UTC = timezone.utc
START_INCREMENT_MINUTES = 5
# Kept below the backend's 30 second request timeout, so a very large event
# returns the best schedule found so far instead of failing.
DEFAULT_TIME_LIMIT_SECONDS = 15.0


class InvalidLocalTimeError(ValueError):
    """Raised when an event-local time is ambiguous or does not exist."""


def _resolve_local_time(value: datetime, zone: ZoneInfo) -> datetime:
    possible_instants: dict[datetime, datetime] = {}

    for fold in (0, 1):
        zoned_value = value.replace(tzinfo=zone, fold=fold)
        utc_value = zoned_value.astimezone(UTC)
        if utc_value.astimezone(zone).replace(tzinfo=None) == value:
            possible_instants[utc_value] = zoned_value

    if not possible_instants:
        raise InvalidLocalTimeError(
            f"Local time {value.isoformat()} does not exist in {zone.key}."
        )

    if len(possible_instants) > 1:
        raise InvalidLocalTimeError(
            f"Local time {value.isoformat()} is ambiguous in {zone.key}."
        )

    return next(iter(possible_instants.values()))


def _local_windows(
    request: SchedulingRequest,
) -> list[tuple[datetime, datetime]]:
    zone = ZoneInfo(request.time_zone)
    windows: list[tuple[datetime, datetime]] = []
    day_count = (request.date_range.end_date - request.date_range.start_date).days

    for day_offset in range(day_count + 1):
        current_date = request.date_range.start_date + timedelta(days=day_offset)
        day_name = current_date.strftime("%A").upper()

        for working_hours in request.working_hours:
            if working_hours.day_of_week.value != day_name:
                continue

            local_start = datetime.combine(current_date, working_hours.start_time)
            local_end = datetime.combine(current_date, working_hours.end_time)
            start = _resolve_local_time(local_start, zone).astimezone(UTC)
            end = _resolve_local_time(local_end, zone).astimezone(UTC)

            if end <= start:
                raise InvalidLocalTimeError(
                    f"Working hours on {current_date.isoformat()} do not form "
                    "a positive UTC interval in the event timezone."
                )

            windows.append((start, end))

    return windows


def _intervals_overlap(
    start: datetime,
    end: datetime,
    intervals: list[tuple[datetime, datetime]],
) -> bool:
    return any(start < interval_end and end > interval_start for interval_start, interval_end in intervals)


def _utc_intervals(intervals) -> list[tuple[datetime, datetime]]:
    return [
        (
            interval.start_time.astimezone(UTC),
            interval.end_time.astimezone(UTC),
        )
        for interval in intervals
    ]


def _local_start_candidates(
    window_start: datetime,
    window_end: datetime,
    duration: timedelta,
    zone: ZoneInfo,
):
    first_local = window_start.astimezone(zone).replace(tzinfo=None)
    last_local = window_end.astimezone(zone).replace(tzinfo=None)

    local_increment = timedelta(minutes=START_INCREMENT_MINUTES)
    elapsed = first_local.hour * 60 + first_local.minute
    rounded_minutes = (
        (elapsed + START_INCREMENT_MINUTES - 1)
        // START_INCREMENT_MINUTES
        * START_INCREMENT_MINUTES
    )
    candidate_local = datetime.combine(first_local.date(), time.min) + timedelta(
        minutes=rounded_minutes
    )

    while candidate_local < last_local:
        resolved_local = _resolve_local_time(candidate_local, zone)
        start = resolved_local.astimezone(UTC)
        if start >= window_start and start + duration <= window_end:
            yield start
        candidate_local += local_increment


def _assignment_candidates(request: SchedulingRequest):
    zone = ZoneInfo(request.time_zone)
    windows = _local_windows(request)
    rounds = sorted(request.rounds, key=lambda round_item: round_item.order)
    assignments = []

    for candidate in request.candidates:
        candidate_availability = _utc_intervals(candidate.availability_intervals)
        candidate_breaks = _utc_intervals(candidate.breaks)

        for round_item in rounds:
            required_skills = {
                skill.strip().casefold() for skill in round_item.required_skills
            }
            duration = timedelta(minutes=round_item.duration_minutes)
            choices = []

            for interviewer in request.interviewers:
                interviewer_skills = {
                    skill.strip().casefold() for skill in interviewer.skills
                }
                if not required_skills.issubset(interviewer_skills):
                    continue

                interviewer_availability = _utc_intervals(
                    interviewer.availability_intervals
                )
                interviewer_breaks = _utc_intervals(interviewer.breaks)

                for window_start, window_end in windows:
                    for start in _local_start_candidates(
                        window_start,
                        window_end,
                        duration,
                        zone,
                    ):
                        end = start + duration

                        if not any(
                            start >= available_start and end <= available_end
                            for available_start, available_end in candidate_availability
                        ):
                            continue

                        if not any(
                            start >= available_start and end <= available_end
                            for available_start, available_end in interviewer_availability
                        ):
                            continue

                        if _intervals_overlap(start, end, candidate_breaks):
                            continue

                        if _intervals_overlap(start, end, interviewer_breaks):
                            continue

                        local_start = start.astimezone(zone).replace(tzinfo=None)
                        if local_start.minute % START_INCREMENT_MINUTES != 0:
                            continue

                        choices.append(
                            {
                                "candidate_id": candidate.candidate_id,
                                "round_id": round_item.round_id,
                                "round_order": round_item.order,
                                "interviewer_id": interviewer.interviewer_id,
                                "room_id": None,
                                "start": start,
                                "end": end,
                            }
                        )

            unique_choices = {
                (
                    choice["interviewer_id"],
                    choice["start"],
                ): choice
                for choice in choices
            }
            assignments.append((candidate.candidate_id, round_item, list(unique_choices.values())))

    return assignments


def _start_domain(minutes) -> cp_model.Domain:
    return cp_model.Domain.FromValues(sorted(minutes))


def _greedy_schedule(request: SchedulingRequest, assignments) -> dict:
    """Place interviews one by one at the earliest free time.

    This is quick but not optimal. CP-SAT uses it as a starting point, so an
    overcrowded event still gets a good schedule within the time limit.
    """
    candidate_buffer = timedelta(minutes=request.buffer_minutes.candidate)
    interviewer_buffer = timedelta(minutes=request.buffer_minutes.interviewer)
    rooms = [
        (room.room_id, _utc_intervals(room.busy_intervals))
        for room in request.rooms
    ]
    interviewer_busy = defaultdict(list)
    room_busy = defaultdict(list)
    room_busy.update({room_id: list(busy) for room_id, busy in rooms})
    candidate_ready = {}
    placed = {}

    by_round = sorted(
        range(len(assignments)), key=lambda index: assignments[index][1].order
    )
    for index in by_round:
        candidate_id, _, choices = assignments[index]
        ready = candidate_ready.get(candidate_id)
        for choice in sorted(choices, key=lambda item: item["start"]):
            start, end = choice["start"], choice["end"]
            if ready is not None and start < ready:
                continue
            busy = interviewer_busy[choice["interviewer_id"]]
            if _intervals_overlap(
                start - interviewer_buffer, end + interviewer_buffer, busy
            ):
                continue
            room_id = next(
                (
                    room_id
                    for room_id, _ in rooms
                    if not _intervals_overlap(start, end, room_busy[room_id])
                ),
                None,
            )
            if rooms and room_id is None:
                continue
            busy.append((start, end))
            if room_id is not None:
                room_busy[room_id].append((start, end))
            candidate_ready[candidate_id] = end + candidate_buffer
            placed[index] = (choice, room_id)
            break
    return placed


def _solve_model(request: SchedulingRequest, assignments, time_limit_seconds: float):
    """Build and solve the CP-SAT model.

    Every candidate-round pair gets one start time and, if it is scheduled, one
    interviewer and one room. An optional interval represents the pair on each
    interviewer and room it could use, and NoOverlap keeps them conflict-free.
    """
    model = cp_model.CpModel()
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 8
    solver.parameters.random_seed = 0
    solver.parameters.max_time_in_seconds = time_limit_seconds

    all_starts = [
        choice["start"] for _, _, choices in assignments for choice in choices
    ]
    if not all_starts:
        return cp_model.OPTIMAL, []

    origin = min(all_starts)

    def to_minute(moment: datetime) -> int:
        return int((moment - origin).total_seconds() // 60)

    candidate_buffer = request.buffer_minutes.candidate
    interviewer_buffer = request.buffer_minutes.interviewer
    rooms = [
        (room.room_id, _utc_intervals(room.busy_intervals))
        for room in request.rooms
    ]

    greedy = _greedy_schedule(request, assignments)

    interviewer_intervals = defaultdict(list)
    room_intervals = defaultdict(list)
    pairs_by_candidate = defaultdict(list)
    pairs = []

    for index, (candidate_id, round_item, choices) in enumerate(assignments):
        if not choices:
            continue

        duration = round_item.duration_minutes
        choice_at = {
            (choice["interviewer_id"], to_minute(choice["start"])): choice
            for choice in choices
        }
        minutes_by_interviewer = defaultdict(set)
        start_times = {}
        for (interviewer_id, minute), choice in choice_at.items():
            minutes_by_interviewer[interviewer_id].add(minute)
            start_times[minute] = (choice["start"], choice["end"])

        scheduled = model.NewBoolVar("scheduled")
        start = model.NewIntVarFromDomain(_start_domain(start_times), "start")

        # Exactly one qualified interviewer, at a time they are available.
        interviewer_options = {}
        for interviewer_id, minutes in minutes_by_interviewer.items():
            chosen = model.NewBoolVar("interviewer")
            model.AddLinearExpressionInDomain(
                start, _start_domain(minutes)
            ).OnlyEnforceIf(chosen)
            interviewer_intervals[interviewer_id].append(
                model.NewOptionalFixedSizeIntervalVar(
                    start, duration + interviewer_buffer, chosen, "interviewer_time"
                )
            )
            interviewer_options[interviewer_id] = chosen
        model.Add(sum(interviewer_options.values()) == scheduled)

        # Exactly one room that is free at that time, if any rooms are configured.
        room_options = {}
        if rooms:
            for room_id, busy in rooms:
                minutes = [
                    minute
                    for minute, (begin, end) in start_times.items()
                    if not _intervals_overlap(begin, end, busy)
                ]
                if not minutes:
                    continue
                chosen = model.NewBoolVar("room")
                model.AddLinearExpressionInDomain(
                    start, _start_domain(minutes)
                ).OnlyEnforceIf(chosen)
                room_intervals[room_id].append(
                    model.NewOptionalFixedSizeIntervalVar(
                        start, duration, chosen, "room_time"
                    )
                )
                room_options[room_id] = chosen
            model.Add(sum(room_options.values()) == scheduled)

        # Rounds of one candidate stay in order, with the candidate buffer.
        for earlier in pairs_by_candidate[candidate_id]:
            both = [earlier["scheduled"], scheduled]
            if earlier["order"] == round_item.order:
                model.AddAtMostOne(both)
            else:
                model.Add(
                    start >= earlier["start"] + earlier["duration"] + candidate_buffer
                ).OnlyEnforceIf(both)

        hint, hint_room_id = greedy.get(index, (None, None))
        model.AddHint(scheduled, hint is not None)
        model.AddHint(
            start, to_minute(hint["start"]) if hint else min(start_times)
        )
        for interviewer_id, chosen in interviewer_options.items():
            model.AddHint(
                chosen, hint is not None and interviewer_id == hint["interviewer_id"]
            )
        for room_id, chosen in room_options.items():
            model.AddHint(chosen, hint is not None and room_id == hint_room_id)

        pair = {
            "scheduled": scheduled,
            "start": start,
            "duration": duration,
            "order": round_item.order,
            "interviewers": interviewer_options,
            "rooms": room_options,
            "choice_at": choice_at,
        }
        pairs_by_candidate[candidate_id].append(pair)
        pairs.append(pair)

    for intervals in interviewer_intervals.values():
        model.AddNoOverlap(intervals)
    for intervals in room_intervals.values():
        model.AddNoOverlap(intervals)

    model.Maximize(sum(pair["scheduled"] for pair in pairs))
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return status, []

    selected = []
    for pair in pairs:
        if not solver.BooleanValue(pair["scheduled"]):
            continue
        interviewer_id = next(
            key for key, chosen in pair["interviewers"].items()
            if solver.BooleanValue(chosen)
        )
        room_id = next(
            (key for key, chosen in pair["rooms"].items() if solver.BooleanValue(chosen)),
            None,
        )
        choice = pair["choice_at"][(interviewer_id, solver.Value(pair["start"]))]
        selected.append({**choice, "room_id": room_id})
    return status, selected


def _build_response(
    assignments,
    selected_choices: list[dict],
) -> SchedulingResponse:
    selected_keys = {
        (choice["candidate_id"], choice["round_id"])
        for choice in selected_choices
    }
    schedule = [
        ScheduledInterview(
            candidate_id=choice["candidate_id"],
            round_id=choice["round_id"],
            interviewer_id=choice["interviewer_id"],
            room_id=choice["room_id"],
            start_time=choice["start"],
            end_time=choice["end"],
        )
        for choice in sorted(
            selected_choices,
            key=lambda item: (item["start"], item["candidate_id"], item["round_order"]),
        )
    ]

    unscheduled = []
    for candidate_id, round_item, choices in assignments:
        if (candidate_id, round_item.round_id) in selected_keys:
            continue

        if choices:
            reason_code = "RESOURCE_CONFLICT"
            message = "No conflict-free assignment was selected for this interview."
        else:
            reason_code = "NO_COMPATIBLE_ASSIGNMENT"
            message = (
                "No qualified interviewer and valid time satisfy availability, "
                "working hours, and breaks."
            )

        unscheduled.append(
            UnscheduledInterview(
                candidate_id=candidate_id,
                round_id=round_item.round_id,
                reason_code=reason_code,
                message=message,
            )
        )

    if not schedule:
        status = ScheduleStatus.UNSCHEDULABLE
        message = "No required interviews could be scheduled."
    elif unscheduled:
        status = ScheduleStatus.PARTIAL
        message = "A partial schedule was generated."
    else:
        status = ScheduleStatus.SUCCESS
        message = "All required interviews were scheduled."

    return SchedulingResponse(
        status=status,
        message=message,
        schedule=schedule,
        unscheduled=unscheduled,
        errors=[],
    )


def generate_schedule(
    request: SchedulingRequest,
    *,
    time_limit_seconds: float | None = None,
) -> SchedulingResponse:
    """Generate a schedule maximizing the number of assigned candidate-round pairs."""
    if time_limit_seconds is not None and (
        isinstance(time_limit_seconds, bool)
        or not isinstance(time_limit_seconds, (int, float))
        or not math.isfinite(time_limit_seconds)
        or time_limit_seconds <= 0
    ):
        return SchedulingResponse(
            status=ScheduleStatus.ERROR,
            message="The solver time limit must be a positive finite number.",
            schedule=[],
            unscheduled=[],
            errors=[
                SchedulingError(
                    code="INVALID_TIME_LIMIT",
                    message="time_limit_seconds must be a positive finite number.",
                    path="time_limit_seconds",
                )
            ],
        )

    if not isinstance(request, SchedulingRequest):
        return SchedulingResponse(
            status=ScheduleStatus.ERROR,
            message="A validated scheduling request is required.",
            schedule=[],
            unscheduled=[],
            errors=[
                SchedulingError(
                    code="INVALID_REQUEST",
                    message="request must be a validated SchedulingRequest instance.",
                    path="request",
                )
            ],
        )

    try:
        assignments = _assignment_candidates(request)
    except InvalidLocalTimeError as error:
        return SchedulingResponse(
            status=ScheduleStatus.ERROR,
            message="A working-hour local time is ambiguous or nonexistent.",
            schedule=[],
            unscheduled=[],
            errors=[
                SchedulingError(
                    code="INVALID_LOCAL_TIME",
                    message=str(error),
                    path="workingHours",
                )
            ],
        )

    try:
        status, selected = _solve_model(
            request,
            assignments,
            float(
                DEFAULT_TIME_LIMIT_SECONDS
                if time_limit_seconds is None
                else time_limit_seconds
            ),
        )
    except Exception:
        return SchedulingResponse(
            status=ScheduleStatus.ERROR,
            message="The scheduling solver failed before producing a result.",
            schedule=[],
            unscheduled=[],
            errors=[
                SchedulingError(
                    code="SOLVER_FAILURE",
                    message="CP-SAT failed while solving the scheduling model.",
                )
            ],
        )

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return SchedulingResponse(
            status=ScheduleStatus.ERROR,
            message="The scheduling solver did not find a usable result.",
            schedule=[],
            unscheduled=[],
            errors=[
                SchedulingError(
                    code="SOLVER_NO_SOLUTION",
                    message="CP-SAT did not find a usable schedule.",
                )
            ],
        )

    return _build_response(assignments, selected)
