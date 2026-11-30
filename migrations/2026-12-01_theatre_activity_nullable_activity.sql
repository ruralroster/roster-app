-- Allow theatre_activities rows with no activity (for shift-only departments
-- like RFDS where the roster is location + shift, not location + activity).
ALTER TABLE theatre_activities ALTER COLUMN activity_id DROP NOT NULL;
