-- RFDS Cairns Aeromedical department (2026-12-01)
--
-- Sets up "Cairns Aeromedical" as an Rstar department. The roster is
-- imported from the RFDS master spreadsheet (all bases in one file); the
-- parser finds the Cairns section automatically from the department name.
--
--   - Five role-group "locations" that form each shift team:
--     Pilots, Nursing, Medical Officers, Telehealth, DTOs
--   - Ranks: Pilot (senior), Nurse (senior), Medical Officer (senior),
--     Telehealth MO (senior), DTO (senior) — no supervision hierarchy,
--     all show above the dotted line together.
--   - Shifts: Day (D1 06:00–18:00), Night (N 18:00–06:00),
--     Day 2 (D2 09:00–21:00), Standby Day (SBYD 06:00–18:00),
--     Standby Night (SBYN 18:00–06:00).
--   - Leave types: the full RFDS legend set.
--   - No on-call duties (aeromedical is shift-based, not on-call).
--   - No planner jobs — roster is import-only for now.
--   - Import format: 'rfds' (src/rfdsRosterExcelImport.js).
--
-- Staff come from the import (Import tab > Check for Missing Staff).
-- Run in the Supabase SQL Editor. Safe to re-run.

BEGIN;

DO $$
DECLARE
  v_dept uuid := (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical');
  v_shift uuid;
  r record;
BEGIN
  IF v_dept IS NULL THEN
    v_dept := gen_random_uuid();
    INSERT INTO departments (department_id, name) VALUES (v_dept, 'Cairns Aeromedical');
  END IF;
  UPDATE departments SET roster_import_format = 'rfds' WHERE department_id = v_dept;

  -- Role-group locations (the shift team)
  INSERT INTO locations (department_id, name)
  SELECT v_dept, x.name
  FROM (VALUES
    ('Pilots'),
    ('Nursing'),
    ('Medical Officers'),
    ('Telehealth'),
    ('DTOs')
  ) AS x(name)
  WHERE NOT EXISTS (SELECT 1 FROM locations WHERE department_id = v_dept AND name = x.name);

  -- Ranks: all senior (no supervision split needed for RFDS)
  INSERT INTO rank_supervision_rules (department_id, rank, requires_supervision, sort_order)
  SELECT v_dept, x.rank, false, x.ord
  FROM (VALUES
    ('Pilot', 0),
    ('Flight Nurse', 1),
    ('Medical Officer', 2),
    ('Telehealth MO', 3),
    ('DTO', 4),
    ('Rostering Officer', 5)
  ) AS x(rank, ord)
  WHERE NOT EXISTS (SELECT 1 FROM rank_supervision_rules WHERE department_id = v_dept AND rank = x.rank);

  -- Shifts (session: 'full' for day, 'night' for night)
  FOR r IN SELECT * FROM (VALUES
    ('Day Shift',      '06:00', '18:00', 'full'),
    ('Night Shift',    '18:00', '06:00', 'night'),
    ('Day 2 Shift',    '09:00', '21:00', 'full'),
    ('Standby Day',    '06:00', '18:00', 'full'),
    ('Standby Night',  '18:00', '06:00', 'night')
  ) AS x(name, start_time, end_time, session)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM shifts WHERE department_id = v_dept AND name = r.name) THEN
      INSERT INTO shifts (department_id, name, day_type, start_time, end_time, session, active)
      VALUES (v_dept, r.name, 'weekday', r.start_time::time, r.end_time::time, r.session, true);
    END IF;
  END LOOP;

  -- Leave types (full RFDS legend)
  INSERT INTO leave_types (department_id, name, code)
  SELECT v_dept, x.name, x.code
  FROM (VALUES
    ('Annual Leave',            'ANN'),
    ('Long Service Leave',      'LSL'),
    ('Personal Leave',          'PERS'),
    ('Carers Leave',            'CARE'),
    ('Paid Parental Leave',     'PARP'),
    ('Unpaid Parental Leave',   'PARU'),
    ('Unpaid Personal Leave',   'PERU'),
    ('Study Leave',             'STDY'),
    ('Leave Without Pay',       'LWOP'),
    ('Time in Lieu Taken',      'TILT'),
    ('Time in Lieu (MO)',       'TLMT'),
    ('Public Holiday',          'PHOL'),
    ('Restricted Duties',       'RD'),
    ('Requested Day Off',       'OFFR'),
    ('Day Off',                 'OFF'),
    ('RDO',                     'RDO'),
    ('Days Off on Leave',       'OFL'),
    ('Travel Full Day',         'TVLF'),
    ('Travel Half Day',         'TVLH'),
    ('Not Available',           'UAVL'),
    ('Administration',          'ADMN'),
    ('Training',                'TRNG'),
    ('Orientation',             'OR'),
    ('Management',              'MGT'),
    ('Night Exercise',          'NGT'),
    ('Grey Day',                'GREY'),
    ('Additional Hours',        'ADH')
  ) AS x(name, code)
  WHERE NOT EXISTS (SELECT 1 FROM leave_types WHERE department_id = v_dept AND code = x.code);

END $$;

-- Grants for new locations/shifts/leave_types rows (belt-and-suspenders;
-- the tables already have grants but new rows need RLS to pass).
GRANT SELECT ON locations TO authenticated;
GRANT SELECT ON shifts TO authenticated;
GRANT SELECT ON leave_types TO authenticated;
GRANT SELECT ON rank_supervision_rules TO authenticated;

COMMIT;

-- Verify
SELECT 'dept' AS what, name FROM departments WHERE name = 'Cairns Aeromedical'
UNION ALL SELECT 'location', name FROM locations WHERE department_id = (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical')
UNION ALL SELECT 'shift', name FROM shifts WHERE department_id = (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical')
UNION ALL SELECT 'leave', code FROM leave_types WHERE department_id = (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical')
ORDER BY 1, 2;
