-- Leave planning (2026-12-08): staff request leave, the rostering officer
-- approves it, and each rank has a maximum number who can be away at once.
--
--   rank_supervision_rules.max_on_leave  the most of that rank away on any
--       one day. Blank = no limit.
--   leave_types.counts_towards_cap  whether that type uses up a place
--       (AL and LSL start ticked; sick leave, PDL etc. don't).
--   departments.leave_requests_email  where requests are emailed; blank =
--       every officer in the department.
--   leave_requests  one row per request: pending -> approved / declined,
--       or withdrawn by the person while still pending.
--   leave_counts()  how many of a rank are away each day (approved leave
--       + pending requests), as numbers only: staff can't read each
--       other's availability, and the calendar shows counts, not names.
--   decide_leave_request()  approve or decline in one step. Approving
--       writes the days into staff_availability as leave (unavailable with
--       the leave type and its hours), exactly like Staff & Availability >
--       Add leave, so the roster, Planner and Suggest already treat them
--       as not rosterable.
--   withdraw_my_leave_request()  the person takes back a pending request.
--
-- Leave days are also locked for staff: a staff member can no longer
-- change or clear their own availability on a day that's leave
-- (unavailable with a leave type). Only an officer can. Before this,
-- tapping the day in Settings > Availability quietly undid it.
--
-- Run in the Supabase SQL Editor. Safe to re-run.

BEGIN;

ALTER TABLE rank_supervision_rules
  ADD COLUMN IF NOT EXISTS max_on_leave integer CHECK (max_on_leave IS NULL OR max_on_leave >= 0);

-- AL and LSL start ticked, only the first time (re-running mustn't re-tick
-- a type an officer has since unticked).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'leave_types' AND column_name = 'counts_towards_cap'
  ) THEN
    ALTER TABLE leave_types ADD COLUMN counts_towards_cap boolean NOT NULL DEFAULT false;
    UPDATE leave_types SET counts_towards_cap = true WHERE upper(code) IN ('AL', 'LSL');
  END IF;
END $$;

ALTER TABLE departments ADD COLUMN IF NOT EXISTS leave_requests_email text;

CREATE TABLE IF NOT EXISTS leave_requests (
  leave_request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL REFERENCES departments(department_id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES staff(staff_id) ON DELETE CASCADE,
  leave_type_id uuid REFERENCES leave_types(leave_type_id) ON DELETE SET NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  note text,
  -- Required (by the app) when the request takes the rank over its maximum.
  over_limit_reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'withdrawn')),
  decided_by uuid REFERENCES staff(staff_id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text,
  -- Claimed by notify-volunteering so each email goes once.
  notified_at timestamptz,
  decision_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS leave_requests_dept_status ON leave_requests (department_id, status, start_date);
CREATE INDEX IF NOT EXISTS leave_requests_staff ON leave_requests (staff_id, start_date);

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON leave_requests TO authenticated, service_role;

-- Staff see their own requests and can make new pending ones in their own
-- department. They change them only through withdraw_my_leave_request.
DROP POLICY IF EXISTS "leave_requests_self_select" ON leave_requests;
CREATE POLICY "leave_requests_self_select" ON leave_requests
  FOR SELECT USING (staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "leave_requests_self_insert" ON leave_requests;
CREATE POLICY "leave_requests_self_insert" ON leave_requests
  FOR INSERT WITH CHECK (
    staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid() AND department_id = leave_requests.department_id)
    AND status = 'pending'
    AND decided_by IS NULL AND decided_at IS NULL AND decision_note IS NULL
    AND notified_at IS NULL AND decision_notified_at IS NULL
  );

DROP POLICY IF EXISTS "leave_requests_officer" ON leave_requests;
CREATE POLICY "leave_requests_officer" ON leave_requests
  FOR ALL USING (is_department_officer(department_id)) WITH CHECK (is_department_officer(department_id));

-- Tidy-up: a day marked available can still carry an old leave type (from
-- tapping a leave day round to available before leave days were locked).
-- It means nothing on an available day, but with the lock below the person
-- couldn't mark it unavailable again, so clear it.
UPDATE staff_availability SET leave_type_id = NULL, leave_hours = NULL
WHERE available = true AND leave_type_id IS NOT NULL;

-- staff_availability: staff keep managing their own days, except leave.
DROP POLICY IF EXISTS "staff_availability_self" ON staff_availability;
DROP POLICY IF EXISTS "staff_availability_self_select" ON staff_availability;
DROP POLICY IF EXISTS "staff_availability_self_insert" ON staff_availability;
DROP POLICY IF EXISTS "staff_availability_self_update" ON staff_availability;
DROP POLICY IF EXISTS "staff_availability_self_delete" ON staff_availability;

CREATE POLICY "staff_availability_self_select" ON staff_availability
  FOR SELECT USING (staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid()));
CREATE POLICY "staff_availability_self_insert" ON staff_availability
  FOR INSERT WITH CHECK (
    staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid())
    AND NOT (available = false AND leave_type_id IS NOT NULL)
  );
CREATE POLICY "staff_availability_self_update" ON staff_availability
  FOR UPDATE USING (
    staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid())
    AND NOT (available = false AND leave_type_id IS NOT NULL)
  ) WITH CHECK (
    staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid())
    AND NOT (available = false AND leave_type_id IS NOT NULL)
  );
