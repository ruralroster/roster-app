-- Critical Numbers and Coffee button toggle (2026-12-01)
-- critical_numbers: { enabled: bool, numbers: [{label, phone}, ...] } (up to 3)
-- show_coffee: show the Coffee tab on the staff view (default true)

ALTER TABLE departments
  ADD COLUMN IF NOT EXISTS critical_numbers jsonb DEFAULT '{"enabled":false,"numbers":[]}'::jsonb,
  ADD COLUMN IF NOT EXISTS show_coffee boolean DEFAULT true;

GRANT UPDATE (critical_numbers, show_coffee) ON departments TO authenticated;
