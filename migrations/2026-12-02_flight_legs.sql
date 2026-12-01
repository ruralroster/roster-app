-- Flight leg timer: pilots record individual flight legs with name and duration.
CREATE TABLE flight_legs (
  flight_leg_id  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id       UUID        NOT NULL REFERENCES staff(staff_id) ON DELETE CASCADE,
  department_id  UUID        NOT NULL REFERENCES departments(department_id) ON DELETE CASCADE,
  leg_name       TEXT        NOT NULL,
  started_at     TIMESTAMPTZ NOT NULL,
  completed_at   TIMESTAMPTZ,
  duration_seconds INTEGER,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX flight_legs_staff_idx ON flight_legs(staff_id, started_at DESC);

ALTER TABLE flight_legs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "pilots read own legs"
  ON flight_legs FOR SELECT
  USING (staff_id IN (SELECT staff_id FROM staff WHERE auth_user_id = auth.uid()));

CREATE POLICY "pilots insert own legs"
  ON flight_legs FOR INSERT
  WITH CHECK (staff_id IN (SELECT staff_id FROM staff WHERE auth_user_id = auth.uid()));

CREATE POLICY "pilots update own legs"
  ON flight_legs FOR UPDATE
  USING (staff_id IN (SELECT staff_id FROM staff WHERE auth_user_id = auth.uid()));

GRANT SELECT, INSERT, UPDATE ON flight_legs TO authenticated;
GRANT ALL ON flight_legs TO service_role;
