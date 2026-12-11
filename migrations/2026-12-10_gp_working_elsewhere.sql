-- GP isn't leave (confirmed 2026-12-10): it's working a different job (a
-- GP practice). The person is still unavailable here, but as "working
-- elsewhere" (the dark grey availability state), not on leave, so GP days:
--   - no longer show purple as leave or count towards a rank's maximum,
--   - aren't locked for staff, and don't count towards FTE as leave,
--   - still can't be rostered, and DR App doesn't offer them district shifts.
--
-- Converts every existing GP leave day to working elsewhere, then removes
-- the GP leave type, so nobody can choose it as leave again. The Innisfail
-- RMO roster import now brings "GP" in as working elsewhere too
-- (src/rosterExcelImport.js). Any saved import code mapping that pointed
-- at the GP leave type goes with it (roster_import_mappings cascades); a
-- code mapped that way will show as unmapped on the next import.
--
-- Run in the Supabase SQL Editor. Safe to re-run.

BEGIN;

UPDATE staff_availability sa
SET available = false, working_elsewhere = true, leave_type_id = NULL, leave_hours = NULL
FROM leave_types lt
WHERE lt.leave_type_id = sa.leave_type_id
  AND upper(trim(lt.code)) = 'GP';

DELETE FROM leave_types WHERE upper(trim(code)) = 'GP';

COMMIT;
