-- RFDS Cairns Aeromedical duty types (2026-12-01)
-- "First On" = the active flight team at any time.
-- Day: D1 MO + D1 Nurse + D1 Pilot + D1 Telehealth (4 slots)
-- Night: N MO + N Nurse + N Pilot + N Telehealth (4 slots)
-- D2 and standby crew show in location cards but don't hold a duty slot.

-- duty_types.activity_type_id is not used for RFDS (no activities), make it nullable.
ALTER TABLE duty_types ALTER COLUMN activity_type_id DROP NOT NULL;

DO $$
DECLARE v_dept uuid := (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical');
BEGIN
  INSERT INTO duty_types (department_id, key, label, counts_as_on_call, sort_order, activity_type_id)
  SELECT v_dept, x.key, x.label, true, x.ord, null
  FROM (VALUES
    ('day_mo',          'First On MO',         0),
    ('day_nurse',       'First On Nurse',       1),
    ('day_pilot',       'First On Pilot',       2),
    ('day_telehealth',  'First On Telehealth',  3),
    ('night_mo',        'Night First On MO',    4),
    ('night_nurse',     'Night First On Nurse', 5),
    ('night_pilot',     'Night First On Pilot', 6),
    ('night_telehealth','Night First On Telehealth', 7)
  ) AS x(key, label, ord)
  WHERE NOT EXISTS (
    SELECT 1 FROM duty_types WHERE department_id = v_dept AND key = x.key
  );
END $$;

-- Verify
SELECT key, label FROM duty_types
WHERE department_id = (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical')
ORDER BY sort_order;
