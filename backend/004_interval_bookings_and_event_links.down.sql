BEGIN;

DO $rollback$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM availability_holds
    GROUP BY availability_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 004: multiple holds share the same availability_id.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM interview_bookings
    GROUP BY availability_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 004: multiple bookings share the same availability_id.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM interview_bookings b
    JOIN interviewer_availability a ON a.id = b.availability_id
    WHERE b.start_time <> a.start_time
       OR b.end_time <> a.end_time
       OR b.status <> 'confirmed'
       OR b.event_id IS NOT NULL
       OR b.round_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 004: interview_bookings contains sub-interval, cancelled, or event-linked rows.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM availability_holds h
    JOIN interviewer_availability a ON a.id = h.availability_id
    WHERE h.start_time <> a.start_time
       OR h.end_time <> a.end_time
       OR h.event_id IS NOT NULL
       OR h.round_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 004: availability_holds contains sub-interval or event-linked rows.';
  END IF;
END
$rollback$;

DROP TRIGGER availability_holds_validate_window ON availability_holds;
DROP TRIGGER interview_bookings_validate_window ON interview_bookings;
DROP FUNCTION validate_booking_within_availability();

DROP INDEX interview_bookings_event_time_idx;
DROP INDEX interview_bookings_interviewer_time_idx;
DROP INDEX interview_bookings_candidate_time_idx;
DROP INDEX interview_bookings_availability_idx;
DROP INDEX interview_bookings_event_candidate_round_key;

ALTER TABLE interview_bookings
  DROP CONSTRAINT interview_bookings_candidate_no_overlap,
  DROP CONSTRAINT interview_bookings_interviewer_no_overlap,
  DROP CONSTRAINT interview_bookings_event_round_fkey,
  DROP CONSTRAINT interview_bookings_event_id_fkey,
  DROP CONSTRAINT interview_bookings_cancelled_by_fkey,
  DROP CONSTRAINT interview_bookings_interviewer_id_fkey,
  DROP CONSTRAINT interview_bookings_event_round_pair,
  DROP CONSTRAINT interview_bookings_cancel_state_check,
  DROP CONSTRAINT interview_bookings_status_check,
  DROP CONSTRAINT interview_bookings_valid_time,
  DROP COLUMN round_id,
  DROP COLUMN event_id,
  DROP COLUMN cancelled_by,
  DROP COLUMN cancelled_at,
  DROP COLUMN status,
  DROP COLUMN end_time,
  DROP COLUMN start_time,
  DROP COLUMN interviewer_id,
  ADD CONSTRAINT interview_bookings_availability_id_key
    UNIQUE (availability_id);

DROP INDEX availability_holds_candidate_range_idx;
DROP INDEX availability_holds_interviewer_range_idx;
DROP INDEX availability_holds_expires_at_idx;
DROP INDEX availability_holds_availability_idx;

ALTER TABLE availability_holds
  DROP CONSTRAINT availability_holds_event_round_fkey,
  DROP CONSTRAINT availability_holds_event_id_fkey,
  DROP CONSTRAINT availability_holds_interviewer_id_fkey,
  DROP CONSTRAINT availability_holds_event_round_pair,
  DROP CONSTRAINT availability_holds_valid_time,
  DROP CONSTRAINT availability_holds_pkey,
  DROP COLUMN round_id,
  DROP COLUMN event_id,
  DROP COLUMN end_time,
  DROP COLUMN start_time,
  DROP COLUMN interviewer_id,
  DROP COLUMN id,
  ADD CONSTRAINT availability_holds_pkey
    PRIMARY KEY (availability_id);

COMMIT;
