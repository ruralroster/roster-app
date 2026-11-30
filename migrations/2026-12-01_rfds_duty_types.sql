-- RFDS Cairns Aeromedical duty types (2026-12-01)
-- "First On" = the active flight team at any time.
-- Day (D1): First On MO/Nurse/Pilot/Telehealth  06:00–18:00
-- Night (N): Night First On MO/Nurse/Pilot/Telehealth  18:00–06:00

ALTER TABLE duty_types ALTER COLUMN activity_type_id DROP NOT NULL;

DO $$
DECLARE v_dept uuid := (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical');
BEGIN
  INSERT INTO duty_types (department_id, key, label, counts_as_on_call, sort_order, activity_type_id, start_time, end_time)
  SELECT v_dept, x.key, x.label, true, x.ord, null, x.st::time, x.et::time
  FROM (VALUES
    ('day_mo',          'First On MO',              0, '06:00', '18:00'),
    ('day_nurse',       'First On Nurse',            1, '06:00', '18:00'),
    ('day_pilot',       'First On Pilot',            2, '06:00', '18:00'),
    ('day_telehealth',  'First On Telehealth',       3, '06:00', '18:00'),
    ('night_mo',        'Night First On MO',         4, '18:00', '06:00'),
    ('night_nurse',     'Night First On Nurse',      5, '18:00', '06:00'),
    ('night_pilot',     'Night First On Pilot',      6, '18:00', '06:00'),
    ('night_telehealth','Night First On Telehealth', 7, '18:00', '06:00')
  ) AS x(key, label, ord, st, et)
  WHERE NOT EXISTS (
    SELECT 1 FROM duty_types WHERE department_id = v_dept AND key = x.key
  );
END $$;

SELECT key, label, start_time, end_time FROM duty_types
WHERE department_id = (SELECT department_id FROM departments WHERE name = 'Cairns Aeromedical')
ORDER BY sort_order;