CREATE POLICY "staff_availability_self_delete" ON staff_availability
  FOR DELETE USING (
    staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid())
    AND NOT (available = false AND leave_type_id IS NOT NULL)
  );

-- Per day from p_from to p_to: how many active staff of p_rank are away on
-- leave that counts towards the cap (approved), how many more have a
-- pending request covering the day, and the rank's maximum. p_exclude_staff
-- (the requester) isn't counted, so their own leave never blocks them.
CREATE OR REPLACE FUNCTION leave_counts(
  p_department_id uuid, p_rank text, p_from date, p_to date, p_exclude_staff uuid DEFAULT NULL
)
RETURNS TABLE (day date, approved integer, pending integer, max_on_leave integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_department_member(p_department_id) THEN
    RAISE EXCEPTION 'Not a member of that department';
  END IF;
  IF p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'Date range must be 0 to 400 days';
  END IF;

  RETURN QUERY
  WITH days AS (
    SELECT generate_series(p_from, p_to, interval '1 day')::date AS d
  ),
  peers AS (
    SELECT staff_id FROM staff
    WHERE department_id = p_department_id AND rank = p_rank AND active = true
      AND staff_id IS DISTINCT FROM p_exclude_staff
  ),
  on_leave AS (
    SELECT sa.date AS d, sa.staff_id
    FROM staff_availability sa
    JOIN leave_types lt ON lt.leave_type_id = sa.leave_type_id AND lt.counts_towards_cap
    WHERE sa.staff_id IN (SELECT staff_id FROM peers)
      AND sa.available = false
      AND sa.date BETWEEN p_from AND p_to
  ),
  requested AS (
    SELECT DISTINCT days.d, lr.staff_id
    FROM leave_requests lr
    JOIN leave_types lt ON lt.leave_type_id = lr.leave_type_id AND lt.counts_towards_cap
    JOIN days ON days.d BETWEEN lr.start_date AND lr.end_date
    WHERE lr.department_id = p_department_id
      AND lr.status = 'pending'
      AND lr.staff_id IN (SELECT staff_id FROM peers)
  )
  SELECT
    days.d,
    (SELECT count(DISTINCT o.staff_id) FROM on_leave o WHERE o.d = days.d)::integer,
    (SELECT count(*) FROM requested r
      WHERE r.d = days.d
        AND NOT EXISTS (SELECT 1 FROM on_leave o WHERE o.d = r.d AND o.staff_id = r.staff_id))::integer,
    (SELECT rsr.max_on_leave FROM rank_supervision_rules rsr
      WHERE rsr.department_id = p_department_id AND rsr.rank = p_rank LIMIT 1)
  FROM days
  ORDER BY days.d;
END;
$$;
REVOKE EXECUTE ON FUNCTION leave_counts(uuid, text, date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION leave_counts(uuid, text, date, date, uuid) TO authenticated;

-- An officer approves or declines a pending request. Approving writes
-- every day into staff_availability as leave, p_hours_per_day each (the
-- app's leaveBlockHoursPerDay for the person's FTE), the same as Add leave.
CREATE OR REPLACE FUNCTION decide_leave_request(
  p_request_id uuid, p_approve boolean, p_note text DEFAULT NULL, p_hours_per_day numeric DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r leave_requests%ROWTYPE;
  me uuid;
BEGIN
  SELECT * INTO r FROM leave_requests WHERE leave_request_id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such leave request'; END IF;
  IF NOT is_department_officer(r.department_id) THEN
    RAISE EXCEPTION 'Only an officer of the department can decide leave';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'That request is already %', r.status;
  END IF;
  IF p_approve AND r.leave_type_id IS NULL THEN
    RAISE EXCEPTION 'The request''s leave type has been deleted; decline it and ask for a new one';
  END IF;

  SELECT staff_id INTO me FROM staff
  WHERE user_id = auth.uid() AND department_id = r.department_id LIMIT 1;

  UPDATE leave_requests
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
      decided_by = me, decided_at = now(), decision_note = NULLIF(trim(p_note), '')
  WHERE leave_request_id = p_request_id;

  IF p_approve THEN
    INSERT INTO staff_availability (department_id, staff_id, date, available, working_elsewhere, leave_type_id, leave_hours)
    SELECT r.department_id, r.staff_id, d::date, false, false, r.leave_type_id, p_hours_per_day
    FROM generate_series(r.start_date, r.end_date, interval '1 day') AS d
    ON CONFLICT (staff_id, date) DO UPDATE
      SET available = false, working_elsewhere = false,
          leave_type_id = EXCLUDED.leave_type_id, leave_hours = EXCLUDED.leave_hours;
  END IF;

  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'declined' END;
END;
$$;
REVOKE EXECUTE ON FUNCTION decide_leave_request(uuid, boolean, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION decide_leave_request(uuid, boolean, text, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION withdraw_my_leave_request(p_request_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE leave_requests SET status = 'withdrawn'
  WHERE leave_request_id = p_request_id
    AND status = 'pending'
    AND staff_id IN (SELECT staff_id FROM staff WHERE user_id = auth.uid());
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END;
$$;
REVOKE EXECUTE ON FUNCTION withdraw_my_leave_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION withdraw_my_leave_request(uuid) TO authenticated;

COMMIT;
