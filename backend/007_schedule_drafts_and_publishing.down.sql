BEGIN;

-- Refuse destructive rollback when any schedule history or booking link exists.
DO $rollback$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM interview_bookings
    WHERE source_schedule_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 007: interview_bookings contains rows linked to schedules via source_schedule_id.';
  END IF;

  IF EXISTS (SELECT 1 FROM schedule_unscheduled) THEN
    RAISE EXCEPTION 'Cannot rollback 007: schedule_unscheduled contains rows. Export or intentionally remove them before rollback.';
  END IF;

  IF EXISTS (SELECT 1 FROM schedule_assignments) THEN
    RAISE EXCEPTION 'Cannot rollback 007: schedule_assignments contains rows. Export or intentionally remove them before rollback.';
  END IF;

  IF EXISTS (SELECT 1 FROM schedules) THEN
    RAISE EXCEPTION 'Cannot rollback 007: schedules contains rows. Export or intentionally remove them before rollback.';
  END IF;
END
$rollback$;

DROP INDEX interview_bookings_source_schedule_idx;

ALTER TABLE interview_bookings
  DROP CONSTRAINT interview_bookings_source_schedule_event_fkey,
  DROP CONSTRAINT interview_bookings_source_schedule_event_check,
  DROP COLUMN source_schedule_id;

DROP TRIGGER schedule_unscheduled_require_draft_schedule ON schedule_unscheduled;
DROP INDEX schedule_unscheduled_candidate_idx;
DROP INDEX schedule_unscheduled_event_round_idx;
DROP TABLE schedule_unscheduled;

DROP TRIGGER schedule_assignments_require_draft_schedule ON schedule_assignments;
DROP INDEX schedule_assignments_room_idx;
DROP INDEX schedule_assignments_availability_idx;
DROP INDEX schedule_assignments_interviewer_idx;
DROP INDEX schedule_assignments_candidate_idx;
DROP INDEX schedule_assignments_event_round_idx;
DROP INDEX schedule_assignments_schedule_time_idx;
DROP TABLE schedule_assignments;

DROP FUNCTION enforce_schedule_child_draft_only();

DROP TRIGGER schedules_require_draft_delete ON schedules;
DROP FUNCTION enforce_schedule_delete_draft_only();

DROP TRIGGER schedules_enforce_update_rules ON schedules;
DROP FUNCTION enforce_schedule_update_rules();

DROP INDEX schedules_published_by_idx;
DROP INDEX schedules_created_by_idx;
DROP INDEX schedules_event_status_idx;
DROP TABLE schedules;

-- Intentional asymmetry: the btree_gist extension is NOT dropped because
-- earlier migrations (001, 003, and 004) depend on it.

COMMIT;
