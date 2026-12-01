-- RFDS Cairns Aeromedical — consolidate aircraft job types
-- Replaces the three per-role job types (Day 1 — Pilot, Day 1 — Flight Nurse,
-- Day 1 — Medical Officer) with one "Day 1 Aircraft" job type that holds all
-- three crew as required places. The staff member's rank field (Pilot /
-- Flight Nurse / Medical Officer) identifies their role in the day view.
--
-- Safe to re-run: inserts are guarded by NOT EXISTS; deactivation is idempotent.

DO $$
DECLARE
  v_dept uuid;
  v_act_crew uuid;
  v_act_thmo uuid;
  v_job uuid;
BEGIN
  SELECT department_id INTO v_dept FROM departments WHERE name = 'Cairns Aeromedical';
  IF v_dept IS NULL THEN
    RAISE EXCEPTION 'Department "Cairns Aeromedical" not found';
  END IF;

  -- Shared activity type for all aircraft crew
  IF NOT EXISTS (SELECT 1 FROM activity_types WHERE department_id = v_dept AND name = 'Aeromedical Crew') THEN
    INSERT INTO activity_types (department_id, name, abbreviation) VALUES (v_dept, 'Aeromedical Crew', 'AERO');
  END IF;
  SELECT activity_id INTO v_act_crew FROM activity_types WHERE department_id = v_dept AND name = 'Aeromedical Crew';
  SELECT activity_id INTO v_act_thmo FROM activity_types WHERE department_id = v_dept AND name = 'Telehealth MO';

  -- One job type per aircraft session
  INSERT INTO job_types (department_id, name, location_id, activity_id, start_time, end_time, sort_order)
  SELECT v_dept, x.jname,
    (SELECT location_id FROM locations WHERE department_id = v_dept AND name = x.loc),
    v_act_crew,
    x.start_t::time, x.end_t::time, x.ord
  FROM (VALUES
    ('Day 1 Aircraft', 'Day 1 Aircraft', '06:00', '18:00',  0),
    ('Night Aircraft', 'Night Aircraft', '18:00', '06:00', 10),
    ('Day 2 Aircraft', 'Day 2 Aircraft', '09:00', '21:00', 20)
  ) AS x(jname, loc, start_t, end_t, ord)
  WHERE NOT EXISTS (SELECT 1 FROM job_types WHERE department_id = v_dept AND name = x.jname);

  -- Three required places per aircraft job: Pilot, Flight Nurse, Medical Officer
  FOR v_job IN
    SELECT job_type_id FROM job_types
    WHERE department_id = v_dept AND name IN ('Day 1 Aircraft', 'Night Aircraft', 'Day 2 Aircraft')
  LOOP
    INSERT INTO job_places (department_id, job_type_id, role, kind, grade, min_count, sort_order)
    SELECT v_dept, v_job, x.role, 'staff', 'any', 1, x.ord
    FROM (VALUES ('Pilot', 0), ('Flight Nurse', 1), ('Medical Officer', 2)) AS x(role, ord)
    WHERE NOT EXISTS (SELECT 1 FROM job_places WHERE job_type_id = v_job AND role = x.role);
  END LOOP;

  -- Deactivate the old per-role job types (they're now superseded)
  UPDATE job_types SET active = false
  WHERE department_id = v_dept
    AND name IN (
      'Day 1 — Pilot', 'Day 1 — Flight Nurse', 'Day 1 — Medical Officer',
      'Night — Pilot', 'Night — Flight Nurse', 'Night — Medical Officer',
      'Day 2 — Pilot', 'Day 2 — Flight Nurse', 'Day 2 — Medical Officer'
    );

  RAISE NOTICE 'Cairns Aeromedical aircraft jobs consolidated for %', v_dept;
END $$;
