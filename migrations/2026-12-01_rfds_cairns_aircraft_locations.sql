-- RFDS Cairns Aeromedical — aircraft/telehealth location model
-- Adds the locations, activity types, job types, and required places that
-- support the "plane as location" design. After re-importing the roster the
-- crew appear at Day 1 Aircraft / Night Aircraft / Telehealth Day / Night
-- rather than the old generic section locations (Medical Officers, Nursing…).
--
-- Safe to re-run: all inserts are guarded by NOT EXISTS.

DO $$
DECLARE
  v_dept uuid;
BEGIN
  SELECT department_id INTO v_dept FROM departments WHERE name = 'Cairns Aeromedical';
  IF v_dept IS NULL THEN
    RAISE EXCEPTION 'Department "Cairns Aeromedical" not found';
  END IF;

  -- ── Locations ────────────────────────────────────────────────────────────
  INSERT INTO locations (department_id, name)
  SELECT v_dept, x.name
  FROM (VALUES
    ('Day 1 Aircraft'),
    ('Night Aircraft'),
    ('Day 2 Aircraft'),
    ('Telehealth Day'),
    ('Telehealth Night'),
    ('Admin')
  ) AS x(name)
  WHERE NOT EXISTS (SELECT 1 FROM locations WHERE department_id = v_dept AND name = x.name);

  -- ── Activity types ───────────────────────────────────────────────────────
  INSERT INTO activity_types (department_id, name, abbreviation)
  SELECT v_dept, x.name, x.abbr
  FROM (VALUES
    ('Pilot',          'PLT'),
    ('Flight Nurse',   'FN'),
    ('Medical Officer','MO'),
    ('Telehealth MO',  'THM'),
    ('Admin',          'ADM')
  ) AS x(name, abbr)
  WHERE NOT EXISTS (SELECT 1 FROM activity_types WHERE department_id = v_dept AND name = x.name);

  -- ── Job types ────────────────────────────────────────────────────────────
  -- Each required role at each aircraft/telehealth location, plus zero-minimum
  -- Admin jobs for standby and admin-time shifts.
  INSERT INTO job_types (department_id, name, location_id, activity_id, start_time, end_time, sort_order)
  SELECT v_dept, x.jname,
    (SELECT location_id FROM locations     WHERE department_id = v_dept AND name = x.loc),
    (SELECT activity_id FROM activity_types WHERE department_id = v_dept AND name = x.act),
    x.start_t::time, x.end_t::time, x.ord
  FROM (VALUES
    ('Day 1 — Pilot',           'Day 1 Aircraft',  'Pilot',          '06:00','18:00',  0),
    ('Day 1 — Flight Nurse',    'Day 1 Aircraft',  'Flight Nurse',   '06:00','18:00',  1),
    ('Day 1 — Medical Officer', 'Day 1 Aircraft',  'Medical Officer','06:00','18:00',  2),
    ('Night — Pilot',           'Night Aircraft',  'Pilot',          '18:00','06:00', 10),
    ('Night — Flight Nurse',    'Night Aircraft',  'Flight Nurse',   '18:00','06:00', 11),
    ('Night — Medical Officer', 'Night Aircraft',  'Medical Officer','18:00','06:00', 12),
    ('Day 2 — Pilot',           'Day 2 Aircraft',  'Pilot',          '09:00','21:00', 20),
    ('Day 2 — Flight Nurse',    'Day 2 Aircraft',  'Flight Nurse',   '09:00','21:00', 21),
    ('Day 2 — Medical Officer', 'Day 2 Aircraft',  'Medical Officer','09:00','21:00', 22),
    ('Telehealth Day',          'Telehealth Day',  'Telehealth MO',  '06:00','18:00', 30),
    ('Telehealth Night',        'Telehealth Night','Telehealth MO',  '18:00','06:00', 31),
    ('Admin Day',               'Admin',           'Admin',          '06:00','18:00', 40),
    ('Admin Night',             'Admin',           'Admin',          '18:00','06:00', 41)
  ) AS x(jname, loc, act, start_t, end_t, ord)
  WHERE NOT EXISTS (SELECT 1 FROM job_types WHERE department_id = v_dept AND name = x.jname);

  -- ── Job places (required crew slots) ────────────────────────────────────
  -- One slot per required role; Admin jobs have no required places.
  INSERT INTO job_places (department_id, job_type_id, role, kind, grade, min_count, sort_order)
  SELECT v_dept, jt.job_type_id, x.role, 'staff', 'any', 1, 0
  FROM (VALUES
    ('Day 1 — Pilot',           'Pilot'),
    ('Day 1 — Flight Nurse',    'Flight Nurse'),
    ('Day 1 — Medical Officer', 'Medical Officer'),
    ('Night — Pilot',           'Pilot'),
    ('Night — Flight Nurse',    'Flight Nurse'),
    ('Night — Medical Officer', 'Medical Officer'),
    ('Day 2 — Pilot',           'Pilot'),
    ('Day 2 — Flight Nurse',    'Flight Nurse'),
    ('Day 2 — Medical Officer', 'Medical Officer'),
    ('Telehealth Day',          'Telehealth MO'),
    ('Telehealth Night',        'Telehealth MO')
  ) AS x(job_name, role)
  JOIN job_types jt ON jt.department_id = v_dept AND jt.name = x.job_name
  WHERE NOT EXISTS (SELECT 1 FROM job_places WHERE job_type_id = jt.job_type_id AND role = x.role);

  -- ── Session boundaries ───────────────────────────────────────────────────
  -- Default night window is 20:00–08:00; that makes Day shifts (06:00–18:00)
  -- overlap the night window because they START at 06:00 which is before
  -- 08:00. Set RFDS-appropriate boundaries so Day, Day 2, Night each fall in
  -- exactly one section.
  UPDATE departments SET
    morning_start  = '06:00',
    morning_end    = '09:00',
    afternoon_start = '09:00',
    afternoon_end  = '18:00',
    night_start    = '18:00',
    night_end      = '06:00'
  WHERE department_id = v_dept;

  RAISE NOTICE 'Cairns Aeromedical aircraft locations set up for %', v_dept;
END $$;
