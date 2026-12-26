import { createClient } from '@supabase/supabase-js';
import { previewFetch } from './viewAs';
import { DEFAULT_FTE, getDatesInRange, hasLeft } from './availabilityUtils';
import { toLocalDateStr } from './dateUtils';
import { getSessionGroups, dedupeAssignmentsByShift, assignmentShiftKey } from './shiftSessionUtils';
import { getMondayOfWeek } from './payrollExport';
import { matchStaffName, suggestStaffMatches, staffLabelKey, onCallKindsForDay, dutyTypeForOnCallKind, ON_CALL_KIND_LABEL } from './rosterExcelImport';
import { gradeForSection, GRADE_LABEL } from './staffGrade';
import { isEligibleForOffer, offerIsFilled } from './offerEligibility';
import { findActiveOnCalls, findOvertimeShifts, findLateEntryOnCalls } from './callbackUtils';
import { bestJobForNewCard, jobForImportedShift } from './plannerUtils';
import { makeCardActivityLookup } from './cardActivity';
import { buildFairness, activitySkillMap, dutyRankScore, isCasual, exposureKey as fairnessKey } from './fairness';
import { missingRolesForCard, classifyDayStatus } from './volunteerUtils';

console.log('=== supabaseClient.js LOADING ===');
console.log('Checking environment variables...');

const SUPABASE_URL = process.env.REACT_APP_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.REACT_APP_SUPABASE_ANON_KEY;

console.log('REACT_APP_SUPABASE_URL:', SUPABASE_URL);
console.log('REACT_APP_SUPABASE_ANON_KEY exists:', !!SUPABASE_ANON_KEY);
console.log('REACT_APP_SUPABASE_ANON_KEY length:', SUPABASE_ANON_KEY?.length);

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error('FATAL: Missing Supabase environment variables');
  throw new Error('Missing Supabase environment variables. Set REACT_APP_SUPABASE_URL and REACT_APP_SUPABASE_ANON_KEY in .env');
}

console.log('Creating Supabase client...');
// previewFetch refuses writes while a super admin is viewing as someone
// (see viewAs.js); otherwise it's plain fetch.
// An invite or reset link that had already been used or had expired comes
// back with #error=…&error_code=otp_expired (or ?error=… on the newer
// flow) and would otherwise just show the sign-in page. Health email's
// Safe Links often opens the link to scan it first, using it up. Read
// before the client tidies the URL; the sign-in page says so.
export const ARRIVED_WITH_DEAD_LINK = (() => {
  try {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, '') + '&' + window.location.search.replace(/^\?/, ''));
    return !!(params.get('error') || params.get('error_code'));
  } catch { return false; }
})();
export const DEAD_LINK_MESSAGE = "That link has expired or was already used (work email sometimes opens links to scan them, which uses them up). Request a new one below and open the newest email, or ask your rostering officer for a one-time password.";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { fetch: previewFetch } });
console.log('Supabase client created:', !!supabase);
console.log('=== supabaseClient.js LOADED ===');

// ============================================================
// SETUP & INITIALIZATION
// ============================================================

export async function initializeDepartment(departmentId) {
  console.log('initializeDepartment called with departmentId:', departmentId);
  
  try {
    const [locRes, activitiesRes, shiftsRes, staffRes, leaveTypesRes, departmentRes, dutyTypesRes, phoneBookRes, weekTemplatesRes, advancedSkillsRes, staffRanksRes] = await Promise.all([
      supabase
        .from('locations')
        .select('*')
        .eq('department_id', departmentId)
        .order('name'),
      supabase
        .from('activity_types')
        .select('*')
        .eq('department_id', departmentId)
        .order('name'),
      supabase
        .from('shifts')
        .select('*')
        .eq('department_id', departmentId)
        .order('start_time'),
      supabase
        .from('staff')
        .select('*')
        .eq('department_id', departmentId)
        .order('name'),
      supabase
        .from('leave_types')
        .select('*')
        .eq('department_id', departmentId)
        .order('name'),
      supabase
        .from('departments')
        .select('*')
        .eq('department_id', departmentId)
        .maybeSingle(),
      supabase
        .from('duty_types')
        .select('*')
        .eq('department_id', departmentId)
        .order('sort_order'),
      supabase
        .from('phone_book_entries')
        .select('*')
        .eq('department_id', departmentId)
        .eq('active', true)
        .order('sort_order'),
      supabase
        .from('week_templates')
        .select('*')
        .eq('department_id', departmentId)
        .order('name'),
      supabase
        .from('advanced_skills')
        .select('*')
        .eq('department_id', departmentId)
        .order('sort_order'),
      supabase
        .from('rank_supervision_rules')
        .select('*')
        .eq('department_id', departmentId)
        .order('sort_order'),
    ]);

    console.log('Locations:', locRes.data?.length || 0, locRes.error);
    console.log('Activities:', activitiesRes.data?.length || 0, activitiesRes.error);
    console.log('Shifts:', shiftsRes.data?.length || 0, shiftsRes.error);
    console.log('Staff:', staffRes.data?.length || 0, staffRes.error);
    console.log('Leave types:', leaveTypesRes.data?.length || 0, leaveTypesRes.error);
    console.log('Department:', departmentRes.data, departmentRes.error);
    console.log('Duty types:', dutyTypesRes.data?.length || 0, dutyTypesRes.error);
    console.log('Phone book entries:', phoneBookRes.data?.length || 0, phoneBookRes.error);
    console.log('Week templates:', weekTemplatesRes.data?.length || 0, weekTemplatesRes.error);
    console.log('Advanced skills:', advancedSkillsRes.data?.length || 0, advancedSkillsRes.error);

    return {
      locations: locRes.data || [],
      activities: activitiesRes.data || [],
      shifts: shiftsRes.data || [],
      staff: staffRes.data || [],
      leaveTypes: leaveTypesRes.data || [],
      department: departmentRes.data || null,
      dutyTypes: dutyTypesRes.data || [],
      phoneBookEntries: phoneBookRes.data || [],
      weekTemplates: weekTemplatesRes.data || [],
      advancedSkills: advancedSkillsRes.data || [],
      staffRanks: staffRanksRes.data || [],
      errors: [locRes.error, activitiesRes.error, shiftsRes.error, staffRes.error, leaveTypesRes.error, departmentRes.error, dutyTypesRes.error, phoneBookRes.error, weekTemplatesRes.error, advancedSkillsRes.error, staffRanksRes.error].filter(Boolean),
    };
  } catch (err) {
    console.error('initializeDepartment error:', err);
    throw err;
  }
}

// ============================================================
// THEATRE ACTIVITIES
// ============================================================

export async function getTheatreActivitiesForDate(departmentId, date) {
  console.log('getTheatreActivitiesForDate called', departmentId, date);
  const dateStr = toLocalDateStr(date);
  
  try {
    const { data, error } = await supabase
      .from('theatre_activities')
      .select('*, locations(name), shifts(name, start_time, end_time, session)')
      .eq('department_id', departmentId)
      .eq('date', dateStr);

    console.log('Theatre activities:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getTheatreActivitiesForDate error:', err);
    return { data: [], error: err };
  }
}

export async function updateTheatreActivity(theatreActivityId, activityId) {
  try {
    const { data, error } = await supabase
      .from('theatre_activities')
      .update({ activity_id: activityId })
      .eq('theatre_activity_id', theatreActivityId);
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Separate from updateTheatreActivity (which only changes what activity is
// running) since this is the authority for which Morning/Afternoon/Night
// section(s) the card groups under (see getSessionGroups) — editable
// independently of the activity type or its linked shift template.
export async function updateTheatreActivityTimes(theatreActivityId, startTime, endTime) {
  try {
    const { data, error } = await supabase
      .from('theatre_activities')
      .update({ start_time: startTime, end_time: endTime })
      .eq('theatre_activity_id', theatreActivityId);
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// ============================================================
// STAFF ASSIGNMENTS
// ============================================================

export async function getStaffAssignmentsForDate(departmentId, date) {
  console.log('getStaffAssignmentsForDate called', departmentId, date);
  const dateStr = toLocalDateStr(date);
  
  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .select('*, staff(name, rank, coffee_order), locations(name), shifts(name, start_time, end_time, session), theatre_activities(activity_id)')
      .eq('department_id', departmentId)
      .eq('date', dateStr);

    console.log('Staff assignments:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getStaffAssignmentsForDate error:', err);
    return { data: [], error: err };
  }
}

export async function createStaffAssignment(departmentId, date, locationId, staffId, shiftId, role, fatigueOverrideReason = null, theatreActivityId = null, onCall = false) {
  const dateStr = toLocalDateStr(date);

  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .insert([
        {
          department_id: departmentId,
          date: dateStr,
          location_id: locationId,
          staff_id: staffId,
          shift_id: shiftId,
          role,
          fatigue_override_reason: fatigueOverrideReason,
          theatre_activity_id: theatreActivityId,
          on_call: onCall,
        },
      ])
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function updateStaffAssignment(assignmentId, staffId, role, shiftId, fatigueOverrideReason = null, theatreActivityId = null, onCall = false) {
  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .update({ staff_id: staffId, role, shift_id: shiftId, fatigue_override_reason: fatigueOverrideReason, theatre_activity_id: theatreActivityId, on_call: onCall })
      .eq('assignment_id', assignmentId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function deleteStaffAssignment(assignmentId) {
  try {
    const { error } = await supabase
      .from('staff_assignments')
      .delete()
      .eq('assignment_id', assignmentId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// DUTY ASSIGNMENTS
// ============================================================

export async function getDutyAssignmentsForDate(departmentId, date) {
  console.log('getDutyAssignmentsForDate called', departmentId, date);
  const dateStr = toLocalDateStr(date);
  
  try {
    const { data, error } = await supabase
      .from('duty_assignments')
      .select('*, staff(name)')
      .eq('department_id', departmentId)
      .eq('date', dateStr);

    console.log('Duty assignments:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getDutyAssignmentsForDate error:', err);
    return { data: [], error: err };
  }
}

export async function updateDutyAssignment(departmentId, date, dutyType, staffId) {
  const dateStr = toLocalDateStr(date);

  try {
    // "Clear Assignment" deletes the row rather than upserting a null
    // staff_id — duty_assignments.staff_id is NOT NULL at the DB level, and
    // "unassigned" is already how an absent row reads everywhere this is
    // consumed (getDutyStaffName / dutyAssignments map), same pattern as a
    // Day Off being the absence of a staff_assignments row elsewhere in
    // this schema.
    if (!staffId) {
      const { error } = await supabase
        .from('duty_assignments')
        .delete()
        .eq('department_id', departmentId)
        .eq('date', dateStr)
        .eq('duty_type', dutyType);

      return { data: null, error };
    }

    // onConflict must target the table's actual unique constraint —
    // (department_id, date, duty_type) as of
    // migrations/2026-08-24_duty_assignments_department_scoped_unique.sql
    // (previously just (date, duty_type), which let two departments
    // sharing a duty type key collide on the same date and silently
    // overwrite each other's row). Without onConflict matching the real
    // constraint, upsert() defaults to the primary key (duty_id, always a
    // fresh UUID), so it attempts a plain INSERT and errors out on the
    // constraint instead of updating the existing row.
    const { data, error } = await supabase
      .from('duty_assignments')
      .upsert(
        [
          {
            department_id: departmentId,
            date: dateStr,
            duty_type: dutyType,
            staff_id: staffId,
          },
        ],
        { onConflict: 'department_id,date,duty_type' }
      )
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// ============================================================
// DUTY TYPES — per-department configuration of which named slots appear in
// the Duty Assignments panel (see migrations/2026-08-22_duty_types.sql).
// The officer view's refData already gets the full list from
// initializeDepartment; getDutyTypes below is for the staff-facing view,
// which doesn't otherwise load department reference data.
// ============================================================

export async function getDutyTypes(departmentId) {
  try {
    const { data, error } = await supabase
      .from('duty_types')
      .select('*')
      .eq('department_id', departmentId)
      .eq('active', true)
      .order('sort_order');

    return { data: data || [], error };
  } catch (err) {
    console.error('getDutyTypes error:', err);
    return { data: [], error: err };
  }
}

// Stable, URL/key-safe slug derived from the label at creation time. Kept
// as duty_types.key forever after — duty_assignments.duty_type rows join
// against it by value, so changing it later would orphan existing
// assignments (same reason shift_id / activity_id are UUIDs, not names).
function slugifyDutyTypeKey(label) {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// The `session` label on an auto-created duty-type shift is just a display
// hint (see shiftSessionUtils.js — actual Morning/Afternoon/Night grouping
// goes entirely by start_time/end_time), so this only needs to be roughly
// right, not authoritative.
function sessionForDutyTimes(startTime, endTime) {
  const groups = getSessionGroups({ start_time: startTime, end_time: endTime });
  if (groups.includes('night')) return 'night';
  if (groups.includes('afternoon')) return 'PM';
  if (groups.includes('morning')) return 'AM';
  return 'full';
}

// Every duty type gets its own activity_types row with a matching name, and
// (once start/end times are set) its own shift — vestigial now that duty
// types no longer project themselves onto Day-view cards (that projection
// was reverted; see the Duty Assignments panel's own on-call summary in
// officer-roster-view-supabase.jsx instead), but harmless to keep and
// still shown in Settings in case that's wanted again later.
// Bulk-upsert duty assignments for the RFDS import.
// rows: [{ department_id, date ('YYYY-MM-DD'), duty_type (key), staff_id }]
export async function upsertRfdsdutyAssignments(rows) {
  if (!rows.length) return { error: null };
  const { error } = await supabase
    .from('duty_assignments')
    .upsert(rows, { onConflict: 'department_id,date,duty_type' });
  return { error };
}

export async function createDutyType(departmentId, label, countsAsOnCall, sortOrder, startTime = null, endTime = null, abbreviation = null) {
  try {
    const key = slugifyDutyTypeKey(label);
    if (!key) throw new Error('Duty type name must contain at least one letter or number');

    const { data: activityType, error: activityTypeError } = await createActivityType(departmentId, label.trim());
    if (activityTypeError) throw activityTypeError;

    let shift = null;
    if (startTime && endTime) {
      // " On Call" suffix guarantees this matches the /on.?call/i filter
      // that excludes on-call shifts from the normal assignment picker
      // (see assignableShifts in officer-roster-view-supabase.jsx) even
      // when the duty type's own label doesn't mention "on call" (e.g. a
      // rural roster's bare "ED" / "Obs" / "Anaes" duty types).
      const { data: newShift, error: shiftError } = await createShift(departmentId, `${label.trim()} On Call`, 'weekday', startTime, endTime, sessionForDutyTimes(startTime, endTime));
      if (shiftError) throw shiftError;
      shift = newShift;
    }

    const { data, error } = await supabase
      .from('duty_types')
      .insert([{
        department_id: departmentId,
        key,
        label: label.trim(),
        counts_as_on_call: countsAsOnCall,
        sort_order: sortOrder,
        start_time: startTime,
        end_time: endTime,
        activity_type_id: activityType.activity_id,
        shift_id: shift?.shift_id || null,
        abbreviation: abbreviation?.trim() || null,
      }])
      .select()
      .single();

    return { data, activityType, shift, error };
  } catch (err) {
    return { data: null, activityType: null, shift: null, error: err };
  }
}

// Label/sort_order/counts_as_on_call/times only — key is immutable after
// creation (see slugifyDutyTypeKey). Renames the linked activity_type to
// match when the label changes, same "past-changes-too" caveat as renaming
// a shift or location elsewhere in this file. Creates the linked shift on
// first save of a start/end time (a duty type can be created without
// times and have them added later), or keeps an existing one's times in
// sync; leaves a previously-created shift alone (unused, harmless) if
// times are cleared back out.
export async function updateDutyType(departmentId, dutyTypeId, label, countsAsOnCall, sortOrder, startTime, endTime, activityTypeId, shiftId, abbreviation = null) {
  try {
    const trimmedLabel = label.trim();
    let activityType = null;
    if (activityTypeId) {
      const { data, error } = await updateActivityTypeName(activityTypeId, trimmedLabel);
      if (error) throw error;
      activityType = data;
    }

    let shift = null;
    let nextShiftId = shiftId || null;
    if (startTime && endTime) {
      const session = sessionForDutyTimes(startTime, endTime);
      if (shiftId) {
        const { data: updatedShift, error } = await updateShift(shiftId, `${trimmedLabel} On Call`, 'weekday', startTime, endTime, session);
        if (error) throw error;
        shift = updatedShift;
      } else {
        const { data: newShift, error } = await createShift(departmentId, `${trimmedLabel} On Call`, 'weekday', startTime, endTime, session);
        if (error) throw error;
        shift = newShift;
        nextShiftId = newShift.shift_id;
      }
    }

    const { data, error } = await supabase
      .from('duty_types')
      .update({
        label: trimmedLabel,
        counts_as_on_call: countsAsOnCall,
        sort_order: sortOrder,
        start_time: startTime,
        end_time: endTime,
        shift_id: nextShiftId,
        abbreviation: abbreviation?.trim() || null,
      })
      .eq('duty_type_id', dutyTypeId)
      .select()
      .single();

    return { data, activityType, shift, error };
  } catch (err) {
    return { data: null, activityType: null, shift: null, error: err };
  }
}

// Duty types are never hard-deleted — a duty_assignments history row keyed
// to this type shouldn't lose its label. "Delete" instead sets active =
// false: it drops out of the Duty Assignments panel while past history
// (and its counts_as_on_call contribution to the Fairness Report) is
// unaffected — same pattern as deactivateShift.
export async function deactivateDutyType(dutyTypeId) {
  try {
    const { error } = await supabase
      .from('duty_types')
      .update({ active: false })
      .eq('duty_type_id', dutyTypeId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function reactivateDutyType(dutyTypeId) {
  try {
    const { error } = await supabase
      .from('duty_types')
      .update({ active: true })
      .eq('duty_type_id', dutyTypeId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// PHONE BOOK — officer-managed list of important non-staff numbers (e.g.
// the nearest tertiary ED, the on-site ED SMO line, the Nurse Unit
// Manager). See migrations/2026-08-24_phone_book.sql. Shown to everyone in
// the department under the (renamed) Phone Book tab in the staff view,
// below the weekly on-call list; editable only by officers, in Settings.
// ============================================================

export async function getPhoneBookEntries(departmentId) {
  try {
    const { data, error } = await supabase
      .from('phone_book_entries')
      .select('*')
      .eq('department_id', departmentId)
      .eq('active', true)
      .order('sort_order');

    return { data: data || [], error };
  } catch (err) {
    console.error('getPhoneBookEntries error:', err);
    return { data: [], error: err };
  }
}

export async function createPhoneBookEntry(departmentId, label, phone, sortOrder = 0) {
  try {
    const { data, error } = await supabase
      .from('phone_book_entries')
      .insert([{ department_id: departmentId, label: label.trim(), phone: phone.trim(), sort_order: sortOrder }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function updatePhoneBookEntry(phoneBookEntryId, label, phone, sortOrder) {
  try {
    const { data, error } = await supabase
      .from('phone_book_entries')
      .update({ label: label.trim(), phone: phone.trim(), sort_order: sortOrder })
      .eq('phone_book_entry_id', phoneBookEntryId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Hard-deleted, unlike duty types — there's no assignment history keyed to
// a phone book entry that would need its label preserved.
export async function deletePhoneBookEntry(phoneBookEntryId) {
  try {
    const { error } = await supabase
      .from('phone_book_entries')
      .delete()
      .eq('phone_book_entry_id', phoneBookEntryId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// SHIFTS
// ============================================================

export async function getShifts(departmentId) {
  console.log('getShifts called', departmentId);
  
  try {
    const { data, error } = await supabase
      .from('shifts')
      .select('*')
      .eq('department_id', departmentId)
      .order('start_time');

    console.log('Shifts:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getShifts error:', err);
    return { data: [], error: err };
  }
}

export async function createShift(departmentId, name, dayType, startTime, endTime, session) {
  try {
    const { data, error } = await supabase
      .from('shifts')
      .insert([{ department_id: departmentId, name, day_type: dayType, start_time: startTime, end_time: endTime, session }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Same past-changes-too caveat as updateLocation/updateActivityTypeName
// — every staff_assignment/theatre_activity referencing this shift_id joins
// the live row, so renaming it rewrites how already-past dates display it.
export async function updateShift(shiftId, name, dayType, startTime, endTime, session) {
  try {
    const { data, error } = await supabase
      .from('shifts')
      .update({ name, day_type: dayType, start_time: startTime, end_time: endTime, session })
      .eq('shift_id', shiftId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Shifts are never hard-deleted — a shift used anywhere (theatre_activities,
// staff_assignments) can't be removed without breaking those references, and
// even an unused one might have history worth keeping. "Delete" instead sets
// active=false: it disappears from pickers offered for new allocation, while
// every existing assignment/activity that already uses it is untouched.
export async function deactivateShift(shiftId) {
  try {
    const { error } = await supabase
      .from('shifts')
      .update({ active: false })
      .eq('shift_id', shiftId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function reactivateShift(shiftId) {
  try {
    const { error } = await supabase
      .from('shifts')
      .update({ active: true })
      .eq('shift_id', shiftId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// LOCATIONS
// ============================================================

export async function getLocations(departmentId) {
  console.log('getLocations called', departmentId);
  
  try {
    const { data, error } = await supabase
      .from('locations')
      .select('*')
      .eq('department_id', departmentId)
      .order('name');

    console.log('Locations:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getLocations error:', err);
    return { data: [], error: err };
  }
}

// defaultStartTime/defaultEndTime are optional (null = "always open", e.g.
// an Emergency Department) — just a convenience pre-fill offered when
// creating a new activity at this location, not an enforced constraint.
export async function createLocation(departmentId, name, defaultStartTime = null, defaultEndTime = null) {
  try {
    const { data, error } = await supabase
      .from('locations')
      .insert([{ department_id: departmentId, name, default_start_time: defaultStartTime, default_end_time: defaultEndTime }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Renames a location and/or updates its default hours in place. Every
// theatre_activity/staff_assignment that references this location_id joins
// the live `locations` row for display, so a rename changes what past dates
// show too — correct for fixing a mislabel, but not the right tool for
// "this location has a new name going forward": deactivate the old one and
// create a new one for that instead.
export async function updateLocation(locationId, name, defaultStartTime = null, defaultEndTime = null) {
  try {
    const { data, error } = await supabase
      .from('locations')
      .update({ name, default_start_time: defaultStartTime, default_end_time: defaultEndTime })
      .eq('location_id', locationId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Narrows which activities can be picked at this location (e.g. a Ward
// location only ever offering "Ward Cover") — see
// migrations/2026-08-23_location_allowed_activities.sql. An empty array
// means no restriction, same as null.
export async function updateLocationAllowedActivities(locationId, activityIds) {
  try {
    const { data, error } = await supabase
      .from('locations')
      .update({ allowed_activity_ids: activityIds })
      .eq('location_id', locationId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Whether a junior (any rank flagged requires_supervision in
// rank_supervision_rules) can be freely rostered to this location without
// a consultant/on-call — see handleCompleteAllocation's noConsultantConfirm
// and the Fortnight wizard's on-call routing in
// officer-roster-view-supabase.jsx, both gated on this flag. Defaults to
// true (the migration backfills every existing location to true), so every
// department keeps its current "always needs cover" behavior unless an
// officer explicitly unchecks it for a specific location.
export async function updateLocationSupervisionRequirement(locationId, requiresSupervision) {
  try {
    const { data, error } = await supabase
      .from('locations')
      .update({ requires_supervision: requiresSupervision })
      .eq('location_id', locationId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Independent of requires_supervision above — that one says a junior can't
// be rostered here ALONE; this one says the location needs BOTH a
// consultant and a registrar, not just one or the other. Drives the
// missing-role indicator on that location's cards in the Day view (see
// officer-roster-view-supabase.jsx) and, from there, the officer's option
// to open the missing slot up for volunteering — see
// migrations/2026-09-23_location_requires_both_and_volunteer_offers.sql.
// Defaults false: no behavior change until an officer opts a location in.
export async function updateLocationRequiresBothRoles(locationId, requiresBoth) {
  try {
    const { data, error } = await supabase
      .from('locations')
      .update({ requires_both_senior_and_junior: requiresBoth })
      .eq('location_id', locationId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Locations are never hard-deleted, for the same reason as shifts — "delete"
// sets active=false so it can no longer be picked for a new activity, while
// existing theatre_activities/staff_assignments there are left completely
// alone.
export async function deactivateLocation(locationId) {
  try {
    const { error } = await supabase
      .from('locations')
      .update({ active: false })
      .eq('location_id', locationId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function reactivateLocation(locationId) {
  try {
    const { error } = await supabase
      .from('locations')
      .update({ active: true })
      .eq('location_id', locationId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// ACTIVITY TYPES
// ============================================================

export async function getActivityTypes(departmentId) {
  console.log('getActivityTypes called', departmentId);
  
  try {
    const { data, error } = await supabase
      .from('activity_types')
      .select('*')
      .eq('department_id', departmentId)
      .order('name');

    console.log('Activity types:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getActivityTypes error:', err);
    return { data: [], error: err };
  }
}

export async function createActivityType(departmentId, name, abbreviation = null) {
  try {
    const { data, error } = await supabase
      .from('activity_types')
      .insert([{ department_id: departmentId, name, abbreviation }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Renames an activity type (and/or its abbreviation) in place — same
// past-changes-too caveat as updateLocation: every theatre_activity
// referencing this activity_id joins the live row, so this rewrites how
// already-past dates display it. abbreviation is left untouched
// (undefined) by callers that only care about the name, e.g.
// updateDutyType's rename-to-match-the-duty-type-label call.
export async function updateActivityTypeName(activityId, name, abbreviation) {
  try {
    const { data, error } = await supabase
      .from('activity_types')
      .update({ name, ...(abbreviation !== undefined ? { abbreviation } : {}) })
      .eq('activity_id', activityId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Removes an activity type along with any theatre_activities using it, and
// the staff_assignments tied to those (staff_assignments has no activity_id
// of its own, so affected rows are found via matching date + location_id).
// assignment_history is a permanent audit log, not live roster state — its
// rows are kept but detached (activity_id set to null) rather than deleted.
export async function deleteActivityType(activityId) {
  try {
    const { error: historyError } = await supabase
      .from('assignment_history')
      .update({ activity_id: null })
      .eq('activity_id', activityId);
    if (historyError) throw historyError;

    const { data: affected, error: findError } = await supabase
      .from('theatre_activities')
      .select('department_id, date, location_id')
      .eq('activity_id', activityId);
    if (findError) throw findError;

    for (const ta of affected || []) {
      const { error: assignError } = await supabase
        .from('staff_assignments')
        .delete()
        .eq('department_id', ta.department_id)
        .eq('date', ta.date)
        .eq('location_id', ta.location_id);
      if (assignError) throw assignError;
    }

    const { error: taError } = await supabase
      .from('theatre_activities')
      .delete()
      .eq('activity_id', activityId);
    if (taError) throw taError;

    const { error } = await supabase
      .from('activity_types')
      .delete()
      .eq('activity_id', activityId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// SUPERVISION VALIDATION
// ============================================================

export async function validateSupervision(departmentId, date, locationId, shiftId, staffId, rank) {
  console.log('validateSupervision called', { departmentId, date, locationId, shiftId, staffId, rank });

  try {
    const { data, error } = await supabase
      .rpc('validate_supervision', {
        p_department_id: departmentId,
        p_date: toLocalDateStr(date),
        p_location_id: locationId,
        p_shift_id: shiftId,
        p_staff_id: staffId,
        p_staff_rank: rank,
      });

    console.log('Validation result:', data, error);
    if (error) throw error;

    // The RPC returns a set (an array with one row), not a single object.
    const result = Array.isArray(data) ? data[0] : data;
    return result || { is_valid: false, reason: 'Validation check failed' };
  } catch (err) {
    console.error('validateSupervision error:', err);
    return { is_valid: false, reason: 'Validation error: ' + err.message };
  }
}

// ============================================================
// UTILITY
// ============================================================

// Copies each of fromDate's theatre_activities cards (location, activity,
// shift, times — never the staff on them, this is meant as an empty
// starting point per the Day view button's own label) onto toDate, in the
// same department. Skips anything toDate already has an equivalent card
// for (same location+activity+times), so re-running this is harmless
// rather than creating duplicates.
//
// This used to be a `copy_week_activities` Postgres RPC, called with just
// one date — but that function was never actually created by any tracked
// migration (confirmed 2026-09-01, the same "predates migration tracking,
// and in this case was never created at all" problem already hit this
// session for validate_supervision/rank_supervision_rules/the staff
// table). Rewritten as plain client-side code instead of writing a new
// migration for it, consistent with how every other roster-mutating
// operation in this app already works — nothing else here goes through a
// stored procedure.
export async function copyDayActivities(departmentId, fromDate, toDate) {
  const fromDateStr = toLocalDateStr(fromDate);
  const toDateStr = toLocalDateStr(toDate);

  try {
    const [{ data: sourceCards, error: sourceError }, { data: existingCards, error: existingError }] = await Promise.all([
      supabase
        .from('theatre_activities')
        .select('location_id, activity_id, shift_id, start_time, end_time, required_grade, job_type_id')
        .eq('department_id', departmentId)
        .eq('date', fromDateStr),
      supabase
        .from('theatre_activities')
        .select('location_id, activity_id, start_time, end_time')
        .eq('department_id', departmentId)
        .eq('date', toDateStr),
    ]);
    if (sourceError) throw sourceError;
    if (existingError) throw existingError;

    const cardKey = (c) => `${c.location_id}|${c.activity_id}|${c.start_time}|${c.end_time}`;
    const existingKeys = new Set((existingCards || []).map(cardKey));

    const match = await jobTypeIdMatcher(departmentId);
    const toInsert = (sourceCards || [])
      .filter(c => !existingKeys.has(cardKey(c)))
      .map(c => ({
        ...(c.job_type_id ? { job_type_id: c.job_type_id } : jobField(match, c)),
        department_id: departmentId,
        date: toDateStr,
        location_id: c.location_id,
        activity_id: c.activity_id,
        shift_id: c.shift_id,
        start_time: c.start_time,
        end_time: c.end_time,
        required_grade: c.required_grade ?? null,
      }));

    if (toInsert.length > 0) {
      const { error: insertError } = await supabase.from('theatre_activities').insert(toInsert);
      if (insertError) throw insertError;
    }

    return { data: { copied: toInsert.length, skipped: (sourceCards || []).length - toInsert.length }, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

// The Day view button: copies exactly one day, one week earlier, onto
// whichever date is currently open.
export async function copyLastWeekActivities(departmentId, targetDate) {
  const fromDate = new Date(targetDate);
  fromDate.setDate(fromDate.getDate() - 7);
  return copyDayActivities(departmentId, fromDate, targetDate);
}

// The Calendar view's week-to-week copy: same operation, once per day of
// the week, from an arbitrary source Monday onto an arbitrary destination
// Monday — not restricted to "last week" the way the Day view button is.
export async function copyWeekActivities(departmentId, fromWeekStart, toWeekStart) {
  let totalCopied = 0;
  let totalSkipped = 0;

  for (let i = 0; i < 7; i++) {
    const fromDate = new Date(fromWeekStart);
    fromDate.setDate(fromDate.getDate() + i);
    const toDate = new Date(toWeekStart);
    toDate.setDate(toDate.getDate() + i);

    const { data, error } = await copyDayActivities(departmentId, fromDate, toDate);
    if (error) return { data: null, error };
    totalCopied += data.copied;
    totalSkipped += data.skipped;
  }

  return { data: { copied: totalCopied, skipped: totalSkipped }, error: null };
}

// The Calendar view's Clear: takes everyone off a week (whole false) or
// blanks it, cards and all (whole true). Only days after today; leave and
// anything linked to DR App stay (migrations/2026-11-16_clear_week.sql).
// apply false just counts what would go, for the preview. apply true
// returns { counts, snapshot }; the snapshot is what restoreRosterWeek puts
// back.
export async function clearRosterWeek(departmentId, weekStart, whole, apply) {
  console.log('clearRosterWeek called', departmentId, weekStart, whole, apply);
  const { data, error } = await supabase.rpc('roster_week_clear', {
    p_department_id: departmentId,
    p_week_start: toLocalDateStr(weekStart),
    p_whole: whole,
    p_apply: apply,
  });
  return { data, error };
}

export async function restoreRosterWeek(departmentId, snapshot) {
  console.log('restoreRosterWeek called', departmentId);
  const { data, error } = await supabase.rpc('roster_week_restore', { p_department_id: departmentId, p_snapshot: snapshot });
  return { data, error };
}
// ============================================================
// STAFF MANAGEMENT
// ============================================================

export async function getStaffList(departmentId) {
  console.log('getStaffList called', departmentId);

  try {
    const { data, error } = await supabase
      .from('staff')
      .select('*')
      .eq('department_id', departmentId)
      .order('name');

    return { data: data || [], error };
  } catch (err) {
    console.error('getStaffList error:', err);
    return { data: [], error: err };
  }
}

export async function createStaff(departmentId, name, rank, phone) {
  console.log('createStaff called', departmentId, name, rank, phone);

  try {
    const { data, error } = await supabase
      .from('staff')
      .insert([{ department_id: departmentId, name, rank, phone: phone || null }])
      .select()
      .single();

    if (data) await seedDefaultAvailability(departmentId, data.staff_id);

    return { data, error };
  } catch (err) {
    console.error('createStaff error:', err);
    return { data: null, error: err };
  }
}

// New staff default to available (rather than "unset", which everywhere
// else in this file is treated as NOT available — see
// getStaffAvailabilityForDate/getAvailableShiftsForStaff) for the 5 years
// following their creation. "Always" is approximated as a rolling 5-year
// window, same kind of edge as MATERIALIZATION_MONTHS_AHEAD in
// availabilityUtils.js. Sent in ~1-year chunks to match the largest batch
// size bulkSetStaffAvailability is already exercised at elsewhere
// (getMaterializationWindow's 12-month window), rather than one ~1800-row
// upsert. See migrations/2026-09-16_default_available_backfill_and_trigger.sql
// for the equivalent one-time backfill for staff that already existed.
async function seedDefaultAvailability(departmentId, staffId) {
  const start = new Date();
  const end = new Date(start);
  end.setFullYear(end.getFullYear() + 5);
  const dates = getDatesInRange(start, end);

  for (let i = 0; i < dates.length; i += 365) {
    const chunk = dates.slice(i, i + 365);
    const { error } = await bulkSetStaffAvailability(departmentId, staffId, chunk, true);
    if (error) console.error('seedDefaultAvailability chunk failed:', error);
  }
}

// Staff are never hard-deleted — their assignment/duty/availability history
// (and the permanent assignment_history audit log) stays intact untouched.
// "Delete" sets active=false: they disappear from staff-selection dropdowns
// and case-mix/fairness calculations used for new allocation, but every
// existing assignment they're already on is left exactly as it was.
// Leaving: their last working day, or null for not leaving.
export async function updateStaffLeavingDate(staffId, dateStr) {
  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ leaving_date: dateStr || null })
      .eq('staff_id', staffId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// What a leaver is booked on after their last day: { assignments, duties }.
export async function getBookingsAfter(staffId, dateStr) {
  try {
    const [assignRes, dutyRes] = await Promise.all([
      supabase.from('staff_assignments')
        .select('assignment_id, date, leave_code, locations(name), shifts(name)')
        .eq('staff_id', staffId).gt('date', dateStr).order('date'),
      supabase.from('duty_assignments')
        .select('duty_id, date, duty_type')
        .eq('staff_id', staffId).gt('date', dateStr).order('date'),
    ]);
    const error = assignRes.error || dutyRes.error;
    if (error) throw error;
    return { assignments: assignRes.data || [], duties: dutyRes.data || [], error: null };
  } catch (err) {
    console.error('getBookingsAfter error:', err);
    return { assignments: [], duties: [], error: err };
  }
}

// Takes a leaver off everything after their last day: bookings, on call
// and volunteering. The places they leave show as gaps to fill or offer.
export async function clearBookingsAfter(staffId, dateStr) {
  try {
    const { data: requests, error: reqError } = await supabase.from('volunteer_requests')
      .select('theatre_activity_id').eq('staff_id', staffId);
    if (reqError) throw reqError;
    const requestCardIds = [...new Set((requests || []).map(r => r.theatre_activity_id))];
    let laterCardIds = [];
    if (requestCardIds.length) {
      const { data: cards, error: cardError } = await supabase.from('theatre_activities')
        .select('theatre_activity_id').in('theatre_activity_id', requestCardIds).gt('date', dateStr);
      if (cardError) throw cardError;
      laterCardIds = (cards || []).map(c => c.theatre_activity_id);
    }
    const results = await Promise.all([
      supabase.from('staff_assignments').delete().eq('staff_id', staffId).gt('date', dateStr),
      supabase.from('duty_assignments').delete().eq('staff_id', staffId).gt('date', dateStr),
      laterCardIds.length
        ? supabase.from('volunteer_requests').delete().eq('staff_id', staffId).in('theatre_activity_id', laterCardIds)
        : Promise.resolve({ error: null }),
    ]);
    const failed = results.find(r => r.error);
    return { error: failed ? failed.error : null };
  } catch (err) {
    console.error('clearBookingsAfter error:', err);
    return { error: err };
  }
}

// Deactivates anyone in the department whose last day has passed. Run when
// an officer opens the app. Before the leaving-date migration it does nothing.
export async function deactivateLeavers(departmentId) {
  try {
    const { data, error } = await supabase.from('staff')
      .update({ active: false })
      .eq('department_id', departmentId).eq('active', true)
      .lt('leaving_date', toLocalDateStr(new Date()))
      .select('staff_id');
    return { data: data || [], error: error && !/leaving_date/.test(error.message || '') ? error : null };
  } catch (err) {
    return { data: [], error: err };
  }
}

export async function deactivateStaff(staffId) {
  console.log('deactivateStaff called', staffId);

  try {
    const { error } = await supabase
      .from('staff')
      .update({ active: false })
      .eq('staff_id', staffId);

    return { error };
  } catch (err) {
    console.error('deactivateStaff error:', err);
    return { error: err };
  }
}

// Coming back (e.g. a leaver returning as a locum): their old leaving date
// is cleared too, or they'd be unbookable after it and deactivated again
// on the next officer load (deactivateLeavers).
export async function reactivateStaff(staffId) {
  console.log('reactivateStaff called', staffId);

  try {
    let { error } = await supabase
      .from('staff')
      .update({ active: true, leaving_date: null })
      .eq('staff_id', staffId);
    // Before the leaving-date migration there's no column to clear.
    if (error && /leaving_date/.test(error.message || '')) {
      ({ error } = await supabase.from('staff').update({ active: true }).eq('staff_id', staffId));
    }

    return { error };
  } catch (err) {
    console.error('reactivateStaff error:', err);
    return { error: err };
  }
}

// ============================================================
// STAFF VIEW - QUERIES
// ============================================================

export async function getStaffById(staffId) {
  console.log('getStaffById called', staffId);
  
  try {
    const { data, error } = await supabase
      .from('staff')
      .select('*')
      .eq('staff_id', staffId)
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function getStaffAssignmentsForStaffDate(staffId, date) {
  console.log('getStaffAssignmentsForStaffDate called', staffId, date);
  const dateStr = toLocalDateStr(date);
  
  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .select('*, locations(name), shifts(name, start_time, end_time, session), theatre_activities(activity_id)')
      .eq('staff_id', staffId)
      .eq('date', dateStr);

    console.log('Staff assignments for date:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getStaffAssignmentsForStaffDate error:', err);
    return { data: [], error: err };
  }
}

export async function getStaffAssignmentsForWeek(staffId, weekStartDate) {
  console.log('getStaffAssignmentsForWeek called', staffId, weekStartDate);
  const startStr = toLocalDateStr(weekStartDate);
  const endDate = new Date(weekStartDate);
  endDate.setDate(endDate.getDate() + 6);
  const endStr = toLocalDateStr(endDate);
  
  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .select('*, locations(name), shifts(name, start_time, end_time, session), theatre_activities(activity_id)')
      .eq('staff_id', staffId)
      .gte('date', startStr)
      .lte('date', endStr)
      .order('date');

    console.log('Staff assignments for week:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getStaffAssignmentsForWeek error:', err);
    return { data: [], error: err };
  }
}

export async function getStaffAssignmentsForDateRange(staffId, fromDate, toDate) {
  const fromStr = toLocalDateStr(fromDate);
  const toStr = toLocalDateStr(toDate);
  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .select('*, locations(name), shifts(name, start_time, end_time, session), theatre_activities(activity_id)')
      .eq('staff_id', staffId)
      .gte('date', fromStr)
      .lte('date', toStr)
      .order('date');
    return { data: data || [], error };
  } catch (err) {
    return { data: [], error: err };
  }
}

// Same week of assignments as getStaffAssignmentsForWeek, but with each row
// annotated with `activity_name` — staff_assignments has no activity_id of
// its own, so it comes from the booking's own card (cardActivity.js), the
// same lookup the case-mix report uses.
// Also includes this staff member's on-call duty_assignments for the week
// (tagged `kind: 'duty'` so buildAssignmentsIcs in icsExport.js renders
// them without a shift/location/role, using each duty type's own
// start_time/end_time instead) — duty_assignments.duty_type is a free-text
// key, not an FK, so it's resolved against this department's duty_types
// the same loose way the rest of the schema already does.
export async function getStaffWeekScheduleForExport(staffId, departmentId, weekStartDate) {
  console.log('getStaffWeekScheduleForExport called', staffId, departmentId, weekStartDate);
  const startStr = toLocalDateStr(weekStartDate);
  const endDate = new Date(weekStartDate);
  endDate.setDate(endDate.getDate() + 6);
  const endStr = toLocalDateStr(endDate);

  try {
    const [assignRes, theatreRes, dutyRes, dutyTypesRes] = await Promise.all([
      supabase
        .from('staff_assignments')
        .select('*, locations(name), shifts(name, start_time, end_time, session)')
        .eq('staff_id', staffId)
        .gte('date', startStr)
        .lte('date', endStr)
        .order('date'),
      supabase
        .from('theatre_activities')
        .select('theatre_activity_id, date, location_id, activity_types(name)')
        .eq('department_id', departmentId)
        .gte('date', startStr)
        .lte('date', endStr),
      supabase
        .from('duty_assignments')
        .select('date, duty_type')
        .eq('staff_id', staffId)
        .gte('date', startStr)
        .lte('date', endStr)
        .order('date'),
      supabase
        .from('duty_types')
        .select('key, label, start_time, end_time')
        .eq('department_id', departmentId),
    ]);

    if (assignRes.error) throw assignRes.error;
    if (theatreRes.error) throw theatreRes.error;
    if (dutyRes.error) throw dutyRes.error;
    if (dutyTypesRes.error) throw dutyTypesRes.error;

    const activityNameOf = makeCardActivityLookup(theatreRes.data, ta => ta.activity_types?.name || null);

    // A shift spanning two session cards is two rows — one calendar event.
    const enriched = dedupeAssignmentsByShift(assignRes.data).map(a => ({
      ...a,
      activity_name: activityNameOf(a) || null,
    }));

    const dutyTypeByKey = new Map((dutyTypesRes.data || []).map(dt => [dt.key, dt]));
    const dutyEvents = (dutyRes.data || [])
      .map(d => ({ ...d, dutyTypeRow: dutyTypeByKey.get(d.duty_type) }))
      // A duty type with no configured start_time/end_time has no card in
      // the app either (see officer-roster-view-supabase.jsx's "no card
      // (top panel only)" duty types) — nothing time-bound to export.
      .filter(d => d.dutyTypeRow?.start_time && d.dutyTypeRow?.end_time)
      .map(d => ({
        kind: 'duty',
        date: d.date,
        duty_type: d.duty_type,
        label: d.dutyTypeRow.label,
        start_time: d.dutyTypeRow.start_time,
        end_time: d.dutyTypeRow.end_time,
      }));

    return { data: [...enriched, ...dutyEvents], error: null };
  } catch (err) {
    console.error('getStaffWeekScheduleForExport error:', err);
    return { data: [], error: err };
  }
}

// Just the assignment dates (no joins) for a staff member from fromDateStr
// to toDateStr — lets the export modal work out which upcoming weeks
// actually have a roster before fetching each one in full via
// getStaffWeekScheduleForExport. Also checks duty_assignments (on-call),
// so a week where this person is on-call but has no regular shift still
// gets offered for export.
export async function getStaffAssignmentDatesInRange(staffId, fromDateStr, toDateStr) {
  console.log('getStaffAssignmentDatesInRange called', staffId, fromDateStr, toDateStr);
  try {
    const [assignRes, dutyRes] = await Promise.all([
      supabase
        .from('staff_assignments')
        .select('date')
        .eq('staff_id', staffId)
        .gte('date', fromDateStr)
        .lte('date', toDateStr),
      supabase
        .from('duty_assignments')
        .select('date')
        .eq('staff_id', staffId)
        .gte('date', fromDateStr)
        .lte('date', toDateStr),
    ]);
    if (assignRes.error) throw assignRes.error;
    if (dutyRes.error) throw dutyRes.error;

    const dates = Array.from(new Set([...(assignRes.data || []), ...(dutyRes.data || [])].map(r => r.date)))
      .sort()
      .map(date => ({ date }));

    return { data: dates, error: null };
  } catch (err) {
    console.error('getStaffAssignmentDatesInRange error:', err);
    return { data: [], error: err };
  }
}

export async function getAllOnCallAssignmentsForWeek(departmentId, weekStartDate) {
  console.log('getAllOnCallAssignmentsForWeek called', departmentId, weekStartDate);
  const startStr = toLocalDateStr(weekStartDate);
  const endDate = new Date(weekStartDate);
  endDate.setDate(endDate.getDate() + 6);
  const endStr = toLocalDateStr(endDate);
  
  try {
    const { data, error } = await supabase
      .from('duty_assignments')
      .select('*, staff(name, phone)')
      .eq('department_id', departmentId)
      .gte('date', startStr)
      .lte('date', endStr)
      .order('date');

    console.log('On-call assignments for week:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getAllOnCallAssignmentsForWeek error:', err);
    return { data: [], error: err };
  }
}

export async function searchStaff(departmentId, query) {
  console.log('searchStaff called', departmentId, query);
  
  try {
    const { data, error } = await supabase
      .from('staff')
      .select('*')
      .eq('department_id', departmentId)
      .eq('active', true)
      .ilike('name', `%${query}%`)
      .order('name');

    console.log('Search results:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('searchStaff error:', err);
    return { data: [], error: err };
  }
}

// ============================================================
// STARRED STAFF
// ============================================================
// See migrations/2026-08-31_staff_favorites.sql. Self-service — a staff
// member manages their own starred list, up to MAX_STARRED_STAFF.

const MAX_STARRED_STAFF = 10;

export async function getStarredStaff(staffId) {
  try {
    const { data: favorites, error: favError } = await supabase
      .from('staff_favorites')
      .select('favorite_id, starred_staff_id')
      .eq('staff_id', staffId)
      .order('created_at');
    if (favError) throw favError;
    if (!favorites || favorites.length === 0) return { data: [], error: null };

    // Two separate queries rather than one embedded select — staff_favorites
    // has two FKs into staff (staff_id, starred_staff_id), which PostgREST's
    // embedding can't disambiguate without a specific FK-hint syntax this
    // codebase doesn't otherwise use; plain queries avoid relying on that.
    const { data: staffRows, error: staffError } = await supabase
      .from('staff')
      .select('staff_id, name, rank')
      .in('staff_id', favorites.map(f => f.starred_staff_id));
    if (staffError) throw staffError;

    const staffById = new Map(staffRows.map(s => [s.staff_id, s]));
    const data = favorites.map(f => ({ ...f, staff: staffById.get(f.starred_staff_id) || null }));

    return { data, error: null };
  } catch (err) {
    console.error('getStarredStaff error:', err);
    return { data: [], error: err };
  }
}

export async function starStaffMember(staffId, starredStaffId) {
  try {
    const { count, error: countError } = await supabase
      .from('staff_favorites')
      .select('favorite_id', { count: 'exact', head: true })
      .eq('staff_id', staffId);
    if (countError) throw countError;
    if ((count || 0) >= MAX_STARRED_STAFF) {
      throw new Error(`You can only star up to ${MAX_STARRED_STAFF} people`);
    }

    const { data, error } = await supabase
      .from('staff_favorites')
      .insert([{ staff_id: staffId, starred_staff_id: starredStaffId }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function unstarStaffMember(favoriteId) {
  try {
    const { error } = await supabase.from('staff_favorites').delete().eq('favorite_id', favoriteId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Just the dates a colleague marked themselves unavailable — no leave type,
// no reason — via a SECURITY DEFINER function, since staff_availability's
// own RLS is self/officer-only (see the migration for why).
export async function getStaffOffDays(staffId, weekStartDate) {
  const startStr = toLocalDateStr(weekStartDate);
  const endDate = new Date(weekStartDate);
  endDate.setDate(endDate.getDate() + 6);
  const endStr = toLocalDateStr(endDate);

  try {
    const { data, error } = await supabase.rpc('get_staff_off_days', {
      p_staff_id: staffId,
      p_start: startStr,
      p_end: endStr,
    });
    return { data: (data || []).map(r => r.date), error };
  } catch (err) {
    console.error('getStaffOffDays error:', err);
    return { data: [], error: err };
  }
}

// ============================================================
// TEST DATA - POPULATE NEXT WEEK RANDOMLY
// ============================================================

export async function populateNextWeekRandom(departmentId) {
  console.log('Populating next week randomly...');
  
  try {
    // Get next week's date range
    const today = new Date();
    const nextWeekStart = new Date(today);
    nextWeekStart.setDate(nextWeekStart.getDate() + 7 - nextWeekStart.getDay()); // Next Sunday
    
    const startStr = toLocalDateStr(nextWeekStart);
    const endDate = new Date(nextWeekStart);
    endDate.setDate(endDate.getDate() + 6);
    const endStr = toLocalDateStr(endDate);

    // Get theatre activities for next week
    const { data: activities, error: activitiesError } = await supabase
      .from('theatre_activities')
      .select('*')
      .eq('department_id', departmentId)
      .gte('date', startStr)
      .lte('date', endStr);

    if (activitiesError) throw activitiesError;

    // Get all staff
    const { data: staffList, error: staffError } = await supabase
      .from('staff')
      .select('*')
      .eq('department_id', departmentId);

    if (staffError) throw staffError;

    // Filter by rank
    const consultants = staffList.filter(s => s.rank === 'consultant' || s.rank === 'fellow');
    const registrars = staffList.filter(s => s.rank.includes('trainee') || s.rank === 'intern');

    if (consultants.length === 0 || registrars.length === 0) {
      throw new Error('Not enough staff to populate');
    }

    // Create assignments for each activity
    const assignments = [];
    for (const activity of activities) {
      const consultant = consultants[Math.floor(Math.random() * consultants.length)];
      const registrar = registrars[Math.floor(Math.random() * registrars.length)];

      assignments.push({
        department_id: departmentId,
        date: activity.date,
        location_id: activity.location_id,
        staff_id: consultant.staff_id,
        shift_id: activity.shift_id,
        role: 'consultant',
      });

      assignments.push({
        department_id: departmentId,
        date: activity.date,
        location_id: activity.location_id,
        staff_id: registrar.staff_id,
        shift_id: activity.shift_id,
        role: 'registrar',
      });
    }

    // Insert all assignments
    if (assignments.length > 0) {
      const { error: insertError } = await supabase
        .from('staff_assignments')
        .insert(assignments);

      if (insertError) throw insertError;
    }

    return { success: true, count: assignments.length };
  } catch (err) {
    console.error('populateNextWeekRandom error:', err);
    return { success: false, error: err.message };
  }
}

// ============================================================
// ACTIVITY RESTRICTIONS
// ============================================================

export async function updateStaffActivityRestrictions(staffId, activityIds) {
  console.log('updateStaffActivityRestrictions called', staffId, activityIds);
  
  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ activity_restrictions: activityIds })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Staff activity restrictions are stored by activity NAME (the weekly
// offers and volunteering emails and the staff app match on it), so a
// renamed activity has to be renamed in every restriction too, or people
// quietly lose the restriction. Returns how many staff were updated and
// how many updates failed.
export async function renameActivityInStaffRestrictions(departmentId, oldName, newName) {
  if (!departmentId || !oldName || !newName || oldName === newName) return { updated: 0, failed: 0, error: null };
  try {
    const { data: staff, error } = await supabase
      .from('staff')
      .select('staff_id, activity_restrictions')
      .eq('department_id', departmentId);
    if (error) throw error;

    const affected = (staff || []).filter(st => (st.activity_restrictions || []).includes(oldName));
    const results = await Promise.all(affected.map(st => updateStaffActivityRestrictions(
      st.staff_id,
      [...new Set((st.activity_restrictions || []).map(n => (n === oldName ? newName : n)))]
    )));
    const failed = results.filter(r => r.error).length;
    return { updated: affected.length - failed, failed, error: null };
  } catch (err) {
    return { updated: 0, failed: 0, error: err };
  }
}

export async function getStaffActivityMatrix(departmentId) {
  console.log('getStaffActivityMatrix called', departmentId);
  
  try {
    const { data: staff, error: staffError } = await supabase
      .from('staff')
      .select('staff_id, name, rank, activity_restrictions, email, coffee_order')
      .eq('department_id', departmentId)
      .eq('active', true)
      .order('name');

    const { data: activities, error: activitiesError } = await supabase
      .from('activity_types')
      .select('activity_id, name')
      .eq('department_id', departmentId)
      .order('name');

    if (staffError) throw staffError;
    if (activitiesError) throw activitiesError;

    return { staff: staff || [], activities: activities || [], error: null };
  } catch (err) {
    return { staff: [], activities: [], error: err };
  }
}

export async function createTheatreActivity(departmentId, date, locationId, shiftId, activityId, startTime, endTime) {
  console.log('createTheatreActivity called', { departmentId, date, locationId, shiftId, activityId, startTime, endTime });

  try {
    const dateStr = toLocalDateStr(date);
    const match = await jobTypeIdMatcher(departmentId);
    const { data, error } = await supabase
      .from('theatre_activities')
      .insert([{
        department_id: departmentId,
        date: dateStr,
        location_id: locationId,
        shift_id: shiftId,
        activity_id: activityId,
        start_time: startTime,
        end_time: endTime,
        ...jobField(match, { location_id: locationId, activity_id: activityId, start_time: startTime, end_time: endTime }),
      }])
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Removes an activity for a day, along with any staff assigned to it
// (their shifts are chosen per-assignment, not tied to the activity row, so
// they'd otherwise be orphaned once the activity is gone). Scoped to this
// theatre_activity_id specifically — a location can have more than one
// activity on the same day (e.g. a Day activity and a separate Night
// activity), each with its own staff, so deleting one must not touch the
// other's assignments.
export async function deleteTheatreActivity(theatreActivityId, departmentId, date, locationId) {
  console.log('deleteTheatreActivity called', { theatreActivityId, departmentId, date, locationId });

  try {
    const { error: assignmentsError } = await supabase
      .from('staff_assignments')
      .delete()
      .eq('theatre_activity_id', theatreActivityId);

    if (assignmentsError) throw assignmentsError;

    const { error } = await supabase
      .from('theatre_activities')
      .delete()
      .eq('theatre_activity_id', theatreActivityId);

    return { error };
  } catch (err) {
    console.error('deleteTheatreActivity error:', err);
    return { error: err };
  }
}

// ============================================================
// STAFF AVAILABILITY
// ============================================================

export async function getStaffAvailability(departmentId, weekStartDate) {
  console.log('getStaffAvailability called', departmentId, weekStartDate);
  const startStr = toLocalDateStr(weekStartDate);
  const endDate = new Date(weekStartDate);
  endDate.setDate(endDate.getDate() + 6);
  const endStr = toLocalDateStr(endDate);

  try {
    const { data: staffList, error: staffError } = await supabase
      .from('staff')
      .select('staff_id')
      .eq('department_id', departmentId);

    if (staffError) throw staffError;

    const staffIds = (staffList || []).map(s => s.staff_id);
    if (staffIds.length === 0) return { data: [], error: null };

    const { data, error } = await supabase
      .from('staff_availability')
      .select('*')
      .in('staff_id', staffIds)
      .gte('date', startStr)
      .lte('date', endStr)
      .order('date');

    console.log('Staff availability:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getStaffAvailability error:', err);
    return { data: [], error: err };
  }
}

// `available`: true = mark available, false = mark unavailable, null = clear
// back to the neutral "unset" state (removes the record entirely).
export async function toggleStaffAvailability(departmentId, staffId, date, available) {
  console.log('toggleStaffAvailability called', departmentId, staffId, date, available);
  const dateStr = toLocalDateStr(date);

  try {
    if (available === null) {
      const { error } = await supabase
        .from('staff_availability')
        .delete()
        .eq('staff_id', staffId)
        .eq('date', dateStr);

      console.log('Cleared availability result:', error);
      return { data: null, error };
    }

    // 'working': unavailable because they're working elsewhere (see
    // availabilityUtils.getAvailabilityState).
    const { data, error } = await supabase
      .from('staff_availability')
      .upsert([{
        department_id: departmentId,
        staff_id: staffId,
        date: dateStr,
        available: available === true,
        working_elsewhere: available === 'working',
      }], { onConflict: 'staff_id,date' })
      .select();

    console.log('Toggle availability result:', data, error);
    return { data, error };
  } catch (err) {
    console.error('toggleStaffAvailability error:', err);
    return { data: null, error: err };
  }
}

// Writes the same available/unavailable value across many dates in one
// round trip — used to "materialize" recurring rules (standing day off,
// fortnightly off-weeks, leave blocks) as ordinary availability records.
// `leaveTypeId` is optional and left out of the payload entirely by default
// — omitting a column from a Postgres upsert leaves it untouched on an
// existing row, so callers that don't care about leave type (standing days
// off, fortnightly pattern, weekdays/all-month bulk actions) never
// clobber whatever leave type a day already had. Pass it explicitly
// (including `null`, to clear it) when the caller does care.
// leaveHours: a leave block's hours a day towards FTE (leaveBlockHoursPerDay),
// or null for a day that counts as a usual shift.
export async function bulkSetStaffAvailability(departmentId, staffId, dates, available, leaveTypeId, leaveHours) {
  console.log('bulkSetStaffAvailability called', departmentId, staffId, dates.length, available, leaveTypeId);
  if (!dates.length) return { data: [], error: null };

  try {
    const rows = dates.map(date => ({
      department_id: departmentId,
      staff_id: staffId,
      date: toLocalDateStr(date),
      available,
      // A rule or leave block is a plain day off, not working elsewhere.
      working_elsewhere: false,
      ...(leaveTypeId !== undefined ? { leave_type_id: leaveTypeId } : {}),
      ...(leaveHours !== undefined ? { leave_hours: leaveHours } : {}),
    }));

    const { data, error } = await supabase
      .from('staff_availability')
      .upsert(rows, { onConflict: 'staff_id,date' })
      .select();

    return { data, error };
  } catch (err) {
    console.error('bulkSetStaffAvailability error:', err);
    return { data: null, error: err };
  }
}

// Unavailable because they're working elsewhere (e.g. GP, a different
// job): not leave, so any leave type or hours on those days are cleared.
export async function setStaffWorkingElsewhere(departmentId, staffId, dates) {
  if (!dates.length) return { data: [], error: null };
  const rows = dates.map(date => ({
    department_id: departmentId,
    staff_id: staffId,
    date: toLocalDateStr(date),
    available: false,
    working_elsewhere: true,
    leave_type_id: null,
    leave_hours: null,
  }));
  const { data, error } = await supabase.from('staff_availability').upsert(rows, { onConflict: 'staff_id,date' }).select();
  return { data, error };
}

// A person's leave days (unavailable with a leave type) from fromStr on,
// for Staff & Availability > Review leave.
export async function getStaffLeaveDays(staffId, fromStr) {
  const { data, error } = await supabase
    .from('staff_availability')
    .select('*')
    .eq('staff_id', staffId)
    .eq('available', false)
    .not('leave_type_id', 'is', null)
    .gte('date', fromStr)
    .order('date');
  return { data: data || [], error };
}

// Removes unavailable (false) records in a date range — used to undo
// recurring rules / leave blocks. Deliberately leaves explicit "available"
// (true) records alone, since those are the staff member's own confirmations.
export async function clearStaffUnavailabilityRange(staffId, startDate, endDate) {
  console.log('clearStaffUnavailabilityRange called', staffId, startDate, endDate);

  try {
    const startStr = toLocalDateStr(startDate);
    const endStr = toLocalDateStr(endDate);

    const { error } = await supabase
      .from('staff_availability')
      .delete()
      .eq('staff_id', staffId)
      .eq('available', false)
      .gte('date', startStr)
      .lte('date', endStr);

    return { error };
  } catch (err) {
    console.error('clearStaffUnavailabilityRange error:', err);
    return { error: err };
  }
}

// Returns staff for the department annotated with `availability_status`
// ('available' | 'unavailable' | 'unset') for the given date, plus `data`
// containing only the staff explicitly confirmed available — an unset day
// (no record) is not treated as available, since it hasn't been confirmed.
export async function getStaffAvailabilityForDate(departmentId, date) {
  console.log('getStaffAvailabilityForDate called', departmentId, date);
  const dateStr = toLocalDateStr(date);

  try {
    const [staffRes, availRes] = await Promise.all([
      supabase
        .from('staff')
        .select('*')
        .eq('department_id', departmentId)
        .order('name'),
      supabase
        .from('staff_availability')
        .select('staff_id, available')
        .eq('date', dateStr),
    ]);

    if (staffRes.error) throw staffRes.error;
    if (availRes.error) throw availRes.error;

    const statusByStaff = new Map();
    (availRes.data || []).forEach(r => {
      statusByStaff.set(r.staff_id, r.available ? 'available' : 'unavailable');
    });

    const allStaff = (staffRes.data || []).map(s => ({
      ...s,
      availability_status: statusByStaff.get(s.staff_id) || 'unset',
    }));

    const availableStaff = allStaff.filter(s => s.availability_status === 'available');

    console.log('Available staff for date:', availableStaff.length, 'of', allStaff.length);
    return { data: availableStaff, allStaff, error: null };
  } catch (err) {
    console.error('getStaffAvailabilityForDate error:', err);
    return { data: [], allStaff: [], error: err };
  }
}

// ============================================================
// STAFF FTE
// ============================================================

// Corrects a misspelled staff name in place — every staff_assignments/
// duty_assignments/theatre_activities row referencing this staff_id joins
// the live row, so this rewrites how already-past dates display it, same
// past-changes-too caveat as renaming a shift/location/activity.
export async function updateStaffName(staffId, name) {
  console.log('updateStaffName called', staffId, name);

  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ name })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Staff vs Officer vs Intern (see migrations/2026-08-22_staff_role_intern.sql)
// — decides whether App.js offers the officer roster view at all. Only
// ever set at invite time until now; this lets it be changed afterwards
// too, e.g. promoting someone to officer once they're already linked.
export async function updateStaffRole(staffId, role) {
  console.log('updateStaffRole called', staffId, role);

  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ role })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Routed through the update-staff-email Edge Function (not a direct table
// update) so an edit here also updates auth.users.email/profiles.email when
// this staff member has a linked login — otherwise their login email
// silently drifts from what's shown here and every future login fails with
// "Incorrect email or password". See
// supabase/functions/update-staff-email/index.ts.
export async function updateStaffEmail(staffId, email) {
  console.log('updateStaffEmail called', staffId, email);

  try {
    const { data, error } = await supabase.functions.invoke('update-staff-email', {
      body: { staffId, email },
    });

    if (error) throw error;
    if (data?.error) throw new Error(data.error);

    return { data: data?.data ?? data, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function updateStaffPhone(staffId, phone) {
  console.log('updateStaffPhone called', staffId, phone);

  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ phone: phone || null })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function updateStaffCoffeeOrder(staffId, coffeeOrder) {
  console.log('updateStaffCoffeeOrder called', staffId, coffeeOrder);

  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ coffee_order: coffeeOrder || null })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// See migrations/2026-09-09_coffee_order_day_adjustments.sql — day-scoped
// (department_id + date) adjustments to the Coffee Orders modal's normally
// roster-computed list: staff removed from today's order, and "extras" for
// people not on the roster (locums, visiting surgeons). Any department
// member can read/add/remove; nothing here carries over to the next day.
export async function getCoffeeOrderAdjustments(departmentId, date) {
  const dateStr = toLocalDateStr(date);

  try {
    const [removedRes, extrasRes] = await Promise.all([
      supabase.from('coffee_order_removed_staff').select('staff_id').eq('department_id', departmentId).eq('date', dateStr),
      supabase.from('coffee_order_extras').select('*').eq('department_id', departmentId).eq('date', dateStr).order('created_at'),
    ]);
    if (removedRes.error) throw removedRes.error;
    if (extrasRes.error) throw extrasRes.error;

    return {
      data: {
        removedStaffIds: removedRes.data.map(r => r.staff_id),
        extras: extrasRes.data,
      },
      error: null,
    };
  } catch (err) {
    console.error('getCoffeeOrderAdjustments error:', err);
    return { data: { removedStaffIds: [], extras: [] }, error: err };
  }
}

// The department's active staff, for the name dropdown in the Coffee
// popup's "Add a coffee for today" form: only what that form needs (name,
// rank and saved coffee order), not whole staff rows.
export async function getCoffeeStaffChoices(departmentId) {
  try {
    const { data, error } = await supabase
      .from('staff')
      .select('staff_id, name, rank, coffee_order, active')
      .eq('department_id', departmentId)
      .eq('active', true)
      .order('name');
    return { data: data || [], error };
  } catch (err) {
    console.error('getCoffeeStaffChoices error:', err);
    return { data: [], error: err };
  }
}

// Visitors (visiting surgeons, dentists) on the Planner's cards for one day,
// with their card's hours — the Coffee flag counts the ones working a session
// that needs coffee.
export async function getVisitorsForDate(departmentId, date) {
  const dateStr = toLocalDateStr(date);

  try {
    const { data, error } = await supabase
      .from('theatre_activity_visitors')
      .select('name, theatre_activities!inner(date, start_time, end_time)')
      .eq('department_id', departmentId)
      .eq('theatre_activities.date', dateStr);
    if (error) throw error;
    const visitors = (data || []).map(v => ({
      name: v.name,
      start_time: v.theatre_activities?.start_time,
      end_time: v.theatre_activities?.end_time,
    }));
    return { data: visitors, error: null };
  } catch (err) {
    console.error('getVisitorsForDate error:', err);
    return { data: [], error: err };
  }
}

export async function removeCoffeeOrderStaff(departmentId, date, staffId, removedBy) {
  const dateStr = toLocalDateStr(date);

  try {
    const { error } = await supabase
      .from('coffee_order_removed_staff')
      .upsert(
        { department_id: departmentId, date: dateStr, staff_id: staffId, removed_by: removedBy },
        { onConflict: 'department_id,date,staff_id' }
      );
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function restoreCoffeeOrderStaff(departmentId, date, staffId) {
  const dateStr = toLocalDateStr(date);

  try {
    const { error } = await supabase
      .from('coffee_order_removed_staff')
      .delete()
      .eq('department_id', departmentId)
      .eq('date', dateStr)
      .eq('staff_id', staffId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function addCoffeeOrderExtra(departmentId, date, { coffeeType, milkType, extraShot, quantity, label, addedBy }) {
  const dateStr = toLocalDateStr(date);

  try {
    const { data, error } = await supabase
      .from('coffee_order_extras')
      .insert([{ department_id: departmentId, date: dateStr, coffee_type: coffeeType, milk_type: milkType, extra_shot: !!extraShot, quantity, label: label || null, added_by: addedBy }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function removeCoffeeOrderExtra(extraId) {
  try {
    const { error } = await supabase.from('coffee_order_extras').delete().eq('extra_id', extraId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Someone has texted today's order to the coffee place: the coffee-order
// Edge Function stops sending "Coffee order update" emails. See
// migrations/2026-11-01c_coffee_order_texted.sql.
export async function markCoffeeOrderTexted(departmentId, date) {
  try {
    const { error } = await supabase.rpc('mark_coffee_order_texted', { p_department_id: departmentId, p_date: toLocalDateStr(date) });
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function updateStaffFTE(staffId, fte) {
  console.log('updateStaffFTE called', staffId, fte);

  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ fte })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Rank (consultant/fellow/advanced_trainee/basic_trainee/intern — see
// migrations/2026-08-22_staff_rank_intern.sql) was previously only ever
// set once, at invite time. This lets an officer correct it afterwards —
// it drives consultant/registrar-role derivation and the ranked-options
// dropdowns everywhere a staff member gets assigned, so a wrong rank
// (e.g. an Intern showing as a Registrar) had no fix short of the database.
export async function updateStaffRank(staffId, rank) {
  console.log('updateStaffRank called', staffId, rank);

  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ rank })
      .eq('staff_id', staffId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// ============================================================
// STAFF RANKS (per-department rank list)
// ============================================================
// Built on rank_supervision_rules (department_id, rank, requires_supervision,
// max_per_consultant, can_share_supervisor — pre-existing, used by the
// validate_supervision DB function) rather than a new table — see
// migrations/2026-08-31_staff_ranks.sql. staff.rank stays free text,
// validated against this table by a composite FK on (department_id, rank);
// renaming a row here cascades to every staff member holding it (ON UPDATE
// CASCADE), deleting one is blocked by the DB while anyone still holds it.
//
// max_per_consultant/can_share_supervisor aren't exposed in the Ranks
// Settings UI (only requires_supervision and ordering are) — a new rank
// gets conservative defaults (1, no sharing) and can be tuned further via
// SQL if finer supervision-capacity control is needed later.

export async function getStaffRanks(departmentId) {
  try {
    const { data, error } = await supabase
      .from('rank_supervision_rules')
      .select('*')
      .eq('department_id', departmentId)
      .order('sort_order');

    return { data: data || [], error };
  } catch (err) {
    console.error('getStaffRanks error:', err);
    return { data: [], error: err };
  }
}

export async function createStaffRank(departmentId, name, requiresSupervision) {
  try {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Rank name is required');

    const { data: existing, error: existingError } = await supabase
      .from('rank_supervision_rules')
      .select('sort_order')
      .eq('department_id', departmentId)
      .order('sort_order', { ascending: false })
      .limit(1);
    if (existingError) throw existingError;

    const nextSortOrder = existing.length > 0 ? existing[0].sort_order + 1 : 0;

    const { data, error } = await supabase
      .from('rank_supervision_rules')
      .insert([{
        department_id: departmentId,
        rank: trimmed,
        sort_order: nextSortOrder,
        requires_supervision: !!requiresSupervision,
        max_per_consultant: requiresSupervision ? 1 : null,
        can_share_supervisor: false,
      }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Renaming cascades to every staff.rank holding the old name — see the
// composite FK's ON UPDATE CASCADE in migrations/2026-08-31_staff_ranks.sql.
export async function renameStaffRank(ruleId, name) {
  try {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Rank name is required');

    const { data, error } = await supabase
      .from('rank_supervision_rules')
      .update({ rank: trimmed })
      .eq('rule_id', ruleId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function setStaffRankSupervision(ruleId, requiresSupervision) {
  try {
    const { data, error } = await supabase
      .from('rank_supervision_rules')
      .update({ requires_supervision: !!requiresSupervision })
      .eq('rule_id', ruleId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Advanced trainees: a rank ticked here can pick up senior shifts offered
// for volunteering (consultant offers, SMO-graded cards) while still
// requiring supervision for normal rostering — see canCoverSenior in
// offerEligibility.js and migrations/2026-10-20_offer_notifications.sql.
export async function setStaffRankCanCoverSenior(ruleId, canCoverSenior) {
  try {
    const { data, error } = await supabase
      .from('rank_supervision_rules')
      .update({ can_cover_senior: !!canCoverSenior })
      .eq('rule_id', ruleId)
      .select();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Persists a full reordering — orderedRuleIds is every rule_id for this
// department in its new display order.
export async function reorderStaffRanks(orderedRuleIds) {
  try {
    await Promise.all(orderedRuleIds.map((ruleId, index) =>
      supabase.from('rank_supervision_rules').update({ sort_order: index }).eq('rule_id', ruleId)
    ));
    return { error: null };
  } catch (err) {
    return { error: err };
  }
}

// Blocked by the DB (staff.rank's composite FK has no ON DELETE CASCADE)
// while any staff member still holds this rank — surfaced here as a plain
// message rather than a raw Postgres foreign-key-violation error.
export async function deleteStaffRank(ruleId) {
  try {
    const { error } = await supabase
      .from('rank_supervision_rules')
      .delete()
      .eq('rule_id', ruleId);

    if (error) {
      if (error.code === '23503') {
        return { error: new Error('This rank is still assigned to at least one staff member — reassign them first.') };
      }
      throw error;
    }
    return { error: null };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// CASE MIX / ACTIVITY EXPOSURE
// ============================================================

// Shared 12-month rolling lookup: staff assignments joined to the activity
// they were worked against (staff_assignments has no activity_id of its own —
// it comes from the booking's own card, theatre_activity_id; see cardActivity.js).
async function getCaseMixRawData(departmentId, asOfDate) {
  const endDate = asOfDate ? new Date(asOfDate) : new Date();
  const endStr = toLocalDateStr(endDate);
  const startDate = new Date(endDate);
  startDate.setFullYear(startDate.getFullYear() - 1);
  const startStr = toLocalDateStr(startDate);

  const [staffRes, activitiesRes, assignmentsRes, theatreRes, placesRes] = await Promise.all([
    supabase
      .from('staff')
      .select('*')
      .eq('department_id', departmentId)
      .eq('active', true)
      .order('name'),
    supabase
      .from('activity_types')
      .select('activity_id, name, required_advanced_skills')
      .eq('department_id', departmentId)
      .order('name'),
    supabase
      .from('staff_assignments')
      .select('staff_id, date, location_id, shift_id, leave_code, place_id, on_call, theatre_activity_id')
      .eq('department_id', departmentId)
      .gte('date', startStr)
      .lte('date', endStr),
    supabase
      .from('theatre_activities')
      .select('theatre_activity_id, date, location_id, activity_id')
      .eq('department_id', departmentId)
      .gte('date', startStr)
      .lte('date', endStr),
    // Optional (departments before the Planner): which places need a skill.
    supabase.from('job_places').select('place_id, required_advanced_skills').eq('department_id', departmentId),
  ]);

  if (staffRes.error) throw staffRes.error;
  if (activitiesRes.error) throw activitiesRes.error;
  if (assignmentsRes.error) throw assignmentsRes.error;
  if (theatreRes.error) throw theatreRes.error;

  // By the booking's own card, not date + location: a location can hold
  // two cards with different activities on one day, and matching on the
  // place credited everyone there with whichever card was read last.
  const activityOf = makeCardActivityLookup(theatreRes.data);

  const totalShiftsByStaff = new Map();
  const weekendShiftsByStaff = new Map();
  const statsByStaffActivity = new Map(); // `${staff_id}|${activity_id}` -> { count, lastDate }
  // The same, for fairness: a booking in a place that needs a skill counts
  // under its own key (fairness.js exposureKey, imported as fairnessKey), so an ED AST's AST-place
  // shifts aren't mixed with the ED everyone does.
  const fairStatsByStaffActivity = new Map();
  const placeById = new Map((placesRes.data || []).map(p => [p.place_id, p]));
  const bump = (map, key, date) => {
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      if (date > existing.lastDate) existing.lastDate = date;
    } else {
      map.set(key, { count: 1, lastDate: date });
    }
  };

  // One shift is sometimes several rows — spanning two session cards, or
  // covering two locations at once (Ward 1 + Ward 2). The total counts it
  // once; exposure counts it once per activity it involved.
  const countedShifts = new Set();
  const countedExposure = new Set();
  (assignmentsRes.data || []).forEach(a => {
    // On call isn't a rostered shift: it's counted on its own (duty
    // assignments), and left out here so a specialty's share of shifts
    // (fairness.js) is of the day work only.
    if (a.on_call) return;
    const shiftKey = assignmentShiftKey(a, { ignoreLocation: true });
    if (!countedShifts.has(shiftKey)) {
      countedShifts.add(shiftKey);
      totalShiftsByStaff.set(a.staff_id, (totalShiftsByStaff.get(a.staff_id) || 0) + 1);
      if (isWeekendDate(a.date)) weekendShiftsByStaff.set(a.staff_id, (weekendShiftsByStaff.get(a.staff_id) || 0) + 1);
    }

    const activityId = activityOf(a);
    if (!activityId) return;
    const exposureKey = `${shiftKey}|${activityId}`;
    if (countedExposure.has(exposureKey)) return;
    countedExposure.add(exposureKey);

    bump(statsByStaffActivity, `${a.staff_id}|${activityId}`, a.date);
    bump(fairStatsByStaffActivity, `${a.staff_id}|${fairnessKey(activityId, placeById.get(a.place_id))}`, a.date);
  });

  return {
    staffList: staffRes.data || [],
    activityList: activitiesRes.data || [],
    totalShiftsByStaff,
    weekendShiftsByStaff,
    statsByStaffActivity,
    fairStatsByStaffActivity,
  };
}

function isWeekendDate(dateStr) {
  const day = new Date(`${dateStr}T00:00:00`).getDay();
  return day === 0 || day === 6;
}

// Everything buildFairness (fairness.js) needs, as of a date: the case-mix
// history plus which jobs need which skills, and on-call counts per type.
// The Day view asks once per activity and once for on call on the same
// date, so share one load for a few seconds.
const fairnessInputsCache = new Map(); // `${dept}|${date}` -> { at, promise }
function getFairnessInputs(departmentId, asOfDate) {
  const key = `${departmentId}|${toLocalDateStr(asOfDate ? new Date(asOfDate) : new Date())}`;
  const hit = fairnessInputsCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 1000) return hit.promise;
  const promise = loadFairnessInputs(departmentId, asOfDate);
  fairnessInputsCache.set(key, { at: Date.now(), promise });
  promise.catch(() => fairnessInputsCache.delete(key));
  return promise;
}

async function loadFairnessInputs(departmentId, asOfDate) {
  const endDate = asOfDate ? new Date(asOfDate) : new Date();
  const startDate = new Date(endDate);
  startDate.setFullYear(startDate.getFullYear() - 1);
  const [raw, jobsRes, placesRes, dutyTypesRes, dutyRes, skillsRes] = await Promise.all([
    getCaseMixRawData(departmentId, endDate),
    supabase.from('job_types').select('job_type_id, activity_id').eq('department_id', departmentId),
    supabase.from('job_places').select('job_type_id, kind, required_advanced_skills').eq('department_id', departmentId),
    supabase.from('duty_types').select('key, label, required_advanced_skills')
      .eq('department_id', departmentId).eq('counts_as_on_call', true).eq('active', true),
    supabase.from('duty_assignments').select('staff_id, date, duty_type')
      .eq('department_id', departmentId)
      .gte('date', toLocalDateStr(startDate))
      .lte('date', toLocalDateStr(endDate)),
    supabase.from('advanced_skills').select('advanced_skill_id, specialty_activity_ids').eq('department_id', departmentId),
  ]);
  // Jobs and places are optional (departments before the Planner), and
  // so are specialty activities (before 2026-11-09_open_specialty_activities.sql).
  for (const res of [dutyTypesRes, dutyRes]) if (res.error) throw res.error;
  const dutyTypes = dutyTypesRes.data || [];
  const onCallKeys = new Set(dutyTypes.map(d => d.key));
  const dutyCounts = new Map();
  for (const d of dutyRes.data || []) {
    if (!onCallKeys.has(d.duty_type)) continue;
    const key = `${d.staff_id}|${d.duty_type}`;
    dutyCounts.set(key, (dutyCounts.get(key) || 0) + 1);
  }
  return {
    // Officers who aren't clinical are never rostered (staff.non_clinical).
    staff: raw.staffList.filter(s => !s.non_clinical),
    totalShiftsByStaff: raw.totalShiftsByStaff,
    weekendShiftsByStaff: raw.weekendShiftsByStaff,
    statsByStaffActivity: raw.fairStatsByStaffActivity,
    activitySkills: activitySkillMap(raw.activityList, jobsRes.data || [], placesRes.data || []),
    dutyTypes,
    dutyCounts,
    specialtyActivities: new Map((skillsRes.error ? [] : skillsRes.data || [])
      .filter(s => s.specialty_activity_ids?.length)
      .map(s => [s.advanced_skill_id, s.specialty_activity_ids])),
  };
}

// The Planner's "best job for this person" numbers: the fairness inputs
// (fairness.js) as of today.
export async function getExposureStats(departmentId) {
  try {
    return { data: await getFairnessInputs(departmentId, new Date()), error: null };
  } catch (err) {
    console.error('getExposureStats error:', err);
    return { data: null, error: err };
  }
}

function computeExposureRate(timesWorked, totalShifts) {
  if (!totalShifts) return 0;
  return Math.round((timesWorked / totalShifts) * 1000) / 10; // 1 decimal place
}

export async function getCaseMixReport(departmentId) {
  console.log('getCaseMixReport called', departmentId);

  try {
    const { staffList, activityList, totalShiftsByStaff, statsByStaffActivity } =
      await getCaseMixRawData(departmentId, new Date());

    const report = [];
    staffList.forEach(staff => {
      const totalShifts = totalShiftsByStaff.get(staff.staff_id) || 0;
      activityList.forEach(activity => {
        const stats = statsByStaffActivity.get(`${staff.staff_id}|${activity.activity_id}`);
        const timesWorked = stats ? stats.count : 0;

        report.push({
          staff_id: staff.staff_id,
          staff_name: staff.name,
          activity_id: activity.activity_id,
          activity_name: activity.name,
          exposure_rate: computeExposureRate(timesWorked, totalShifts),
          last_worked_date: stats ? stats.lastDate : null,
        });
      });
    });

    console.log('Case mix report rows:', report.length);
    return { data: report, error: null };
  } catch (err) {
    console.error('getCaseMixReport error:', err);
    return { data: [], error: err };
  }
}

// When this department's staff work at another Rstar site (same login,
// another department): the site and hours only, as booking rows the
// Planner's clash and 10-hour rest checks can read (other_site_bookings,
// migrations/2026-11-21_multi_site.sql). Empty for a non-officer.
export async function getOtherSiteBookings(departmentId, fromStr, toStr) {
  const { data, error } = await supabase.rpc('other_site_bookings', { p_department_id: departmentId, p_from: fromStr, p_to: toStr });
  if (error) return { data: [], error };
  return {
    data: (data || []).map(r => ({
      staff_id: r.staff_id, date: r.date, on_call: false, leave_code: null, theatre_activity_id: null,
      shifts: { start_time: r.start_time, end_time: r.end_time }, otherSite: r.site_name,
    })),
    error: null,
  };
}

// Everyone's bookings from fromStr to toStr, with shift times, for the FTE
// cap (fteFortnight.js hoursBooked).
// includeLeave: leave recorded as availability (unavailable with a leave
// type: the Planner's Leave box, imports, leave requests) comes back too,
// as leave rows ({ leave_code, no shift }), so it counts towards FTE like
// leave on a booking (fteFortnight.js hoursBooked, once a day).
export async function getDaysBooked(departmentId, fromStr, toStr, { includeLeave = false } = {}) {
  try {
    const [booked, leave, types] = await Promise.all([
      supabase.from('staff_assignments')
        .select('staff_id, date, shift_id, on_call, leave_code, shifts(start_time, end_time)')
        .eq('department_id', departmentId).gte('date', fromStr).lte('date', toStr),
      includeLeave
        ? supabase.from('staff_availability')
          .select('*, staff!inner(department_id)')
          .eq('staff.department_id', departmentId).eq('available', false).not('leave_type_id', 'is', null)
          .gte('date', fromStr).lte('date', toStr)
        : Promise.resolve({ data: [] }),
      includeLeave ? supabase.from('leave_types').select('leave_type_id, code').eq('department_id', departmentId) : Promise.resolve({ data: [] }),
    ]);
    if (booked.error) throw booked.error;
    if (leave.error) throw leave.error;
    const codeOf = new Map((types.data || []).map(t => [t.leave_type_id, t.code]));
    const leaveRows = (leave.data || []).map(l => ({
      staff_id: l.staff_id, date: l.date, shift_id: null, on_call: false, leave_code: codeOf.get(l.leave_type_id) || 'Leave', shifts: null, leave_hours: l.leave_hours ?? null,
    }));
    return { data: [...(booked.data || []), ...leaveRows], error: null };
  } catch (err) {
    console.error('getDaysBooked error:', err);
    return { data: null, error: err };
  }
}

// Visitors on cards from fromStr to toStr with the card's date and hours,
// for the FTE totals (fteAllocation.js): [{ date, role, start_time,
// end_time }]. role is 'consultant' / 'registrar' for a district doctor DR
// App booked on, NULL for a visitor in a place of their own.
export async function getVisitorHours(departmentId, fromStr, toStr) {
  try {
    const { data, error } = await supabase
      .from('theatre_activity_visitors')
      .select('role, theatre_activities!inner(date, start_time, end_time)')
      .eq('department_id', departmentId)
      .gte('theatre_activities.date', fromStr)
      .lte('theatre_activities.date', toStr);
    if (error) throw error;
    return {
      data: (data || []).map(v => ({ role: v.role, date: v.theatre_activities?.date, start_time: v.theatre_activities?.start_time, end_time: v.theatre_activities?.end_time })),
      error: null,
    };
  } catch (err) {
    console.error('getVisitorHours error:', err);
    return { data: [], error: err };
  }
}

// The Day view's on-call pickers: dutyKey -> staffId -> rank score
// (dutyRankScore: a specialist type among the people who can do it; a
// common one on what's left of their share of all on call). Lower = more due.
export async function getDutyFairness(departmentId, date) {
  try {
    const inputs = await getFairnessInputs(departmentId, date);
    const fairness = buildFairness(inputs);
    const scores = new Map(inputs.dutyTypes.map(dt => [dt.key,
      new Map(inputs.staff.map(st => [st.staff_id, dutyRankScore(fairness, st.staff_id, dt.key)]))]));
    return { data: scores, error: null };
  } catch (err) {
    console.error('getDutyFairness error:', err);
    return { data: new Map(), error: err };
  }
}

// The Day view's pickers: staff for one activity on `date`, the fairest
// pick first (fairness.js). On a weekend, whoever is furthest behind on
// weekends comes first, then by the job. A job only one person can do is
// theirs, so they lead. Each row carries fair_score (and weekend_score on a
// weekend) and exposure_rate for the label.
export async function getSortedStaffForActivity(departmentId, activityId, date) {
  try {
    const inputs = await getFairnessInputs(departmentId, date);
    const fairness = buildFairness(inputs);
    const weekend = isWeekendDate(toLocalDateStr(new Date(date)));
    const enriched = inputs.staff.map(staff => {
      const totalShifts = inputs.totalShiftsByStaff.get(staff.staff_id) || 0;
      const stats = inputs.statsByStaffActivity.get(`${staff.staff_id}|${activityId}`);
      return {
        ...staff,
        exposure_rate: computeExposureRate(stats ? stats.count : 0, totalShifts),
        last_worked_date: stats ? stats.lastDate : null,
        solo: fairness.soloOwner.get(activityId) === staff.staff_id,
        fair_score: fairness.activityScore(staff.staff_id, activityId),
        weekend_score: weekend ? fairness.weekendScore(staff.staff_id) : null,
      };
    });
    const key = (s) => (s.solo ? -1 : s.fair_score ?? Infinity);
    enriched.sort((a, b) =>
      (isCasual(a) - isCasual(b)) // casuals and locums after regular staff
      || (weekend ? a.weekend_score - b.weekend_score : 0)
      || key(a) - key(b)
      || (a.last_worked_date || '0000-00-00').localeCompare(b.last_worked_date || '0000-00-00'));
    return { data: enriched, error: null };
  } catch (err) {
    console.error('getSortedStaffForActivity error:', err);
    return { data: [], error: err };
  }
}

// ============================================================
// ON-CALL / WEEKEND FAIRNESS
// ============================================================

// For each staff member (12-month rolling window), how many weekend shifts
// and on-call duties they've done, compared to their "fair share" — their
// FTE as a fraction of total department FTE. Lets an officer see if one
// person is carrying more nights/weekends than their FTE would suggest.
export async function getFairnessReport(departmentId) {
  try {
    const inputs = await getFairnessInputs(departmentId, new Date());
    const fairness = buildFairness(inputs);
    const report = inputs.staff.map(staff => {
      const id = staff.staff_id;
      return {
        staff_id: id,
        staff_name: staff.name,
        fte: staff.fte ?? DEFAULT_FTE,
        effective_fte: fairness.effectiveFte(id),
        ast_time: fairness.astTime(id),
        total_shifts: inputs.totalShiftsByStaff.get(id) || 0,
        weekend_shifts: inputs.weekendShiftsByStaff.get(id) || 0,
        weekend_fairness_ratio: fairness.weekendScore(id),
        oncall_shifts: inputs.dutyTypes.reduce((n, dt) => n + (inputs.dutyCounts.get(`${id}|${dt.key}`) || 0), 0),
        oncall_fairness_ratio: fairness.onCallScore(id),
        // Per on-call type: { count, ratio } (ratio null = can't do it, or theirs alone).
        by_duty: Object.fromEntries(inputs.dutyTypes.map(dt => [dt.key, {
          count: inputs.dutyCounts.get(`${id}|${dt.key}`) || 0,
          ratio: fairness.dutyScore(id, dt.key),
        }])),
      };
    });
    // The benchmark specialty by name, for the report's note.
    let astBenchmark = null;
    if (fairness.astBenchmark) {
      const { data: skill } = await supabase.from('advanced_skills').select('name')
        .eq('advanced_skill_id', fairness.astBenchmark.skill).maybeSingle();
      astBenchmark = { ...fairness.astBenchmark, name: skill?.name || 'another specialty' };
    }
    return { data: report, dutyTypes: inputs.dutyTypes, astBenchmark, error: null };
  } catch (err) {
    console.error('getFairnessReport error:', err);
    return { data: [], dutyTypes: [], astBenchmark: null, error: err };
  }
}

// Raw data for edRuleChecks.js's checkEdRuleViolations — every clinical
// assignment in the range, joined with just enough to reconstruct each
// one's shift-code letter/time (location name, shift start_time), plus
// every staff member's rank (checkPersonViolations needs it for the TS4/
// Locums-specific rules). Deliberately unfiltered by staff_id — the rule
// checks work across the whole department at once.
export async function getEdRuleCheckData(departmentId, startDateStr, endDateStr) {
  try {
    const [assignRes, staffRes] = await Promise.all([
      supabase
        .from('staff_assignments')
        .select('staff_id, date, locations(name), shifts(start_time)')
        .eq('department_id', departmentId)
        .gte('date', startDateStr)
        .lte('date', endDateStr),
      supabase
        .from('staff')
        .select('staff_id, name, rank')
        .eq('department_id', departmentId),
    ]);
    if (assignRes.error) throw assignRes.error;
    if (staffRes.error) throw staffRes.error;

    return { data: { assignments: assignRes.data || [], staff: staffRes.data || [] }, error: null };
  } catch (err) {
    console.error('getEdRuleCheckData error:', err);
    return { data: null, error: err };
  }
}

// "Accepting" a rule violation (see migrations/2026-09-01_rule_violation_
// dismissals.sql) — some violations are a deliberate, reviewed exception
// rather than a mistake, and re-running the check shouldn't keep
// resurfacing the same one. staffId is null for a staffing-level (day-
// wide) violation. Returns a Set of "staffId|violationKey" strings
// (staffId as the literal string 'null' for staffing-level ones, since a
// real staff_id string never collides with that) for cheap lookup —
// RuleViolationsReport.jsx filters against this before rendering.
export async function getRuleViolationDismissals(departmentId) {
  try {
    const { data, error } = await supabase
      .from('rule_violation_dismissals')
      .select('staff_id, violation_key')
      .eq('department_id', departmentId);
    if (error) throw error;

    return { data: new Set((data || []).map(d => `${d.staff_id || 'null'}|${d.violation_key}`)), error: null };
  } catch (err) {
    console.error('getRuleViolationDismissals error:', err);
    return { data: new Set(), error: err };
  }
}

export async function dismissRuleViolation(departmentId, staffId, violationKey) {
  try {
    const { error } = await supabase
      .from('rule_violation_dismissals')
      .insert([{ department_id: departmentId, staff_id: staffId || null, violation_key: violationKey }]);
    return { error };
  } catch (err) {
    console.error('dismissRuleViolation error:', err);
    return { error: err };
  }
}

// ============================================================
// FATIGUE / SHIFT-SEQUENCING CONSTRAINTS
// ============================================================

const NIGHT_LOOKBACK_DAYS = 7; // far enough back to find the last night shift before a cooldown check

// For a date being rostered, works out per-staff fatigue constraints based
// on what they worked the days before. Both of the first two only count a
// genuine in-person night shift (on_call = false) — an on_call night is
// deliberately excluded, so a routine Day / Night on-call / Day / Night
// on-call rotation isn't treated as fatiguing the same way back-to-back
// in-person nights are:
//  - postNightRestStaffIds: worked an in-person Night-session shift the
//    day before — rest day, blocked from (overridable) assignment and
//    excluded outright from on-call duty options on `date`.
//  - nightCooldownStaffIds: two days out from their last in-person night
//    shift — the mandatory rest day has passed, but they still can't go
//    back onto a Day shift for one more day (Night shifts are unaffected).
//  - fatigueRiskStaffIds: was on a duty type marked counts_as_on_call
//    overnight the day before — not blocked, just flagged as a fatigue
//    risk when assigned.
export async function getStaffFatigueStatus(departmentId, date) {
  console.log('getStaffFatigueStatus called', departmentId, date);

  const empty = { postNightRestStaffIds: new Set(), nightCooldownStaffIds: new Set(), fatigueRiskStaffIds: new Set() };

  try {
    const dateStr = toLocalDateStr(date);
    const lookbackStart = new Date(date);
    lookbackStart.setDate(lookbackStart.getDate() - NIGHT_LOOKBACK_DAYS);
    const lookbackStartStr = toLocalDateStr(lookbackStart);
    const yesterday = new Date(date);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = toLocalDateStr(yesterday);

    const [assignmentsRes, dutyRes, dutyTypesRes] = await Promise.all([
      supabase
        .from('staff_assignments')
        .select('staff_id, date, on_call, shifts(session)')
        .eq('department_id', departmentId)
        .gte('date', lookbackStartStr)
        .lt('date', dateStr),
      supabase
        .from('duty_assignments')
        .select('staff_id, duty_type')
        .eq('department_id', departmentId)
        .eq('date', yesterdayStr),
      supabase
        .from('duty_types')
        .select('key')
        .eq('department_id', departmentId)
        .eq('counts_as_on_call', true),
    ]);

    if (assignmentsRes.error) throw assignmentsRes.error;
    if (dutyRes.error) throw dutyRes.error;
    if (dutyTypesRes.error) throw dutyTypesRes.error;

    // on_call rows are deliberately excluded here — being reachable
    // overnight but not physically present isn't the same fatigue load as
    // an in-person night shift, so it shouldn't trigger the mandatory
    // rest day / day-shift cooldown below (this previously blocked, or
    // silently excluded from the on-call dropdown, a routine Day / Night
    // on-call / Day / Night on-call rotation). A genuine back-to-back
    // in-person night shift (on_call = false) still counts.
    const lastNightDateByStaff = new Map();
    (assignmentsRes.data || []).forEach(a => {
      if (a.shifts?.session !== 'night' || a.on_call) return;
      const existing = lastNightDateByStaff.get(a.staff_id);
      if (!existing || a.date > existing) {
        lastNightDateByStaff.set(a.staff_id, a.date);
      }
    });

    const postNightRestStaffIds = new Set();
    const nightCooldownStaffIds = new Set();
    lastNightDateByStaff.forEach((lastNightStr, staffId) => {
      const daysSince = Math.round((date - new Date(`${lastNightStr}T00:00:00`)) / (1000 * 60 * 60 * 24));
      if (daysSince === 1) postNightRestStaffIds.add(staffId);
      else if (daysSince === 2) nightCooldownStaffIds.add(staffId);
    });

    const onCallKeys = new Set((dutyTypesRes.data || []).map(d => d.key));
    const fatigueRiskStaffIds = new Set(
      (dutyRes.data || [])
        .filter(d => onCallKeys.has(d.duty_type))
        .map(d => d.staff_id)
    );

    return { data: { postNightRestStaffIds, nightCooldownStaffIds, fatigueRiskStaffIds }, error: null };
  } catch (err) {
    console.error('getStaffFatigueStatus error:', err);
    return { data: empty, error: err };
  }
}

// ============================================================
// WEEK TEMPLATES — see migrations/2026-08-25_week_templates.sql. A
// department-configured "what has to happen every week" skeleton
// (locations + activities per day-of-week, no staff), set up in Settings
// and applied to a specific Monday-start week from the Calendar. Applying
// creates the real (empty) theatre_activities cards for that week — see
// applyWeekTemplate — so Day view, Volunteer/Variation opportunities and
// Fortnight all just work against them like any other card.
// ============================================================

export async function getWeekTemplates(departmentId) {
  console.log('getWeekTemplates called', departmentId);

  try {
    const { data, error } = await supabase
      .from('week_templates')
      .select('*')
      .eq('department_id', departmentId)
      .order('name');

    return { data: data || [], error };
  } catch (err) {
    console.error('getWeekTemplates error:', err);
    return { data: [], error: err };
  }
}

export async function createWeekTemplate(departmentId, name) {
  console.log('createWeekTemplate called', departmentId, name);

  try {
    const { data, error } = await supabase
      .from('week_templates')
      .insert([{ department_id: departmentId, name: name.trim() }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Entries cascade-delete with the template (ON DELETE CASCADE) — no
// separate cleanup needed. Any theatre_activities cards a past application
// of this template already created are untouched — deleting a template
// doesn't retroactively unstaff/remove real roster data.
export async function deleteWeekTemplate(weekTemplateId) {
  console.log('deleteWeekTemplate called', weekTemplateId);

  try {
    const { error } = await supabase
      .from('week_templates')
      .delete()
      .eq('week_template_id', weekTemplateId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function getWeekTemplateEntries(weekTemplateId) {
  console.log('getWeekTemplateEntries called', weekTemplateId);

  try {
    const { data, error } = await supabase
      .from('week_template_entries')
      .select('*')
      .eq('week_template_id', weekTemplateId)
      .order('day_of_week');

    return { data: data || [], error };
  } catch (err) {
    console.error('getWeekTemplateEntries error:', err);
    return { data: [], error: err };
  }
}

export async function createWeekTemplateEntry(weekTemplateId, dayOfWeek, locationId, activityId, startTime, endTime, session) {
  console.log('createWeekTemplateEntry called', { weekTemplateId, dayOfWeek, locationId, activityId, startTime, endTime, session });

  try {
    const { data, error } = await supabase
      .from('week_template_entries')
      .insert([{
        week_template_id: weekTemplateId,
        day_of_week: dayOfWeek,
        location_id: locationId,
        activity_id: activityId,
        start_time: startTime,
        end_time: endTime,
        session: session || null,
      }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function deleteWeekTemplateEntry(weekTemplateEntryId) {
  console.log('deleteWeekTemplateEntry called', weekTemplateEntryId);

  try {
    const { error } = await supabase
      .from('week_template_entries')
      .delete()
      .eq('week_template_entry_id', weekTemplateEntryId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Which template (if any) is applied to each Monday-start week in range —
// the Calendar's own display, and what getAllocationStatusForRange checks
// against to decide whether a day's required set is the template's or just
// whatever cards exist.
export async function getWeekTemplateApplicationsForRange(departmentId, startWeekStr, endWeekStr) {
  console.log('getWeekTemplateApplicationsForRange called', departmentId, startWeekStr, endWeekStr);

  try {
    const { data, error } = await supabase
      .from('week_template_applications')
      .select('*, week_templates(name)')
      .eq('department_id', departmentId)
      .gte('week_start_date', startWeekStr)
      .lte('week_start_date', endWeekStr);

    return { data: data || [], error };
  } catch (err) {
    console.error('getWeekTemplateApplicationsForRange error:', err);
    return { data: [], error: err };
  }
}

// Creates the real (empty) theatre_activities card for every entry in the
// template, across the 7 dates of weekStartDate's week — skipping any date/
// location/activity combination that already has a card (so applying
// doesn't duplicate or disturb an already-staffed slot), then records the
// application so the Calendar/allocation-status can see it. shift_id is
// NOT NULL on theatre_activities, so each entry's own `session` is matched
// against an active shift the same way the Day view's Add Activity already
// does (falling back to any active shift) purely to satisfy that column —
// the card's actual times come from the entry's start_time/end_time.
// fromDate (YYYY-MM-DD): days before it are left alone (the Planner's
// locked past days).
export async function applyWeekTemplate(departmentId, weekStartDate, weekTemplateId, { fromDate = null } = {}) {
  console.log('applyWeekTemplate called', departmentId, weekStartDate, weekTemplateId);
  const weekStartStr = toLocalDateStr(weekStartDate);

  try {
    const [{ data: entries, error: entriesError }, { data: shifts, error: shiftsError }] = await Promise.all([
      supabase.from('week_template_entries').select('*').eq('week_template_id', weekTemplateId),
      supabase.from('shifts').select('shift_id, session, active').eq('department_id', departmentId),
    ]);
    if (entriesError) throw entriesError;
    if (shiftsError) throw shiftsError;

    const activeShifts = (shifts || []).filter(s => s.active !== false);
    const match = await jobTypeIdMatcher(departmentId);

    for (const entry of entries || []) {
      const date = new Date(weekStartDate);
      date.setDate(date.getDate() + entry.day_of_week);
      const dateStr = toLocalDateStr(date);
      if (fromDate && dateStr < fromDate) continue;

      // An entry saved from the Planner carries its job: only that job
      // (or a card with the same place, activity and hours) counts as
      // already there — ED Day and ED Night share a location and activity,
      // so the older location+activity check would skip ED Night.
      const existingQuery = supabase
        .from('theatre_activities')
        .select('theatre_activity_id, job_type_id, start_time, end_time')
        .eq('department_id', departmentId)
        .eq('date', dateStr)
        .eq('location_id', entry.location_id)
        .eq('activity_id', entry.activity_id);
      const { data: existing, error: findError } = await existingQuery;
      if (findError) throw findError;
      const alreadyThere = entry.job_type_id
        ? (existing || []).some(c => c.job_type_id === entry.job_type_id
          || (!c.job_type_id && c.start_time?.slice(0, 5) === entry.start_time?.slice(0, 5) && c.end_time?.slice(0, 5) === entry.end_time?.slice(0, 5)))
        : (existing || []).length > 0;
      if (alreadyThere) continue;

      const matchedShift = activeShifts.find(s => s.session === entry.session) || activeShifts[0];
      if (!matchedShift) continue; // no shifts configured at all — nothing to satisfy shift_id with

      const { error: insertError } = await supabase
        .from('theatre_activities')
        .insert([{
          department_id: departmentId,
          date: dateStr,
          location_id: entry.location_id,
          shift_id: matchedShift.shift_id,
          activity_id: entry.activity_id,
          start_time: entry.start_time,
          end_time: entry.end_time,
          ...(entry.job_type_id ? { job_type_id: entry.job_type_id } : jobField(match, entry)),
        }]);
      if (insertError) throw insertError;
    }

    const { data, error } = await supabase
      .from('week_template_applications')
      .upsert(
        [{ department_id: departmentId, week_start_date: weekStartStr, week_template_id: weekTemplateId }],
        { onConflict: 'department_id,week_start_date' }
      )
      .select()
      .single();
    if (error) throw error;

    return { data, error: null };
  } catch (err) {
    console.error('applyWeekTemplate error:', err);
    return { data: null, error: err };
  }
}

// ============================================================
// CALENDAR ALLOCATION STATUS
// ============================================================

// Duty types (by abbreviation) left out of the Calendar's on-call check
// entirely — an unfilled one never turns a day orange or shows its
// letters. Requested 2026-09-24: the Anaesthetics day on-call ("AD") is
// often deliberately left empty, so it was flagging days that were fine.
// Only affects the Calendar; the slot still works everywhere else.
const CALENDAR_IGNORED_DUTY_ABBREVS = ['AD'];

// For each date in range, classifies staffing coverage against two
// independent things:
//
//   - on-call: every active duty_types slot needs someone rostered
//     (duty_assignments with a staff_id) that date, regardless of whether
//     a week template is involved at all. missingOnCallAbbrevs carries
//     each unfilled slot's abbreviation (e.g. "A" for Anaesthetics On
//     Call), shown directly on the Calendar cell.
//   - required activities: if the date's Monday-start week has a week
//     template applied (see week_template_applications), every one of the
//     template's entries for that day-of-week needs a matching card with
//     at least one person on it. If no template is applied to that week,
//     this falls back to the pre-existing rule: every theatre_activities
//     card that already exists that date needs at least one person on it
//     (a location/activity nobody's created a card for at all just isn't
//     part of the requirement).
//
// plus volunteering: a gap whose card has been offered for volunteering
// (volunteer_offers) is no longer red, and a pending volunteer on an open
// offer needs an officer to accept them. See classifyDayStatus in
// volunteerUtils.js for the colours and their priority.
//
// A required activity with no card at all can't be offered, so it stays red.
// volunteerCount is shown on the Calendar cell whatever the colour, so a
// volunteer waiting on a red day isn't missed.
//
// missingOnCallAbbrevs is populated whenever on-call is short, even on a
// red day — the abbreviation is about on-call specifically, independent of
// which color the day ends up.
export async function getAllocationStatusForRange(departmentId, startDate, endDate) {
  console.log('getAllocationStatusForRange called', departmentId, startDate, endDate);

  try {
    const startStr = toLocalDateStr(startDate);
    const endStr = toLocalDateStr(endDate);
    const startWeekStr = toLocalDateStr(getMondayOfWeek(startDate));
    const endWeekStr = toLocalDateStr(getMondayOfWeek(endDate));

    const [theatreRes, assignRes, dutyTypesRes, dutyAssignRes, applicationsRes, offersRes, requestsRes] = await Promise.all([
      supabase
        .from('theatre_activities')
        .select('theatre_activity_id, date, location_id, activity_id')
        .eq('department_id', departmentId)
        .gte('date', startStr)
        .lte('date', endStr),
      supabase
        .from('staff_assignments')
        .select('date, theatre_activity_id, role')
        .eq('department_id', departmentId)
        .gte('date', startStr)
        .lte('date', endStr),
      supabase
        .from('duty_types')
        .select('key, label, abbreviation')
        .eq('department_id', departmentId)
        .eq('active', true),
      supabase
        .from('duty_assignments')
        .select('date, duty_type, staff_id')
        .eq('department_id', departmentId)
        .gte('date', startStr)
        .lte('date', endStr),
      supabase
        .from('week_template_applications')
        .select('week_start_date, week_template_id')
        .eq('department_id', departmentId)
        .gte('week_start_date', startWeekStr)
        .lte('week_start_date', endWeekStr),
      supabase
        .from('volunteer_offers')
        .select('theatre_activity_id, role, filled_baseline')
        .eq('department_id', departmentId),
      supabase
        .from('volunteer_requests')
        .select('theatre_activity_id, role')
        .eq('department_id', departmentId),
    ]);

    if (theatreRes.error) throw theatreRes.error;
    if (assignRes.error) throw assignRes.error;
    if (dutyTypesRes.error) throw dutyTypesRes.error;
    if (dutyAssignRes.error) throw dutyAssignRes.error;
    if (applicationsRes.error) throw applicationsRes.error;
    if (offersRes.error) throw offersRes.error;
    if (requestsRes.error) throw requestsRes.error;

    const applicationByWeek = new Map(); // week_start_date -> week_template_id
    (applicationsRes.data || []).forEach(a => applicationByWeek.set(a.week_start_date, a.week_template_id));

    const templateIds = [...new Set(Array.from(applicationByWeek.values()))];
    const entriesByTemplate = new Map(); // week_template_id -> entries[]
    if (templateIds.length > 0) {
      const { data: entries, error: entriesError } = await supabase
        .from('week_template_entries')
        .select('*')
        .in('week_template_id', templateIds);
      if (entriesError) throw entriesError;
      (entries || []).forEach(e => {
        if (!entriesByTemplate.has(e.week_template_id)) entriesByTemplate.set(e.week_template_id, []);
        entriesByTemplate.get(e.week_template_id).push(e);
      });
    }

    const cardsByDate = new Map(); // date -> theatre_activities[]
    (theatreRes.data || []).forEach(ta => {
      if (!cardsByDate.has(ta.date)) cardsByDate.set(ta.date, []);
      cardsByDate.get(ta.date).push(ta);
    });

    const visitorRows = await getCardVisitorRows(departmentId, startStr, endStr);
    const filledCardIds = new Set();
    [...(assignRes.data || []), ...visitorRows].forEach(a => {
      if (a.theatre_activity_id) filledCardIds.add(a.theatre_activity_id);
    });

    // Only offers not yet taken up count — an offer filled some other way
    // (e.g. the Fortnight tab) is stale until it's cleared.
    const roleCounts = countRolesOnCards(assignRes.data);
    const openOfferKeys = new Set(
      (offersRes.data || [])
        .filter(o => !offerIsFilled(o, roleCounts.get(`${o.theatre_activity_id}|${o.role}`) || 0))
        .map(o => `${o.theatre_activity_id}|${o.role}`)
    );
    const offeredCardIds = new Set([...openOfferKeys].map(key => key.split('|')[0]));
    const volunteerCountByCard = new Map(); // theatre_activity_id -> pending volunteers on its open offers
    (requestsRes.data || []).forEach(r => {
      if (!openOfferKeys.has(`${r.theatre_activity_id}|${r.role}`)) return;
      volunteerCountByCard.set(r.theatre_activity_id, (volunteerCountByCard.get(r.theatre_activity_id) || 0) + 1);
    });

    const dutyTypes = (dutyTypesRes.data || [])
      .filter(dt => !CALENDAR_IGNORED_DUTY_ABBREVS.includes((dt.abbreviation || '').trim().toUpperCase()));
    const filledDutyKeysByDate = new Map(); // date -> Set(duty_type key)
    (dutyAssignRes.data || []).forEach(d => {
      if (!d.staff_id) return;
      if (!filledDutyKeysByDate.has(d.date)) filledDutyKeysByDate.set(d.date, new Set());
      filledDutyKeysByDate.get(d.date).add(d.duty_type);
    });

    const statusByDate = {};
    for (let d = new Date(startDate); toLocalDateStr(d) <= endStr; d.setDate(d.getDate() + 1)) {
      const date = toLocalDateStr(d);
      const weekStart = toLocalDateStr(getMondayOfWeek(d));
      const dayOfWeek = (d.getDay() + 6) % 7; // 0 = Monday, matching week_template_entries

      const missingOnCall = dutyTypes.filter(dt => !(filledDutyKeysByDate.get(date) || new Set()).has(dt.key));
      const missingOnCallAbbrevs = missingOnCall.map(dt => dt.abbreviation || dt.label);

      const appliedTemplateId = applicationByWeek.get(weekStart);
      let requiredCount = 0;
      let unofferedGapCount = 0;

      if (appliedTemplateId) {
        const entries = (entriesByTemplate.get(appliedTemplateId) || []).filter(e => e.day_of_week === dayOfWeek);
        entries.forEach(entry => {
          requiredCount += 1;
          const matchingCard = (cardsByDate.get(date) || []).find(ta => ta.location_id === entry.location_id && ta.activity_id === entry.activity_id);
          if (!matchingCard) unofferedGapCount += 1;
          else if (!filledCardIds.has(matchingCard.theatre_activity_id) && !offeredCardIds.has(matchingCard.theatre_activity_id)) unofferedGapCount += 1;
        });
      } else {
        const cards = cardsByDate.get(date) || [];
        cards.forEach(ta => {
          requiredCount += 1;
          if (!filledCardIds.has(ta.theatre_activity_id) && !offeredCardIds.has(ta.theatre_activity_id)) unofferedGapCount += 1;
        });
      }

      const dayCards = cardsByDate.get(date) || [];
      const openOfferCount = dayCards.filter(ta => offeredCardIds.has(ta.theatre_activity_id)).length;
      const volunteerCount = dayCards.reduce((sum, ta) => sum + (volunteerCountByCard.get(ta.theatre_activity_id) || 0), 0);

      // "Nothing at all" means genuinely nothing has been touched for
      // THIS date — no cards and nobody rostered on call — not that the
      // department happens to have zero duty types configured (previously
      // checked dutyTypes.length, which is a department-wide setting and
      // is essentially never 0, so this branch never actually fired and
      // every untouched date defaulted to orange instead of empty).
      const hasAnyOnCallSetThatDate = (filledDutyKeysByDate.get(date)?.size || 0) > 0;

      const status = classifyDayStatus({
        requiredCount,
        unofferedGapCount,
        volunteerCount,
        openOfferCount,
        hasAnyOnCall: hasAnyOnCallSetThatDate,
        missingOnCallCount: missingOnCallAbbrevs.length,
      });

      // An empty day hasn't been touched at all, so every duty type reads
      // as "missing" by construction — that's not the same as a day where
      // on-call was actually attempted and fell short, so no abbreviations
      // show on an empty day.
      statusByDate[date] = { status, missingOnCallAbbrevs: status === 'none' ? [] : missingOnCallAbbrevs, volunteerCount };
    }

    return { data: statusByDate, error: null };
  } catch (err) {
    console.error('getAllocationStatusForRange error:', err);
    return { data: {}, error: err };
  }
}

// ============================================================
// VOLUNTEER SHIFTS
// ============================================================

// How far ahead the officer's "Unfilled, not offered yet" list looks.
const VOLUNTEER_LOOKAHEAD_DAYS = 30;

// Every role an officer has explicitly opened up for volunteering
// (volunteer_offers — see
// migrations/2026-09-23_location_requires_both_and_volunteer_offers.sql)
// from today on that this staff member is eligible for — see
// isEligibleForOffer in offerEligibility.js, the same rules the
// notify-offer Edge Function uses to decide who to email/push. In short:
// senior enough (an offer's role is a FLOOR — a registrar offer is open to
// everyone configured, a consultant offer only to ranks that can cover
// senior shifts), at or above the card's required grade, holding a
// required Advanced Skill, not activity-restricted, and explicitly marked
// available that date.
//
// Confirmed 2026-09-23: nothing shows unless an officer opened it — an
// officer needs to be able to hold a slot back. Changed 2026-10-20: no
// longer limited to the next 30 days, since staff are now notified the
// moment a shift is offered, however far ahead, and the shift they were
// told about has to be in their list.
export async function getAvailableShiftsForStaff(staffId, departmentId) {
  console.log('getAvailableShiftsForStaff called', staffId, departmentId);

  try {
    const startStr = toLocalDateStr(new Date());

    const [staffRes, offersRes, assignRes, availRes, volunteerRes, ranksRes] = await Promise.all([
      supabase
        .from('staff')
        .select('*')
        .eq('staff_id', staffId)
        .single(),
      supabase
        .from('volunteer_offers')
        .select('theatre_activity_id, role, filled_baseline, service_disruption, theatre_activities!inner(theatre_activity_id, date, location_id, required_grade, locations(name), shifts(name, start_time, end_time), activity_types(name, required_advanced_skills))')
        .eq('department_id', departmentId)
        .gte('theatre_activities.date', startStr),
      supabase
        .from('staff_assignments')
        .select('theatre_activity_id, role')
        .eq('department_id', departmentId)
        .gte('date', startStr),
      supabase
        .from('staff_availability')
        .select('date, available')
        .eq('staff_id', staffId)
        .gte('date', startStr),
      supabase
        .from('volunteer_requests')
        .select('theatre_activity_id, role')
        .eq('staff_id', staffId),
      getStaffRanks(departmentId),
    ]);

    if (staffRes.error) throw staffRes.error;
    if (offersRes.error) throw offersRes.error;
    if (assignRes.error) throw assignRes.error;
    if (availRes.error) throw availRes.error;
    if (volunteerRes.error) throw volunteerRes.error;
    if (ranksRes.error) throw ranksRes.error;

    const rankRow = (ranksRes.data || []).find(r => r.rank === (staffRes.data?.rank || '')) || null;

    // Keyed by theatre_activity_id, not location+date: a location can host
    // more than one card on the same day, and a role filled on one card
    // shouldn't hide a genuinely empty slot on a different card there.
    const roleCounts = countRolesOnCards(assignRes.data);
    const availableDates = new Set(
      (availRes.data || []).filter(r => r.available === true).map(r => r.date)
    );
    const alreadyVolunteered = new Set(
      (volunteerRes.data || []).map(v => `${v.theatre_activity_id}|${v.role}`)
    );

    const opportunities = (offersRes.data || [])
      .filter(offer => {
        const ta = offer.theatre_activities;
        return isEligibleForOffer({
          offerRole: offer.role,
          rankRow,
          requiredGrade: ta.required_grade,
          roleFilled: offerIsFilled(offer, roleCounts.get(`${offer.theatre_activity_id}|${offer.role}`) || 0),
          isAvailable: availableDates.has(ta.date) && !hasLeft(staffRes.data, ta.date),
          activityName: ta.activity_types?.name || null,
          restrictions: staffRes.data?.activity_restrictions || [],
          requiredSkills: ta.activity_types?.required_advanced_skills || [],
          skills: staffRes.data?.advanced_skills || [],
          staffRank: staffRes.data?.rank || null,
        });
      })
      .map(offer => {
        const ta = offer.theatre_activities;
        return {
          theatre_activity_id: offer.theatre_activity_id,
          location_id: ta.location_id,
          location: ta.locations?.name || 'Unknown location',
          date: ta.date,
          shift: ta.shifts?.name || null,
          shift_start: ta.shifts?.start_time || null,
          shift_end: ta.shifts?.end_time || null,
          activity: ta.activity_types?.name || null,
          role_needed: offer.role,
          required_grade: ta.required_grade || null,
          already_volunteered: alreadyVolunteered.has(`${offer.theatre_activity_id}|${offer.role}`),
          service_disruption: !!offer.service_disruption,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    return { data: opportunities, error: null };
  } catch (err) {
    console.error('getAvailableShiftsForStaff error:', err);
    return { data: [], error: err };
  }
}

// Officer-side: explicitly opens one theatre_activity role up for
// volunteering — see the missing-role indicator in
// officer-roster-view-supabase.jsx (driven by locations.requires_both_
// senior_and_junior) and getAvailableShiftsForStaff above, which now only
// shows a slot once it's been offered this way. Idempotent — offering an
// already-offered slot is a no-op, via the table's
// (theatre_activity_id, role) unique constraint.
// filledBaseline: how many already hold this role on the card — 0 from the
// Day view; the Planner passes its count when a job needs more than one
// of a grade (see offerIsFilled in offerEligibility.js).
// serviceDisruption: the officer's flag that the service closes (e.g.
// obstetrics goes on bypass) if nobody takes it. Officers only; it carries
// through to DR App if the offer escalates.
export async function createVolunteerOffer(departmentId, theatreActivityId, role, filledBaseline = 0, serviceDisruption = false) {
  console.log('createVolunteerOffer called', departmentId, theatreActivityId, role, filledBaseline, serviceDisruption);

  try {
    const { data, error } = await supabase
      .from('volunteer_offers')
      .upsert(
        [{ department_id: departmentId, theatre_activity_id: theatreActivityId, role, filled_baseline: filledBaseline, service_disruption: serviceDisruption }],
        { onConflict: 'theatre_activity_id,role' }
      )
      .select()
      .single();

    if (!error) notifyVolunteering('offer', { theatreActivityId, role });
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Marks or unmarks an open offer as a service disruption after it's been
// offered (see createVolunteerOffer).
export async function setOfferServiceDisruption(theatreActivityId, role, serviceDisruption) {
  console.log('setOfferServiceDisruption called', theatreActivityId, role, serviceDisruption);

  try {
    const { error } = await supabase
      .from('volunteer_offers')
      .update({ service_disruption: serviceDisruption })
      .eq('theatre_activity_id', theatreActivityId)
      .eq('role', role);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Which (theatre_activity_id, role) pairs are currently offered for a set
// of theatre activities (the ones currently visible in the officer's Day
// view) — lets the "Offer for volunteering" button show it's already been
// offered rather than firing again.
export async function getVolunteerOffersForActivities(theatreActivityIds) {
  console.log('getVolunteerOffersForActivities called', theatreActivityIds);
  if (!theatreActivityIds || theatreActivityIds.length === 0) return { data: [], error: null };

  try {
    const { data, error } = await supabase
      .from('volunteer_offers')
      .select('theatre_activity_id, role, filled_baseline, service_disruption')
      .in('theatre_activity_id', theatreActivityIds);

    return { data: data || [], error };
  } catch (err) {
    console.error('getVolunteerOffersForActivities error:', err);
    return { data: [], error: err };
  }
}

// staff_assignments rows -> `${theatre_activity_id}|${role}` -> how many,
// for offerIsFilled.
function countRolesOnCards(assignments) {
  const counts = new Map();
  (assignments || []).forEach(a => {
    if (!a.theatre_activity_id) return;
    const key = `${a.theatre_activity_id}|${a.role}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return counts;
}

// Visitors on cards in a date range, shaped like the staff_assignments
// rows the "is this card covered" checks read: { date,
// theatre_activity_id, role }. role is NULL for a visitor in a place of
// their own (visiting surgeons) and 'consultant'/'registrar' for district
// doctors DR App books on (migrations/2026-10-28_card_visitors_without_
// place.sql). Either way the card has someone on it.
async function getCardVisitorRows(departmentId, startStr, endStr = null) {
  let query = supabase
    .from('theatre_activity_visitors')
    .select('theatre_activity_id, role, theatre_activities!inner(date)')
    .eq('department_id', departmentId)
    .gte('theatre_activities.date', startStr);
  if (endStr) query = query.lte('theatre_activities.date', endStr);
  const { data, error } = await query;
  if (error) throw error;
  return (data || []).map(v => ({ date: v.theatre_activities?.date, theatre_activity_id: v.theatre_activity_id, role: v.role }));
}

// Clears the offer for a role once it's been filled — mirrors
// clearVolunteerRequestsForRole below, called alongside it wherever a role
// gets assigned, so a filled slot stops being offered as well as stops
// showing pending volunteers for it.
export async function clearVolunteerOfferForRole(theatreActivityId, role) {
  console.log('clearVolunteerOfferForRole called', theatreActivityId, role);

  try {
    const { error } = await supabase
      .from('volunteer_offers')
      .delete()
      .eq('theatre_activity_id', theatreActivityId)
      .eq('role', role);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// NOTIFICATIONS — email + push, GitHub issue #1. See
// supabase/functions/notify-volunteering and
// migrations/2026-10-20_offer_notifications.sql.
// ============================================================

// Tells the notify-volunteering Edge Function an offer or volunteer
// request was just written. Fire-and-forget: the offer/request itself has
// already succeeded, and a failed email or push mustn't turn that into an
// error on screen. The function checks the caller is allowed, and only
// ever notifies each row once.
// Also used for Notify Sick: event 'sick' with { sickReportId }, once its
// sick_call_alerts rows are written.
export function notifyVolunteering(event, { theatreActivityId, role, sickReportId }) {
  supabase.functions
    .invoke('notify-volunteering', { body: { event, theatreActivityId, role, sickReportId } })
    .then(({ data, error }) => {
      if (error) console.error(`notify-volunteering (${event}) failed:`, error);
      else console.log(`notify-volunteering (${event})`, data?.data);
    })
    .catch(err => console.error(`notify-volunteering (${event}) failed:`, err));
}

// Settings → Notifications' "Send me a test".
export async function sendTestNotification(departmentId) {
  try {
    const { data, error } = await supabase.functions.invoke('notify-volunteering', {
      body: { event: 'test', departmentId },
    });
    if (error) return { data: null, error };
    if (data?.error) return { data: null, error: new Error(data.error) };
    return { data: data?.data, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Settings → Notifications' email switch (staff.notify_email). Staff can't
// update their own staff row, so writing goes through set_my_notify_email,
// which only touches the caller's own row.
export async function getNotifyEmail(staffId) {
  try {
    const { data, error } = await supabase
      .from('staff')
      .select('notify_email')
      .eq('staff_id', staffId)
      .single();
    return { data: data ? data.notify_email !== false : true, error };
  } catch (err) {
    return { data: true, error: err };
  }
}

export async function setNotifyEmail(staffId, on) {
  try {
    const { error } = await supabase.rpc('set_my_notify_email', { p_staff_id: staffId, p_on: on });
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// subscriptionJson: PushSubscription.toJSON() — { endpoint, keys: { p256dh, auth } }.
export async function savePushSubscription(staffId, departmentId, subscriptionJson) {
  try {
    const { error } = await supabase
      .from('push_subscriptions')
      .upsert([{
        staff_id: staffId,
        department_id: departmentId,
        endpoint: subscriptionJson.endpoint,
        p256dh: subscriptionJson.keys.p256dh,
        auth: subscriptionJson.keys.auth,
        user_agent: navigator.userAgent.slice(0, 300),
      }], { onConflict: 'staff_id,endpoint' });
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Only removes this staff member's row — the browser's subscription itself
// is left alone, since the same browser may also be subscribed for another
// department's staff row.
export async function deletePushSubscription(staffId, endpoint) {
  try {
    const { error } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('staff_id', staffId)
      .eq('endpoint', endpoint);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function hasPushSubscription(staffId, endpoint) {
  try {
    const { data, error } = await supabase
      .from('push_subscriptions')
      .select('push_subscription_id')
      .eq('staff_id', staffId)
      .eq('endpoint', endpoint)
      .limit(1);
    return { data: (data || []).length > 0, error };
  } catch (err) {
    return { data: false, error: err };
  }
}

// Officer-side: takes a role back off the volunteering list. Its pending
// volunteers go too — the shift they asked for is no longer on offer, and
// leaving their requests would keep it showing as "Request Sent".
export async function removeVolunteerOffer(theatreActivityId, role) {
  console.log('removeVolunteerOffer called', theatreActivityId, role);

  const { error: requestsError } = await clearVolunteerRequestsForRole(theatreActivityId, role);
  if (requestsError) return { error: requestsError };
  return clearVolunteerOfferForRole(theatreActivityId, role);
}

// The officer's Volunteering panel on the Calendar tab, from today on:
//   offers   - every open offer (role still empty), each with its pending
//              volunteers, soonest first, however far ahead.
//   unoffered - cards in the next VOLUNTEER_LOOKAHEAD_DAYS with a role
//              that needs someone (missingRolesForCard) and hasn't been
//              offered, so an officer can offer it straight from the list.
// Rows share one shape: theatre_activity_id, date, location, activity,
// shift/start/end, required_grade, plus roles (unoffered) or role +
// volunteers (offers).
export async function getVolunteeringOverview(departmentId) {
  console.log('getVolunteeringOverview called', departmentId);

  try {
    const today = toLocalDateStr(new Date());
    const lookaheadEnd = new Date();
    lookaheadEnd.setDate(lookaheadEnd.getDate() + VOLUNTEER_LOOKAHEAD_DAYS);
    const lookaheadEndStr = toLocalDateStr(lookaheadEnd);
    const cardColumns = 'theatre_activity_id, date, required_grade, locations(name, requires_both_senior_and_junior), shifts(name, start_time, end_time), activity_types(name)';

    const [offersRes, requestsRes, cardsRes, assignRes] = await Promise.all([
      supabase
        .from('volunteer_offers')
        .select(`theatre_activity_id, role, filled_baseline, service_disruption, theatre_activities!inner(${cardColumns})`)
        .eq('department_id', departmentId)
        .gte('theatre_activities.date', today),
      supabase
        .from('volunteer_requests')
        .select('theatre_activity_id, role, staff_id, created_at, staff(name, rank)')
        .eq('department_id', departmentId)
        .order('created_at'),
      supabase
        .from('theatre_activities')
        .select(cardColumns)
        .eq('department_id', departmentId)
        .gte('date', today)
        .lte('date', lookaheadEndStr),
      supabase
        .from('staff_assignments')
        .select('theatre_activity_id, role')
        .eq('department_id', departmentId)
        .gte('date', today),
    ]);

    if (offersRes.error) throw offersRes.error;
    if (requestsRes.error) throw requestsRes.error;
    if (cardsRes.error) throw cardsRes.error;
    if (assignRes.error) throw assignRes.error;

    const visitorRows = (await getCardVisitorRows(departmentId, today)).filter(v => v.role);
    const filledRolesByCard = new Map(); // theatre_activity_id -> Set(role)
    [...(assignRes.data || []), ...visitorRows].forEach(a => {
      if (!a.theatre_activity_id) return;
      if (!filledRolesByCard.has(a.theatre_activity_id)) filledRolesByCard.set(a.theatre_activity_id, new Set());
      filledRolesByCard.get(a.theatre_activity_id).add(a.role);
    });
    const filledRolesFor = (id) => filledRolesByCard.get(id) || new Set();

    const cardInfo = (ta) => ({
      theatre_activity_id: ta.theatre_activity_id,
      date: ta.date,
      location: ta.locations?.name || 'Unknown location',
      activity: ta.activity_types?.name || null,
      shift: ta.shifts?.name || null,
      shift_start: ta.shifts?.start_time || null,
      shift_end: ta.shifts?.end_time || null,
      required_grade: ta.required_grade || null,
    });
    const byDateThenLocation = (a, b) => a.date.localeCompare(b.date) || a.location.localeCompare(b.location);

    const roleCounts = countRolesOnCards(assignRes.data);
    const openOffers = (offersRes.data || []).filter(o => !offerIsFilled(o, roleCounts.get(`${o.theatre_activity_id}|${o.role}`) || 0));
    const offeredKeys = new Set((offersRes.data || []).map(o => `${o.theatre_activity_id}|${o.role}`));

    const offers = openOffers
      .map(o => ({
        ...cardInfo(o.theatre_activities),
        role: o.role,
        service_disruption: !!o.service_disruption,
        volunteers: (requestsRes.data || [])
          .filter(r => r.theatre_activity_id === o.theatre_activity_id && r.role === o.role && r.staff)
          .map(r => ({ staff_id: r.staff_id, name: r.staff.name, rank: r.staff.rank })),
      }))
      .sort(byDateThenLocation);

    const unoffered = (cardsRes.data || [])
      .map(ta => ({
        ...cardInfo(ta),
        roles: missingRolesForCard({
          requiresBoth: ta.locations?.requires_both_senior_and_junior === true,
          requiredGrade: ta.required_grade,
          filledRoles: filledRolesFor(ta.theatre_activity_id),
        }).filter(role => !offeredKeys.has(`${ta.theatre_activity_id}|${role}`)),
      }))
      .filter(row => row.roles.length > 0)
      .sort(byDateThenLocation);

    return { data: { offers, unoffered }, error: null };
  } catch (err) {
    console.error('getVolunteeringOverview error:', err);
    return { data: { offers: [], unoffered: [] }, error: err };
  }
}

// Idempotent — re-volunteering for the same activity+role is a no-op rather
// than an error, via the table's (theatre_activity_id, staff_id, role) unique constraint.
export async function createVolunteerRequest(departmentId, theatreActivityId, staffId, role) {
  console.log('createVolunteerRequest called', departmentId, theatreActivityId, staffId, role);

  try {
    const { data, error } = await supabase
      .from('volunteer_requests')
      .upsert(
        [{ department_id: departmentId, theatre_activity_id: theatreActivityId, staff_id: staffId, role }],
        { onConflict: 'theatre_activity_id,staff_id,role' }
      )
      .select()
      .single();

    if (!error) notifyVolunteering('volunteer', { theatreActivityId, role });
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Takes back a volunteer request the officer hasn't acted on yet. Approval
// assigns the person and clears the request, so one that still exists is
// still waiting; RLS (volunteer_requests_self) only lets staff delete their own.
export async function withdrawVolunteerRequest(theatreActivityId, staffId, role) {
  console.log('withdrawVolunteerRequest called', theatreActivityId, staffId, role);

  try {
    const { error } = await supabase
      .from('volunteer_requests')
      .delete()
      .eq('theatre_activity_id', theatreActivityId)
      .eq('staff_id', staffId)
      .eq('role', role);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Pending volunteers for a set of theatre activities (the ones currently
// visible in the officer's Day view), with the volunteering staff member's
// name attached for display.
export async function getVolunteerRequestsForActivities(theatreActivityIds) {
  console.log('getVolunteerRequestsForActivities called', theatreActivityIds);
  if (!theatreActivityIds || theatreActivityIds.length === 0) return { data: [], error: null };

  try {
    const { data, error } = await supabase
      .from('volunteer_requests')
      .select('*, staff(name, rank)')
      .in('theatre_activity_id', theatreActivityIds)
      .order('created_at');

    return { data: data || [], error };
  } catch (err) {
    console.error('getVolunteerRequestsForActivities error:', err);
    return { data: [], error: err };
  }
}

// Clears every pending volunteer request for a role once it's been filled —
// by whoever got assigned, not just the one the officer picked — since the
// opportunity the other volunteers were requesting no longer exists.
export async function clearVolunteerRequestsForRole(theatreActivityId, role) {
  console.log('clearVolunteerRequestsForRole called', theatreActivityId, role);

  try {
    const { error } = await supabase
      .from('volunteer_requests')
      .delete()
      .eq('theatre_activity_id', theatreActivityId)
      .eq('role', role);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// PAY VARIATIONS — see migrations/2026-10-14_callbacks.sql and
// 2026-10-15_pay_variations_overtime.sql. Start/end times of callbacks
// (called in while on call) and overtime (stayed back past a rostered
// shift), for the staff member's payroll variation form. Stored in the
// `callbacks` table, kind = 'callback' | 'overtime'. No patient details are
// ever sent here (see CallbackPanel.jsx).
// ============================================================

// What this staff member can start a pay variation for right now:
// `onCalls` — each on-call slot they're inside (one Callback button each;
// someone can be on call for ED and Anaesthetics at once), and `shifts` —
// each rostered shift in its overtime window (see findOvertimeShifts), and
// `lateOnCalls` — on-call slots a callback can still be entered by hand for,
// up to 24 h after they end (see findLateEntryOnCalls).
// Checks yesterday's and today's rows, since overnight slots/shifts started
// yesterday are still running this morning (duty rows from two days ago
// too, for late entry after an overnight on-call).
export async function getMyVariationOptions(staffId, departmentId, now = new Date()) {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const twoDaysAgo = new Date(now);
  twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
  const fromStr = toLocalDateStr(yesterday);
  const dutyFromStr = toLocalDateStr(twoDaysAgo);
  const toStr = toLocalDateStr(now);

  try {
    const [dutyRes, dutyTypesRes, assignRes] = await Promise.all([
      supabase
        .from('duty_assignments')
        .select('date, duty_type')
        .eq('department_id', departmentId)
        .eq('staff_id', staffId)
        .gte('date', dutyFromStr)
        .lte('date', toStr),
      supabase
        .from('duty_types')
        .select('key, label, counts_as_on_call, start_time, end_time, shift_id')
        .eq('department_id', departmentId)
        .eq('active', true),
      supabase
        .from('staff_assignments')
        .select('date, shift_id, on_call, shifts(name, start_time, end_time)')
        .eq('department_id', departmentId)
        .eq('staff_id', staffId)
        .gte('date', fromStr)
        .lte('date', toStr),
    ]);
    if (dutyRes.error) throw dutyRes.error;
    if (dutyTypesRes.error) throw dutyTypesRes.error;
    if (assignRes.error) throw assignRes.error;

    const dutyTypes = dutyTypesRes.data || [];
    // Every duty type's own linked "<label> On Call" shift — those
    // staff_assignments rows are on-call cards, not shifts to claim
    // overtime on.
    const onCallShiftIds = dutyTypes.map(d => d.shift_id).filter(Boolean);
    return {
      data: {
        onCalls: findActiveOnCalls(dutyRes.data || [], dutyTypes, now),
        shifts: findOvertimeShifts(assignRes.data || [], onCallShiftIds, now),
        lateOnCalls: findLateEntryOnCalls(dutyRes.data || [], dutyTypes, now),
      },
      error: null,
    };
  } catch (err) {
    console.error('getMyVariationOptions error:', err);
    return { data: { onCalls: [], shifts: [], lateOnCalls: [] }, error: err };
  }
}

// The call this staff member has in progress (ended_at null), if any.
export async function getMyOpenCallback(staffId) {
  try {
    const { data, error } = await supabase
      .from('callbacks')
      .select('*, shifts(name, start_time, end_time)')
      .eq('staff_id', staffId)
      .is('ended_at', null)
      .maybeSingle();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// kind 'callback': { dutyDate, dutyType }; kind 'overtime': { dutyDate,
// shiftId } — dutyDate is the date the on-call/shift started. startedAt
// defaults to now (the database default); overtime passes the shift end
// instead, which can be up to 30 min in the future (see overtimeStartMode).
export async function startCallback(departmentId, staffId, { kind, dutyDate, dutyType = null, shiftId = null, startedAt = null }) {
  try {
    const row = { department_id: departmentId, staff_id: staffId, kind, duty_date: dutyDate, duty_type: dutyType, shift_id: shiftId };
    if (startedAt) row.started_at = new Date(startedAt).toISOString();
    const { data, error } = await supabase
      .from('callbacks')
      .insert([row])
      .select('*, shifts(name, start_time, end_time)')
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// A callback typed in by hand after the fact (start and finish both
// given), up to 24 h after the on-call ended — see
// migrations/2026-12-23_callbacks_entered_afterwards.sql. Marked
// entered_afterwards so officers can see it wasn't timed live. Same RLS as a
// live callback: only against the person's own on-call duty assignment.
export async function addLateCallback(departmentId, staffId, { dutyDate, dutyType, startedAt, endedAt }) {
  try {
    const { data, error } = await supabase
      .from('callbacks')
      .insert([{
        department_id: departmentId,
        staff_id: staffId,
        kind: 'callback',
        duty_date: dutyDate,
        duty_type: dutyType,
        started_at: new Date(startedAt).toISOString(),
        ended_at: new Date(endedAt).toISOString(),
        entered_afterwards: true,
      }])
      .select('*, shifts(name, start_time, end_time)')
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function completeCallback(callbackId, endedAt = new Date()) {
  try {
    const { data, error } = await supabase
      .from('callbacks')
      .update({ ended_at: new Date(endedAt).toISOString() })
      .eq('callback_id', callbackId)
      .select('*, shifts(name, start_time, end_time)')
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// A staff member correcting a recorded call's times from My Callbacks —
// stamps edited_at so the officer report can flag hand-edited times.
export async function updateCallbackTimes(callbackId, startedAt, endedAt) {
  try {
    const { data, error } = await supabase
      .from('callbacks')
      .update({
        started_at: new Date(startedAt).toISOString(),
        ended_at: new Date(endedAt).toISOString(),
        edited_at: new Date().toISOString(),
      })
      .eq('callback_id', callbackId)
      .select('*, shifts(name, start_time, end_time)')
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function deleteCallback(callbackId) {
  try {
    const { error } = await supabase.from('callbacks').delete().eq('callback_id', callbackId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// This staff member's completed calls, most recent first.
export async function getMyCallbacks(staffId) {
  try {
    const { data, error } = await supabase
      .from('callbacks')
      .select('*, shifts(name, start_time, end_time)')
      .eq('staff_id', staffId)
      .not('ended_at', 'is', null)
      .order('started_at', { ascending: false });

    return { data: data || [], error };
  } catch (err) {
    return { data: [], error: err };
  }
}

// Every completed variation in a department started within [fromDate,
// toDate] (inclusive, local dates) — the officer's Pay Variations report. Explicit
// columns, not *: the officer record must never include patient data, so
// nothing added to this table later can reach it by accident.
export async function getDepartmentCallbacks(departmentId, fromDate, toDate) {
  const end = new Date(`${toLocalDateStr(toDate)}T00:00:00`);
  end.setDate(end.getDate() + 1);

  try {
    const { data, error } = await supabase
      .from('callbacks')
      .select('callback_id, staff_id, kind, duty_date, duty_type, shift_id, started_at, ended_at, edited_at, entered_afterwards, staff(name), shifts(name)')
      .eq('department_id', departmentId)
      .not('ended_at', 'is', null)
      .gte('started_at', new Date(`${toLocalDateStr(fromDate)}T00:00:00`).toISOString())
      .lt('started_at', end.toISOString())
      .order('started_at', { ascending: false });

    return { data: data || [], error };
  } catch (err) {
    console.error('getDepartmentCallbacks error:', err);
    return { data: [], error: err };
  }
}

// ============================================================
// SICK REPORTS — see migrations/2026-08-25_sick_reports.sql. A staff
// member with a shift today can flag themselves sick from the Variation
// tab; an officer approves or denies it. Sending it alerts people straight
// away — in-app pop-ups (below), plus email to officers and a phone
// notification to whoever's on call (notifyVolunteering 'sick').
// ============================================================

// Notify Sick's starting point: this staff member's assignments from
// yesterday to tomorrow (sickCallShiftsInWindow picks the ones under way
// or starting within 12 hours — yesterday's for an overnight shift still
// going), and their sick reports for those dates, latest first, so a
// shift already reported isn't offered again.
export async function getMySickCallState(staffId, now = new Date()) {
  console.log('getMySickCallState called', staffId, now);
  const dates = [-1, 0, 1].map(offset => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return toLocalDateStr(d);
  });

  try {
    const [assignmentsRes, reportsRes] = await Promise.all([
      supabase
        .from('staff_assignments')
        .select('assignment_id, date, leave_code, locations(name), shifts(name, start_time, end_time), theatre_activities(start_time, end_time)')
        .eq('staff_id', staffId)
        .in('date', dates),
      supabase
        .from('sick_reports')
        .select('*')
        .eq('staff_id', staffId)
        .in('date', dates)
        .order('created_at', { ascending: false }),
    ]);
    if (assignmentsRes.error) throw assignmentsRes.error;
    if (reportsRes.error) throw reportsRes.error;
    return { data: { assignments: assignmentsRes.data || [], reports: reportsRes.data || [] }, error: null };
  } catch (err) {
    console.error('getMySickCallState error:', err);
    return { data: { assignments: [], reports: [] }, error: err };
  }
}

// date: the shift's date ("2026-10-23"), which may be tomorrow.
export async function createSickReport(departmentId, staffId, dateStr, message = null) {
  console.log('createSickReport called', departmentId, staffId, dateStr);

  try {
    const { data, error } = await supabase
      .from('sick_reports')
      .insert([{ department_id: departmentId, staff_id: staffId, date: dateStr, message }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Sick reports for an officer's Day view banner, most recent first:
// every pending one to approve or deny, and approved ones from yesterday
// on, so a sick call can still be undone.
export async function getPendingSickReports(departmentId) {
  console.log('getPendingSickReports called', departmentId);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  try {
    const { data, error } = await supabase
      .from('sick_reports')
      .select('*, staff(name)')
      .eq('department_id', departmentId)
      .or(`status.eq.pending,and(status.eq.approved,date.gte.${toLocalDateStr(yesterday)})`)
      .order('created_at', { ascending: false });

    return { data: data || [], error };
  } catch (err) {
    console.error('getPendingSickReports error:', err);
    return { data: [], error: err };
  }
}

// Undo a sick call, as the person who made it or an officer — see
// migrations/2026-11-06_undo_sick_call.sql. Everyone it alerted is told
// it's off (pop-up straight away; email and phone via notify-volunteering).
export async function undoSickReport(sickReportId) {
  console.log('undoSickReport called', sickReportId);

  try {
    const { error } = await supabase.rpc('undo_sick_report', { p_sick_report_id: sickReportId });
    if (error) return { error };
    notifyVolunteering('sick_cancelled', { sickReportId });
    return { error: null };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// SICK-CALL ALERTS — see migrations/2026-09-24_sick_call_alerts.sql. When
// someone presses Notify Sick, each supervisor below gets a pop-up the
// next time they open the app (SickCallAlerts.jsx), until dismissed.
// ============================================================

// "HH:MM" from a Postgres time ("08:00:00") — string comparison of these
// is chronological, which is all the window checks below need.
const hhmm = (t) => (t ? t.slice(0, 5) : null);

// Whether a start–end window covers timeStr. end <= start means the window
// runs overnight (e.g. 17:00–08:00).
const windowCovers = (start, end, timeStr) => {
  if (end <= start) return timeStr >= start || timeStr < end;
  return timeStr >= start && timeStr < end;
};

// Everyone who should get a pop-up if reporterStaffId calls in sick at
// `now`, as [{ staff_id, name, reasons: [...] }] — reasons being any of
// 'officer' | 'on_call' | 'next_day_consultant'. Computed client-side, in
// the reporter's local time, so the modal can show the list before
// anything's sent:
//   - officer: every active officer in the department.
//   - on_call: whoever holds a duty type flagged notify_on_sick_call whose
//     window covers `now`. An overnight window (end <= start) means an
//     early-morning call belongs to YESTERDAY's assignment. A duty type
//     with no times set covers its whole date.
//   - next_day_consultant: the morning consultant on the day of the shift
//     being missed (sickDates; tomorrow if none given) — a consultant
//     rostered that day at a location flagged notify_on_sick_call whose
//     times cover 08:00 (card times first, then the shift's; no times at
//     all counts as covering). morningDates says which day(s) they're the
//     morning consultant for, so each report only goes to its own day's.
//     They get a phone notification at 07:30 that day (or straight away
//     if that's passed), and so does the on_call person, who was also
//     pushed at the time of the call: see
//     migrations/2026-11-01_sick_call_morning_push.sql.
export async function getSickCallRecipients(departmentId, reporterStaffId, now = new Date(), sickDates = null) {
  console.log('getSickCallRecipients called', departmentId, reporterStaffId, now, sickDates);
  const todayStr = toLocalDateStr(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = toLocalDateStr(yesterday);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = toLocalDateStr(tomorrow);
  const morningDates = sickDates?.length ? [...new Set(sickDates)] : [tomorrowStr];
  const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  try {
    const [officersRes, dutyTypesRes, locationsRes] = await Promise.all([
      supabase
        .from('staff')
        .select('staff_id, name')
        .eq('department_id', departmentId)
        .eq('role', 'officer')
        .eq('active', true),
      supabase
        .from('duty_types')
        .select('key, start_time, end_time')
        .eq('department_id', departmentId)
        .eq('active', true)
        .eq('notify_on_sick_call', true),
      supabase
        .from('locations')
        .select('location_id')
        .eq('department_id', departmentId)
        .eq('notify_on_sick_call', true),
    ]);
    if (officersRes.error) throw officersRes.error;
    if (dutyTypesRes.error) throw dutyTypesRes.error;
    if (locationsRes.error) throw locationsRes.error;

    const dutyTypes = dutyTypesRes.data || [];
    const locationIds = (locationsRes.data || []).map(l => l.location_id);

    const [dutyRes, consultantRes] = await Promise.all([
      dutyTypes.length > 0
        ? supabase
            .from('duty_assignments')
            .select('date, duty_type, staff_id, staff(name)')
            .eq('department_id', departmentId)
            .in('duty_type', dutyTypes.map(d => d.key))
            .in('date', [yesterdayStr, todayStr])
        : Promise.resolve({ data: [], error: null }),
      locationIds.length > 0
        ? supabase
            .from('staff_assignments')
            .select('date, staff_id, leave_code, staff(name), shifts(start_time, end_time), theatre_activities(start_time, end_time)')
            .eq('department_id', departmentId)
            .in('date', morningDates)
            .eq('role', 'consultant')
            .in('location_id', locationIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (dutyRes.error) throw dutyRes.error;
    if (consultantRes.error) throw consultantRes.error;

    const byStaff = new Map();
    const add = (staffId, name, reason) => {
      if (!staffId || staffId === reporterStaffId) return;
      const entry = byStaff.get(staffId) || { staff_id: staffId, name, reasons: [], morningDates: [] };
      if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
      byStaff.set(staffId, entry);
      return entry;
    };

    (officersRes.data || []).forEach(o => add(o.staff_id, o.name, 'officer'));

    const dutyTypeByKey = new Map(dutyTypes.map(d => [d.key, d]));
    (dutyRes.data || []).forEach(d => {
      const dt = dutyTypeByKey.get(d.duty_type);
      const start = hhmm(dt?.start_time);
      const end = hhmm(dt?.end_time);
      let covers;
      if (!start || !end) {
        covers = d.date === todayStr;
      } else if (end <= start) {
        covers = (d.date === todayStr && nowTime >= start) || (d.date === yesterdayStr && nowTime < end);
      } else {
        covers = d.date === todayStr && windowCovers(start, end, nowTime);
      }
      if (covers) add(d.staff_id, d.staff?.name, 'on_call');
    });

    (consultantRes.data || []).forEach(a => {
      if (a.leave_code) return;
      const start = hhmm(a.theatre_activities?.start_time) || hhmm(a.shifts?.start_time);
      const end = hhmm(a.theatre_activities?.end_time) || hhmm(a.shifts?.end_time);
      if (!start || !end || windowCovers(start, end, '08:00')) {
        const entry = add(a.staff_id, a.staff?.name, 'next_day_consultant');
        if (entry && !entry.morningDates.includes(a.date)) entry.morningDates.push(a.date);
      }
    });

    return { data: [...byStaff.values()], error: null };
  } catch (err) {
    console.error('getSickCallRecipients error:', err);
    return { data: [], error: err };
  }
}

// One pop-up row per recipient of sickReportId.
export async function createSickCallAlerts(departmentId, sickReportId, recipients, message) {
  console.log('createSickCallAlerts called', departmentId, sickReportId, recipients.length);
  if (recipients.length === 0) return { error: null };

  try {
    const { error } = await supabase
      .from('sick_call_alerts')
      .insert(recipients.map(r => ({
        department_id: departmentId,
        sick_report_id: sickReportId,
        recipient_staff_id: r.staff_id,
        reason: r.reasons.join(','),
        message,
      })));

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// This staff member's not-yet-dismissed pop-ups, oldest first.
export async function getMyUndismissedSickCallAlerts(staffId) {
  console.log('getMyUndismissedSickCallAlerts called', staffId);

  try {
    const { data, error } = await supabase
      .from('sick_call_alerts')
      .select('*')
      .eq('recipient_staff_id', staffId)
      .is('dismissed_at', null)
      .order('created_at');

    return { data: data || [], error };
  } catch (err) {
    console.error('getMyUndismissedSickCallAlerts error:', err);
    return { data: [], error: err };
  }
}

export async function dismissSickCallAlert(sickCallAlertId) {
  try {
    const { error } = await supabase
      .from('sick_call_alerts')
      .update({ dismissed_at: new Date().toISOString() })
      .eq('sick_call_alert_id', sickCallAlertId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Settings tick-boxes marking which duty type is the ED on-call and which
// location is ED, for getSickCallRecipients above.
// The shifts an on-call type goes with: leadIn (that day, leading into
// it) and followOn (the next day, after it). See
// migrations/2026-11-07_on_call_linked_shifts.sql.
export async function updateDutyTypeLinkedShifts(dutyTypeId, leadIn, followOn) {
  try {
    const { data, error } = await supabase
      .from('duty_types')
      .update({ lead_in_shift_ids: leadIn, follow_on_shift_ids: followOn })
      .eq('duty_type_id', dutyTypeId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function updateDutyTypeNotifyOnSickCall(dutyTypeId, notify) {
  try {
    const { data, error } = await supabase
      .from('duty_types')
      .update({ notify_on_sick_call: notify })
      .eq('duty_type_id', dutyTypeId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function updateLocationNotifyOnSickCall(locationId, notify) {
  try {
    const { data, error } = await supabase
      .from('locations')
      .update({ notify_on_sick_call: notify })
      .eq('location_id', locationId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function resolveSickReport(sickReportId, status, resolvedByStaffId) {
  console.log('resolveSickReport called', sickReportId, status, resolvedByStaffId);

  try {
    const { data, error } = await supabase
      .from('sick_reports')
      .update({ status, resolved_at: new Date().toISOString(), resolved_by: resolvedByStaffId })
      .eq('sick_report_id', sickReportId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// ============================================================
// PAYROLL EXPORT
// ============================================================

export async function getLeaveTypes(departmentId) {
  console.log('getLeaveTypes called', departmentId);

  try {
    const { data, error } = await supabase
      .from('leave_types')
      .select('*')
      .eq('department_id', departmentId)
      .order('name');

    return { data: data || [], error };
  } catch (err) {
    console.error('getLeaveTypes error:', err);
    return { data: [], error: err };
  }
}

export async function createLeaveType(departmentId, name, code) {
  console.log('createLeaveType called', departmentId, name, code);

  try {
    const { data, error } = await supabase
      .from('leave_types')
      .insert([{ department_id: departmentId, name, code }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('createLeaveType error:', err);
    return { data: null, error: err };
  }
}

export async function updateLeaveType(leaveTypeId, name, code) {
  console.log('updateLeaveType called', leaveTypeId, name, code);

  try {
    const { data, error } = await supabase
      .from('leave_types')
      .update({ name, code })
      .eq('leave_type_id', leaveTypeId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateLeaveType error:', err);
    return { data: null, error: err };
  }
}

export async function deleteLeaveType(leaveTypeId) {
  console.log('deleteLeaveType called', leaveTypeId);

  try {
    const { error } = await supabase
      .from('leave_types')
      .delete()
      .eq('leave_type_id', leaveTypeId);

    return { error };
  } catch (err) {
    console.error('deleteLeaveType error:', err);
    return { error: err };
  }
}

// ============================================================
// ADVANCED SKILLS
// ============================================================
// Per-department tag list (e.g. Anaesthetics, Obstetrics, Endoscopy) an
// officer assigns to staff and requires (one-of-a-set) on Activities/Duty
// Types to limit who's offered for a slot — see
// migrations/2026-08-26_advanced_skills.sql.

export async function getAdvancedSkills(departmentId) {
  try {
    const { data, error } = await supabase
      .from('advanced_skills')
      .select('*')
      .eq('department_id', departmentId)
      .order('sort_order');

    return { data: data || [], error };
  } catch (err) {
    console.error('getAdvancedSkills error:', err);
    return { data: [], error: err };
  }
}

export async function createAdvancedSkill(departmentId, name) {
  try {
    const { data: existing } = await supabase
      .from('advanced_skills')
      .select('sort_order')
      .eq('department_id', departmentId)
      .order('sort_order', { ascending: false })
      .limit(1);
    const nextSortOrder = (existing?.[0]?.sort_order ?? -1) + 1;

    const { data, error } = await supabase
      .from('advanced_skills')
      .insert([{ department_id: departmentId, name, sort_order: nextSortOrder }])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('createAdvancedSkill error:', err);
    return { data: null, error: err };
  }
}

// The activities that are this skill's specialty though anyone can do
// them (ED for Emergency) — see migrations/2026-11-09_open_specialty_activities.sql.
export async function updateAdvancedSkillSpecialty(advancedSkillId, activityIds) {
  try {
    const { data, error } = await supabase
      .from('advanced_skills')
      .update({ specialty_activity_ids: activityIds })
      .eq('advanced_skill_id', advancedSkillId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('updateAdvancedSkillSpecialty error:', err);
    return { data: null, error: err };
  }
}

export async function updateAdvancedSkill(advancedSkillId, name) {
  try {
    const { data, error } = await supabase
      .from('advanced_skills')
      .update({ name })
      .eq('advanced_skill_id', advancedSkillId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateAdvancedSkill error:', err);
    return { data: null, error: err };
  }
}

// Hard-deletes the skill and strips it out of every staff member's,
// activity type's, and duty type's array wherever it's in use — otherwise
// those would be left holding a dangling advanced_skill_id that could never
// be unchecked again from the UI.
export async function deleteAdvancedSkill(advancedSkillId, departmentId) {
  try {
    const [staffRes, activitiesRes, dutyTypesRes] = await Promise.all([
      supabase.from('staff').select('staff_id, advanced_skills').eq('department_id', departmentId).contains('advanced_skills', [advancedSkillId]),
      supabase.from('activity_types').select('activity_id, required_advanced_skills').eq('department_id', departmentId).contains('required_advanced_skills', [advancedSkillId]),
      supabase.from('duty_types').select('duty_type_id, required_advanced_skills').eq('department_id', departmentId).contains('required_advanced_skills', [advancedSkillId]),
    ]);
    if (staffRes.error) throw staffRes.error;
    if (activitiesRes.error) throw activitiesRes.error;
    if (dutyTypesRes.error) throw dutyTypesRes.error;

    for (const s of staffRes.data || []) {
      const { error } = await supabase
        .from('staff')
        .update({ advanced_skills: (s.advanced_skills || []).filter(id => id !== advancedSkillId) })
        .eq('staff_id', s.staff_id);
      if (error) throw error;
    }
    for (const a of activitiesRes.data || []) {
      const { error } = await supabase
        .from('activity_types')
        .update({ required_advanced_skills: (a.required_advanced_skills || []).filter(id => id !== advancedSkillId) })
        .eq('activity_id', a.activity_id);
      if (error) throw error;
    }
    for (const d of dutyTypesRes.data || []) {
      const { error } = await supabase
        .from('duty_types')
        .update({ required_advanced_skills: (d.required_advanced_skills || []).filter(id => id !== advancedSkillId) })
        .eq('duty_type_id', d.duty_type_id);
      if (error) throw error;
    }
    // Planner places (2026-10-18_planner_jobs.sql) — skipped, not
    // failed, in a department that hasn't run that migration yet.
    const placesRes = await supabase.from('job_places').select('place_id, required_advanced_skills').eq('department_id', departmentId).contains('required_advanced_skills', [advancedSkillId]);
    if (placesRes.error && !isMissingTableError(placesRes.error)) throw placesRes.error;
    for (const p of placesRes.data || []) {
      const { error } = await supabase
        .from('job_places')
        .update({ required_advanced_skills: (p.required_advanced_skills || []).filter(id => id !== advancedSkillId) })
        .eq('place_id', p.place_id);
      if (error) throw error;
    }

    const { error } = await supabase
      .from('advanced_skills')
      .delete()
      .eq('advanced_skill_id', advancedSkillId);

    return { error };
  } catch (err) {
    console.error('deleteAdvancedSkill error:', err);
    return { error: err };
  }
}

// ============================================================
// PLANNER JOBS AND PLACES
// ============================================================
//
// The department's jobs (ED Day, Endoscopy...) and the places each one
// needs filling — see migrations/2026-10-18_planner_jobs.sql.

// A table that doesn't exist yet: PostgREST reports PGRST205 (schema
// cache miss), Postgres itself 42P01.
export function isMissingTableError(error) {
  return error?.code === 'PGRST205' || error?.code === '42P01';
}

// Which job a new card is, so cards made outside the Planner (Fortnight,
// Day view Add Activity, copy day/week, Excel import, older templates)
// carry their job too and never show as "not a job". Same location and
// activity, exact hours first, else the most-overlapping hours — a card
// made for one person's own shift still lands in its job
// (bestJobForNewCard in plannerUtils.js). Loaded once and kept briefly so an import adding
// hundreds of cards doesn't re-read the list each time; cleared whenever a
// job is added, changed or removed. A department that hasn't run the jobs
// migration gets no match, never an error.
const JOB_MATCHER_TTL_MS = 30 * 1000;
const jobMatcherCache = new Map(); // departmentId -> { at, jobTypes }

function clearJobMatcherCache() {
  jobMatcherCache.clear();
}

async function jobTypesForMatching(departmentId) {
  const cached = jobMatcherCache.get(departmentId);
  if (cached && Date.now() - cached.at < JOB_MATCHER_TTL_MS) return cached.jobTypes;
  const { data, error } = await supabase
    .from('job_types')
    .select('job_type_id, name, location_id, activity_id, start_time, end_time, active')
    .eq('department_id', departmentId);
  if (error && !isMissingTableError(error)) throw error;
  const jobTypes = data || [];
  jobMatcherCache.set(departmentId, { at: Date.now(), jobTypes });
  return jobTypes;
}

async function jobTypeIdMatcher(departmentId) {
  const jobTypes = await jobTypesForMatching(departmentId);
  return (row) => bestJobForNewCard(row, jobTypes)?.job_type_id || null;
}

// { job_type_id } to spread into a theatre_activities insert, or {} when
// no job matches — so the insert never names the column for nothing.
function jobField(match, row) {
  const id = match(row);
  return id ? { job_type_id: id } : {};
}

// Both lists in one go; `missing` means the migration hasn't been run in
// this database yet.
export async function getJobTypesAndPlaces(departmentId) {
  try {
    const [jobsRes, placesRes] = await Promise.all([
      supabase.from('job_types').select('*').eq('department_id', departmentId).order('sort_order').order('name'),
      supabase.from('job_places').select('*').eq('department_id', departmentId).order('sort_order').order('created_at'),
    ]);
    const error = jobsRes.error || placesRes.error;
    if (error) return { jobTypes: [], places: [], missing: isMissingTableError(error), error: isMissingTableError(error) ? null : error };
    return { jobTypes: jobsRes.data || [], places: placesRes.data || [], missing: false, error: null };
  } catch (err) {
    console.error('getJobTypesAndPlaces error:', err);
    return { jobTypes: [], places: [], missing: false, error: err };
  }
}

const JOB_TYPE_FIELDS = ['name', 'location_id', 'activity_id', 'start_time', 'end_time', 'sort_order', 'active'];
const JOB_PLACE_FIELDS = ['role', 'kind', 'grade', 'required_advanced_skills', 'min_count', 'sort_order'];
const pickFields = (fields, allowed) => Object.fromEntries(allowed.filter(k => fields[k] !== undefined).map(k => [k, fields[k]]));

export async function createJobType(departmentId, fields) {
  try {
    clearJobMatcherCache();
    const { data, error } = await supabase
      .from('job_types')
      .insert([{ department_id: departmentId, ...pickFields(fields, JOB_TYPE_FIELDS) }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('createJobType error:', err);
    return { data: null, error: err };
  }
}

export async function updateJobType(jobTypeId, fields) {
  try {
    clearJobMatcherCache();
    const { data, error } = await supabase
      .from('job_types')
      .update(pickFields(fields, JOB_TYPE_FIELDS))
      .eq('job_type_id', jobTypeId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('updateJobType error:', err);
    return { data: null, error: err };
  }
}

// Its places go with it. Cards and template entries made from it keep
// existing — their job_type_id is just cleared (ON DELETE SET NULL).
export async function deleteJobType(jobTypeId) {
  try {
    clearJobMatcherCache();
    const { error } = await supabase
      .from('job_types')
      .delete()
      .eq('job_type_id', jobTypeId);
    return { error };
  } catch (err) {
    console.error('deleteJobType error:', err);
    return { error: err };
  }
}

export async function createJobPlace(departmentId, jobTypeId, fields) {
  try {
    const { data, error } = await supabase
      .from('job_places')
      .insert([{ department_id: departmentId, job_type_id: jobTypeId, ...pickFields(fields, JOB_PLACE_FIELDS) }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('createJobPlace error:', err);
    return { data: null, error: err };
  }
}

export async function updateJobPlace(placeId, fields) {
  try {
    const { data, error } = await supabase
      .from('job_places')
      .update(pickFields(fields, JOB_PLACE_FIELDS))
      .eq('place_id', placeId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('updateJobPlace error:', err);
    return { data: null, error: err };
  }
}

// Bookings that filled this place keep their booking — their place_id is
// just cleared (ON DELETE SET NULL), so they read as extras on that job.
export async function deleteJobPlace(placeId) {
  try {
    const { error } = await supabase
      .from('job_places')
      .delete()
      .eq('place_id', placeId);
    return { error };
  } catch (err) {
    console.error('deleteJobPlace error:', err);
    return { error: err };
  }
}

// ------------------------------------------------------------
// Planner tab reads/writes
// ------------------------------------------------------------

// Everything the Planner grid shows for [rangeStartDate, +numDays): the
// cards, who's booked on them (with their own shift hours), the on-call
// slots, visiting doctors' names, and who's marked unavailable. Starts a
// day early so a night shift from the day before still counts when
// checking whether someone's hours clash.
export async function getPlannerRange(departmentId, rangeStartDate, numDays) {
  const from = new Date(rangeStartDate);
  from.setDate(from.getDate() - 1);
  const to = new Date(rangeStartDate);
  to.setDate(to.getDate() + numDays - 1);
  const fromStr = toLocalDateStr(from);
  const toStr = toLocalDateStr(to);

  try {
    const [cardsRes, assignRes, dutyRes, availRes] = await Promise.all([
      supabase
        .from('theatre_activities')
        .select('*, locations(name)')
        .eq('department_id', departmentId)
        .gte('date', fromStr)
        .lte('date', toStr),
      supabase
        .from('staff_assignments')
        .select('assignment_id, date, staff_id, location_id, shift_id, role, on_call, theatre_activity_id, place_id, staff(name, rank), shifts(name, start_time, end_time)')
        .eq('department_id', departmentId)
        .gte('date', fromStr)
        .lte('date', toStr),
      supabase
        .from('duty_assignments')
        .select('date, duty_type, staff_id, staff(name)')
        .eq('department_id', departmentId)
        .gte('date', fromStr)
        .lte('date', toStr),
      supabase
        .from('staff_availability')
        .select('staff_id, date, available, leave_type_id, staff!inner(department_id)')
        .eq('staff.department_id', departmentId)
        .eq('available', false)
        .gte('date', fromStr)
        .lte('date', toStr),
    ]);
    const error = cardsRes.error || assignRes.error || dutyRes.error || availRes.error;
    if (error) throw error;

    const cardIds = (cardsRes.data || []).map(c => c.theatre_activity_id);
    let visitors = [];
    if (cardIds.length) {
      const visitorsRes = await supabase
        .from('theatre_activity_visitors')
        .select('*')
        .in('theatre_activity_id', cardIds);
      if (visitorsRes.error) throw visitorsRes.error;
      visitors = visitorsRes.data || [];
    }

    return {
      data: {
        cards: cardsRes.data || [],
        assignments: assignRes.data || [],
        duties: dutyRes.data || [],
        unavailable: availRes.data || [],
        visitors,
      },
      error: null,
    };
  } catch (err) {
    console.error('getPlannerRange error:', err);
    return { data: null, error: err };
  }
}

// The shift a Planner card or booking is recorded under: an active shift
// with exactly these hours, or a new one named after the job. A person's
// shift is what payroll reads, so it has to match their real hours.
async function shiftForHours(departmentId, startTime, endTime, nameHint) {
  const { data: existing, error: findError } = await supabase
    .from('shifts')
    .select('shift_id')
    .eq('department_id', departmentId)
    .eq('start_time', startTime)
    .eq('end_time', endTime)
    .eq('active', true)
    .limit(1);
  if (findError) throw findError;
  if (existing && existing.length > 0) return existing[0].shift_id;

  const label = `${(nameHint || 'Shift').trim()} ${startTime.slice(0, 5)}–${endTime.slice(0, 5)}`;
  const { data: created, error: createError } = await createShift(departmentId, label, 'weekday', startTime, endTime, sessionForDutyTimes(startTime, endTime));
  if (createError) throw createError;
  return created.shift_id;
}

// One person's hours on one day (the Planner's booking menu): their
// booking moves to the shift with exactly these hours (made if need be), so
// FTE, rest checks and payroll all read the new hours. The card's own
// hours, and everyone else on it, are unchanged.
export async function setBookingHours(departmentId, assignmentId, startTime, endTime) {
  try {
    const shiftId = await shiftForHours(departmentId, startTime, endTime, 'Adjusted');
    const { error } = await supabase.from('staff_assignments').update({ shift_id: shiftId }).eq('assignment_id', assignmentId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// A job dropped onto a day: an empty card for it with the job's hours.
// extra: more theatre_activities fields, e.g. the import's required_grade.
export async function createPlannerCard(departmentId, dateStr, job, extra = {}) {
  try {
    const shiftId = await shiftForHours(departmentId, job.start_time, job.end_time, job.name);
    const { data, error } = await supabase
      .from('theatre_activities')
      .insert([{
        department_id: departmentId,
        date: dateStr,
        location_id: job.location_id,
        activity_id: job.activity_id,
        shift_id: shiftId,
        start_time: job.start_time,
        end_time: job.end_time,
        job_type_id: job.job_type_id,
        ...extra,
      }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('createPlannerCard error:', err);
    return { data: null, error: err };
  }
}

// The Planner's + One-off card: a card for one day that isn't a job (a
// visiting clinic, an extra list), with its own senior and junior places
// (theatre_activities.extra_*_places), so it's filled, offered and
// suggested like any other.
export async function createOneOffCard(departmentId, dateStr, { locationId, activityId, startTime, endTime, seniorPlaces, juniorPlaces }) {
  try {
    const shiftId = await shiftForHours(departmentId, startTime, endTime, 'One-off');
    const { data, error } = await supabase
      .from('theatre_activities')
      .insert([{
        department_id: departmentId,
        date: dateStr,
        location_id: locationId,
        activity_id: activityId,
        shift_id: shiftId,
        start_time: startTime,
        end_time: endTime,
        extra_senior_places: seniorPlaces,
        extra_junior_places: juniorPlaces,
      }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Books staffId onto a card — into placeId, or as an extra when placeId is
// null — working the card's own hours.
export async function bookPlannerPlace(departmentId, card, staffId, placeId, role, jobName) {
  // A card's own extra place isn't a job_places row (plannerUtils
  // extraPlacesFor): booked without one, it fills the place by grade.
  if (placeId && String(placeId).startsWith('extra:')) placeId = null;
  try {
    const shiftId = await shiftForHours(departmentId, card.start_time, card.end_time, jobName);
    const { data, error } = await supabase
      .from('staff_assignments')
      .insert([{
        department_id: departmentId,
        date: card.date,
        location_id: card.location_id,
        staff_id: staffId,
        shift_id: shiftId,
        role,
        theatre_activity_id: card.theatre_activity_id,
        place_id: placeId,
        on_call: false,
      }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('bookPlannerPlace error:', err);
    return { data: null, error: err };
  }
}

// The + on a Planner card: how many extra senior and junior places that
// one card has on top of its job's (migrations/2026-11-19b_card_extra_places.sql).
export async function setCardExtraPlaces(theatreActivityId, seniorCount, juniorCount) {
  try {
    const { error } = await supabase
      .from('theatre_activities')
      .update({ extra_senior_places: Math.max(0, seniorCount), extra_junior_places: Math.max(0, juniorCount) })
      .eq('theatre_activity_id', theatreActivityId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function setPlannerVisitor(departmentId, theatreActivityId, placeId, slot, name) {
  try {
    const { data, error } = await supabase
      .from('theatre_activity_visitors')
      .upsert([{ department_id: departmentId, theatre_activity_id: theatreActivityId, place_id: placeId, slot, name: name.trim() }], { onConflict: 'theatre_activity_id,place_id,slot' })
      .select()
      .single();
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Visitors on a set of cards, with their place's role name, for the Day
// view.
export async function getVisitorsForActivities(theatreActivityIds) {
  if (!theatreActivityIds || theatreActivityIds.length === 0) return { data: [], error: null };
  try {
    const { data, error } = await supabase
      .from('theatre_activity_visitors')
      .select('*, job_places(role, grade)')
      .in('theatre_activity_id', theatreActivityIds);
    return { data: data || [], error };
  } catch (err) {
    return { data: [], error: err };
  }
}

// One day's visitors shaped like getStaffAssignmentsForDate rows (working
// their card's hours), so the staff app's "who is where" lists them with
// everyone else. staff_id is a made-up 'visitor:…' key — they aren't staff.
export async function getVisitorAssignmentsForDate(departmentId, date) {
  const dateStr = toLocalDateStr(date);
  try {
    const { data, error } = await supabase
      .from('theatre_activity_visitors')
      .select('visitor_id, name, role, source, theatre_activity_id, job_places(role), theatre_activities!inner(date, location_id, activity_id, start_time, end_time, locations(name), shifts(name, start_time, end_time))')
      .eq('department_id', departmentId)
      .eq('theatre_activities.date', dateStr);
    if (error) throw error;
    const rows = (data || []).map(v => {
      const ta = v.theatre_activities;
      return {
        assignment_id: `visitor:${v.visitor_id}`,
        staff_id: `visitor:${v.visitor_id}`,
        visitor: true,
        source: v.source,
        date: ta.date,
        role: v.role || v.job_places?.role || 'visitor',
        location_id: ta.location_id,
        theatre_activity_id: v.theatre_activity_id,
        on_call: false,
        staff: { name: v.name },
        locations: ta.locations,
        shifts: { name: ta.shifts?.name || 'Visitor', start_time: ta.start_time || ta.shifts?.start_time, end_time: ta.end_time || ta.shifts?.end_time },
        theatre_activities: { activity_id: ta.activity_id },
      };
    });
    return { data: rows, error: null };
  } catch (err) {
    console.error('getVisitorAssignmentsForDate error:', err);
    return { data: [], error: err };
  }
}

// Renames a visitor in place — also the ones DR App adds with no place.
export async function renamePlannerVisitor(visitorId, name) {
  try {
    const { error } = await supabase.from('theatre_activity_visitors').update({ name: name.trim() }).eq('visitor_id', visitorId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function deletePlannerVisitor(visitorId) {
  try {
    const { error } = await supabase.from('theatre_activity_visitors').delete().eq('visitor_id', visitorId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Saves one Monday-start week's cards as a new week template — what
// applyWeekTemplate later lays back down. cards: that week's
// theatre_activities rows, each with a `jobTypeId` (matched or stored).
export async function saveWeekAsTemplate(departmentId, name, weekStartDate, cards) {
  try {
    const { data: template, error: templateError } = await createWeekTemplate(departmentId, name);
    if (templateError) throw templateError;
    const monday = new Date(`${toLocalDateStr(weekStartDate)}T00:00:00`);
    const rows = cards.map(c => {
      const dayOfWeek = Math.round((new Date(`${c.date}T00:00:00`) - monday) / 86400000);
      const row = {
        week_template_id: template.week_template_id,
        day_of_week: dayOfWeek,
        location_id: c.location_id,
        activity_id: c.activity_id,
        start_time: c.start_time,
        end_time: c.end_time,
        session: sessionForDutyTimes(c.start_time, c.end_time),
      };
      if (c.jobTypeId) row.job_type_id = c.jobTypeId;
      return row;
    });
    if (rows.length) {
      const { error } = await supabase.from('week_template_entries').insert(rows);
      if (error) throw error;
    }
    return { data: template, error: null };
  } catch (err) {
    console.error('saveWeekAsTemplate error:', err);
    return { data: null, error: err };
  }
}

// ------------------------------------------------------------
// Converting older cards to jobs
// ------------------------------------------------------------

// Supabase returns at most 1000 rows per request; this pages through.
async function fetchAllRows(makeQuery, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
}

// Every card, ever, and every week template entry with no job stored —
// what the Convert to jobs tool groups up.
export async function getCardsWithoutJob(departmentId) {
  try {
    const [cards, entries] = await Promise.all([
      fetchAllRows(() => supabase
        .from('theatre_activities')
        .select('theatre_activity_id, date, location_id, activity_id, start_time, end_time, job_type_id')
        .eq('department_id', departmentId)
        .is('job_type_id', null)
        .order('theatre_activity_id')),
      fetchAllRows(() => supabase
        .from('week_template_entries')
        .select('week_template_entry_id, location_id, activity_id, start_time, end_time, job_type_id, week_templates!inner(department_id)')
        .eq('week_templates.department_id', departmentId)
        .is('job_type_id', null)
        .order('week_template_entry_id')),
    ]);
    return { data: { cards, entries }, error: null };
  } catch (err) {
    console.error('getCardsWithoutJob error:', err);
    return { data: null, error: err };
  }
}

// Stamps jobTypeId onto these cards and template entries. Only ever sets
// job_type_id — nobody's booking, hours or anything else changes.
export async function stampJobOnCards(jobTypeId, cardIds, entryIds) {
  const CHUNK = 200;
  try {
    for (let i = 0; i < cardIds.length; i += CHUNK) {
      const { error } = await supabase.from('theatre_activities').update({ job_type_id: jobTypeId }).in('theatre_activity_id', cardIds.slice(i, i + CHUNK));
      if (error) throw error;
    }
    for (let i = 0; i < entryIds.length; i += CHUNK) {
      const { error } = await supabase.from('week_template_entries').update({ job_type_id: jobTypeId }).in('week_template_entry_id', entryIds.slice(i, i + CHUNK));
      if (error) throw error;
    }
    return { error: null };
  } catch (err) {
    console.error('stampJobOnCards error:', err);
    return { error: err };
  }
}

// Which advanced skills a staff member holds — settable by an officer from
// the Staff and Availability tab. Staff can hold more than one.
export async function updateStaffAdvancedSkills(staffId, advancedSkillIds) {
  try {
    const { data, error } = await supabase
      .from('staff')
      .update({ advanced_skills: advancedSkillIds })
      .eq('staff_id', staffId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateStaffAdvancedSkills error:', err);
    return { data: null, error: err };
  }
}

// Which advanced skills are required (any one of them) to be offered for
// this Activity's assignment slots. Empty = no restriction, same as
// locations.allowed_activity_ids.
export async function updateActivityTypeRequiredSkills(activityId, advancedSkillIds) {
  try {
    const { data, error } = await supabase
      .from('activity_types')
      .update({ required_advanced_skills: advancedSkillIds })
      .eq('activity_id', activityId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateActivityTypeRequiredSkills error:', err);
    return { data: null, error: err };
  }
}

// Same as updateActivityTypeRequiredSkills, for a Duty Type's on-call slot.
export async function updateDutyTypeRequiredSkills(dutyTypeId, advancedSkillIds) {
  try {
    const { data, error } = await supabase
      .from('duty_types')
      .update({ required_advanced_skills: advancedSkillIds })
      .eq('duty_type_id', dutyTypeId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateDutyTypeRequiredSkills error:', err);
    return { data: null, error: err };
  }
}

// Free-text leave/special code on a staff_assignments row — separate from
// createStaffAssignment/updateStaffAssignment so setting it doesn't disturb
// the staff/role/shift fields those two are already responsible for.
export async function updateStaffAssignmentLeaveCode(assignmentId, leaveCode) {
  console.log('updateStaffAssignmentLeaveCode called', assignmentId, leaveCode);
  const normalizedLeaveCode = leaveCode ? leaveCode : null;

  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .update({ leave_code: normalizedLeaveCode })
      .eq('assignment_id', assignmentId)
      .select();

    return { data, error };
  } catch (err) {
    console.error('updateStaffAssignmentLeaveCode error:', err);
    return { data: null, error: err };
  }
}

export async function updateStaffPayrollNumber(staffId, payrollNumber) {
  console.log('updateStaffPayrollNumber called', staffId, payrollNumber);

  try {
    const { error } = await supabase
      .from('staff')
      .update({ payroll_number: payrollNumber || null })
      .eq('staff_id', staffId);

    return { error };
  } catch (err) {
    console.error('updateStaffPayrollNumber error:', err);
    return { error: err };
  }
}

export async function updateStaffPositionId(staffId, positionId) {
  console.log('updateStaffPositionId called', staffId, positionId);

  try {
    const { error } = await supabase
      .from('staff')
      .update({ position_id: positionId || null })
      .eq('staff_id', staffId);

    return { error };
  } catch (err) {
    console.error('updateStaffPositionId error:', err);
    return { error: err };
  }
}

export async function updateStaffCostCentre(staffId, costCentre) {
  console.log('updateStaffCostCentre called', staffId, costCentre);

  try {
    const { error } = await supabase
      .from('staff')
      .update({ cost_centre: costCentre || null })
      .eq('staff_id', staffId);

    return { error };
  } catch (err) {
    console.error('updateStaffCostCentre error:', err);
    return { error: err };
  }
}

export async function getDepartment(departmentId) {
  console.log('getDepartment called', departmentId);

  try {
    const { data, error } = await supabase
      .from('departments')
      .select('*')
      .eq('department_id', departmentId)
      .maybeSingle();

    return { data, error };
  } catch (err) {
    console.error('getDepartment error:', err);
    return { data: null, error: err };
  }
}

export async function updateDepartmentPayCentreNumber(departmentId, payCentreNumber) {
  console.log('updateDepartmentPayCentreNumber called', departmentId, payCentreNumber);

  try {
    const { error } = await supabase
      .from('departments')
      .update({ pay_centre_number: payCentreNumber || null })
      .eq('department_id', departmentId);

    return { error };
  } catch (err) {
    console.error('updateDepartmentPayCentreNumber error:', err);
    return { error: err };
  }
}

// See migrations/2026-08-24_coffee_place.sql — the café the Coffee Orders
// modal's "text the order" link is addressed to.
export async function updateDepartmentCoffeePlace(departmentId, coffeePlaceName, coffeePlacePhone) {
  console.log('updateDepartmentCoffeePlace called', departmentId, coffeePlaceName, coffeePlacePhone);

  try {
    const { error } = await supabase
      .from('departments')
      .update({ coffee_place_name: coffeePlaceName || null, coffee_place_phone: coffeePlacePhone || null })
      .eq('department_id', departmentId);

    return { error };
  } catch (err) {
    console.error('updateDepartmentCoffeePlace error:', err);
    return { error: err };
  }
}

export async function updateDepartmentCriticalNumbers(departmentId, criticalNumbers) {
  try {
    const { error } = await supabase
      .from('departments')
      .update({ critical_numbers: criticalNumbers })
      .eq('department_id', departmentId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function updateDepartmentShowCoffee(departmentId, showCoffee) {
  try {
    const { error } = await supabase
      .from('departments')
      .update({ show_coffee: showCoffee })
      .eq('department_id', departmentId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// Which Excel roster layout this department's Import tab uses (see
// migrations/2026-09-01_department_roster_import_format.sql) — a plain
// department setting, changed only by a super-admin from
// RosterExcelImportTab.jsx, since a department's own officers have no
// reason to see or pick a format other than their own.
export async function updateDepartmentRosterImportFormat(departmentId, format) {
  console.log('updateDepartmentRosterImportFormat called', departmentId, format);

  try {
    const { data, error } = await supabase
      .from('departments')
      .update({ roster_import_format: format })
      .eq('department_id', departmentId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateDepartmentRosterImportFormat error:', err);
    return { data: null, error: err };
  }
}

// Morning/Afternoon/Night boundary times (see
// migrations/2026-08-31_department_session_times.sql and
// shiftSessionUtils.js's getSessionGroups/getDepartmentSessionBoundaries).
// boundaries is { morningStart, morningEnd, afternoonStart, afternoonEnd,
// nightStart, nightEnd } — the same shape getDepartmentSessionBoundaries
// returns, saved back as a full set rather than one field at a time since
// the Settings form edits all six together.
export async function updateDepartmentSessionTimes(departmentId, boundaries) {
  console.log('updateDepartmentSessionTimes called', departmentId, boundaries);

  try {
    const { data, error } = await supabase
      .from('departments')
      .update({
        morning_start: boundaries.morningStart,
        morning_end: boundaries.morningEnd,
        afternoon_start: boundaries.afternoonStart,
        afternoon_end: boundaries.afternoonEnd,
        night_start: boundaries.nightStart,
        night_end: boundaries.nightEnd,
      })
      .eq('department_id', departmentId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateDepartmentSessionTimes error:', err);
    return { data: null, error: err };
  }
}

// All staff_assignments for a department across a Mon-Sun week, with the
// staff's name/payroll_number, shift start/end times, and linked activity
// attached — the data source for the payroll Excel export, and (joined
// with refData.activities client-side for each row's activity_type
// abbreviation) the Fortnight view's abridged day cells. Mirrors
// getAllOnCallAssignmentsForWeek's "whole department, date range" shape
// rather than getStaffAssignmentsForWeek's single-staff one, since both
// consumers need every staff member at once.
// The staff app's Week tab, Whole department: everyone's bookings and on
// call for seven days from weekStartStr (names, places and hours only).
export async function getDepartmentWeek(departmentId, weekStartStr) {
  const end = new Date(`${weekStartStr}T00:00:00`);
  end.setDate(end.getDate() + 6);
  const endStr = toLocalDateStr(end);
  const [booked, duties] = await Promise.all([
    supabase.from('staff_assignments')
      .select('assignment_id, date, staff_id, on_call, leave_code, location_id, staff(name, rank), locations(name), shifts(start_time, end_time)')
      .eq('department_id', departmentId).gte('date', weekStartStr).lte('date', endStr),
    supabase.from('duty_assignments')
      .select('duty_id, date, staff_id, duty_type, staff(name)')
      .eq('department_id', departmentId).gte('date', weekStartStr).lte('date', endStr),
  ]);
  return { data: { bookings: booked.data || [], duties: duties.data || [] }, error: booked.error || duties.error || null };
}

export async function getAllStaffAssignmentsForRange(departmentId, rangeStartDate, numDays) {
  console.log('getAllStaffAssignmentsForRange called', departmentId, rangeStartDate, numDays);
  const startStr = toLocalDateStr(rangeStartDate);
  const endDate = new Date(rangeStartDate);
  endDate.setDate(endDate.getDate() + numDays - 1);
  const endStr = toLocalDateStr(endDate);

  try {
    const { data, error } = await supabase
      .from('staff_assignments')
      .select('*, staff(name, payroll_number, rank), locations(name), shifts(name, start_time, end_time, session), theatre_activities(activity_id, start_time, end_time)')
      .eq('department_id', departmentId)
      .gte('date', startStr)
      .lte('date', endStr)
      .order('date');

    console.log('All staff assignments for range:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getAllStaffAssignmentsForRange error:', err);
    return { data: [], error: err };
  }
}

// Whole department's duty_assignments (on-call etc.) across a date range —
// the Fortnight grid's other data source alongside
// getAllStaffAssignmentsForRange, since duty-type assignments no longer
// create a staff_assignments row at all (see assignStaffFortnight).
export async function getDutyAssignmentsForRange(departmentId, rangeStartDate, numDays) {
  console.log('getDutyAssignmentsForRange called', departmentId, rangeStartDate, numDays);
  const startStr = toLocalDateStr(rangeStartDate);
  const endDate = new Date(rangeStartDate);
  endDate.setDate(endDate.getDate() + numDays - 1);
  const endStr = toLocalDateStr(endDate);

  try {
    const { data, error } = await supabase
      .from('duty_assignments')
      .select('*, staff(name)')
      .eq('department_id', departmentId)
      .gte('date', startStr)
      .lte('date', endStr)
      .order('date');

    console.log('Duty assignments for range:', data?.length || 0, error);
    return { data: data || [], error };
  } catch (err) {
    console.error('getDutyAssignmentsForRange error:', err);
    return { data: [], error: err };
  }
}

// ============================================================
// FORTNIGHT VIEW — person-first assignment into the same
// staff_assignments/theatre_activities tables the Day view uses (see
// migrations/2026-08-23_activity_abbreviation_and_fortnight_unify.sql,
// which drops the old separate, disconnected staff_shift_allocations
// table this used to read/write instead). getAllStaffAssignmentsForRange
// above is the read side; assignStaffFortnight below is the write side.
// ============================================================

// Adds staffId to the shift/location/activity picked in the Fortnight
// wizard.
//
// If the activity picked is one a duty type auto-created for itself (see
// createDutyType) — e.g. "ED On-Call" — this is a duty assignment, not a
// real activity: it only upserts the matching duty_assignments row and
// stops there. No theatre_activities card is created for it, exactly like
// assigning that duty type from the Duty Assignments panel — otherwise it
// would show as an ordinary card grouped into Morning/Afternoon/Night,
// which is the exact bug this was built to avoid.
//
// Otherwise, finds an existing theatre_activities card for this
// (date, location, activity) with a session overlapping the picked
// shift's own and joins it if one exists — e.g. a second person picking
// the same AM Endoscopy slot, even on a different shift that also covers
// the morning, lands on the same card — otherwise creates a new one
// using the shift's own times, same as a location's activity card always
// being time-scoped to match whichever shift it was created for.
//
// onCall marks the resulting staff_assignments row the same way the Day
// view's on-call checkbox does.
//
// theatreActivityIdOverride lets a caller join a specific existing card
// directly (used by the Fortnight junior wizard, which lists actual cards
// rather than a shift+location+activity combination) — the person's own
// shiftId may legitimately differ from whichever shift originally created
// that card (e.g. a registrar working a "Day" shift joining a card a
// consultant's "Long Day" shift created), so the normal find-by-shift_id
// lookup below would otherwise miss it and create a duplicate card.
export async function assignStaffFortnight(departmentId, date, staffId, shiftId, locationId, activityId, onCall = false, theatreActivityIdOverride = null) {
  console.log('assignStaffFortnight called', { departmentId, date, staffId, shiftId, locationId, activityId, onCall, theatreActivityIdOverride });
  const dateStr = toLocalDateStr(date);

  try {
    // No activity → no duty type to look up (duty types are activity-based)
    const { data: dutyType, error: dutyTypeError } = activityId ? await supabase
      .from('duty_types')
      .select('key')
      .eq('department_id', departmentId)
      .eq('activity_type_id', activityId)
      .maybeSingle() : { data: null, error: null };
    if (dutyTypeError) throw dutyTypeError;

    if (dutyType) {
      const { error } = await supabase
        .from('duty_assignments')
        .upsert(
          [{ department_id: departmentId, date: dateStr, duty_type: dutyType.key, staff_id: staffId }],
          { onConflict: 'department_id,date,duty_type' }
        );
      if (error) throw error;
      return { data: null, error: null };
    }

    const [{ data: candidateTaRows, error: findError }, { data: shift, error: shiftError }, { data: staffRow, error: staffError }] = await Promise.all([
      theatreActivityIdOverride
        ? { data: null, error: null }
        : (() => {
            let q = supabase
              .from('theatre_activities')
              .select('theatre_activity_id, start_time, end_time')
              .eq('department_id', departmentId)
              .eq('date', dateStr)
              .eq('location_id', locationId);
            q = activityId ? q.eq('activity_id', activityId) : q.is('activity_id', null);
            return q.order('theatre_activity_id');
          })(),
      supabase.from('shifts').select('start_time, end_time').eq('shift_id', shiftId).single(),
      supabase.from('staff').select('rank').eq('staff_id', staffId).single(),
    ]);
    if (findError) throw findError;
    if (shiftError) throw shiftError;
    if (staffError) throw staffError;

    // Same location+activity, an overlapping session — not an exact
    // shift_id match — is what makes two picks "the same card": two
    // people picking different shifts that both land in the same
    // session(s) (e.g. "Day" and "Long Day" both covering Morning) still
    // means one card, same as Add Activity's own duplicate check.
    //
    // The candidate has to cover EVERY session the picked shift spans,
    // not just overlap one of them — a card's session grouping on read
    // comes from ITS OWN stored start/end, not each person's real shift,
    // so joining a card that only partially covers this shift would
    // silently drop the uncovered part from display (e.g. an ED card
    // already exists at 08:00-18:00, and this person's own shift is
    // 10:30-20:30 — spanning into Night too; matching on "any" overlap
    // joined the day card and their Night hours never showed up
    // anywhere). Requiring full coverage means that case creates its own
    // card instead, using this shift's own times, so it naturally spans
    // every session it should — the cascade below still joins them onto
    // the pre-existing day card too, so they don't disappear from
    // Morning/Afternoon either.
    //
    // Earliest match wins if more than one fully covers it (no unique
    // constraint on this combination any more, so that's possible).
    let theatreActivityId;
    if (theatreActivityIdOverride) {
      theatreActivityId = theatreActivityIdOverride;
    } else {
      const pickedShiftGroups = getSessionGroups(shift);
      const match = (candidateTaRows || []).find(ta => {
        const taGroups = getSessionGroups({ start_time: ta.start_time, end_time: ta.end_time });
        return pickedShiftGroups.every(g => taGroups.includes(g));
      });
      theatreActivityId = match?.theatre_activity_id;
    }
    let alreadyOnCard = false;
    if (!theatreActivityId) {
      const match = await jobTypeIdMatcher(departmentId);
      const { data: newTa, error: createError } = await supabase
        .from('theatre_activities')
        .insert([{
          department_id: departmentId,
          date: dateStr,
          location_id: locationId,
          shift_id: shiftId,
          activity_id: activityId,
          start_time: shift.start_time,
          end_time: shift.end_time,
          ...jobField(match, { location_id: locationId, activity_id: activityId, start_time: shift.start_time, end_time: shift.end_time }),
        }])
        .select('theatre_activity_id')
        .single();
      if (createError) throw createError;
      theatreActivityId = newTa.theatre_activity_id;
    } else {
      const { count, error: dupError } = await supabase
        .from('staff_assignments')
        .select('assignment_id', { count: 'exact', head: true })
        .eq('theatre_activity_id', theatreActivityId)
        .eq('staff_id', staffId);
      if (dupError) throw dupError;
      alreadyOnCard = count > 0;
    }

    const { data: staffRanksForRole } = await getStaffRanks(departmentId);
    const rankRowForRole = staffRanksForRole.find(r => r.rank === staffRow.rank);
    // No matching rank (rank not set) defaults to the safer assumption —
    // needs supervision — rather than silently treating them as senior.
    const role = (!rankRowForRole || rankRowForRole.requires_supervision) ? 'registrar' : 'consultant';

    let data = null;
    if (!alreadyOnCard) {
      const result = await createStaffAssignment(departmentId, date, locationId, staffId, shiftId, role, null, theatreActivityId, onCall);
      if (result.error) throw result.error;
      data = result.data;
    }

    // A shift spanning more than one session (e.g. 10:30-22:00 covering
    // Afternoon + Night) shouldn't need adding by hand to every other card
    // for the SAME activity at this location that falls inside it —
    // mirrors cascadeAssignmentAcrossSections in the Day view, just
    // writing straight through instead of staging a draft, since Fortnight
    // has no draft/Complete-Allocation step of its own.
    //
    // Skipped when joining a specific card via theatreActivityIdOverride —
    // there the officer deliberately picked exactly one existing card (see
    // cardsInSessionForJunior in officer-roster-view-supabase.jsx), and
    // spilling onto sibling cards for the same activity/location would add
    // them somewhere they weren't asked to go.
    const shiftGroups = getSessionGroups(shift);
    if (!theatreActivityIdOverride && shiftGroups.length > 1) {
      const siblingsQ = supabase
        .from('theatre_activities')
        .select('theatre_activity_id, start_time, end_time')
        .eq('department_id', departmentId)
        .eq('date', dateStr)
        .eq('location_id', locationId)
        .neq('theatre_activity_id', theatreActivityId);
      const { data: siblings, error: siblingsError } = await (activityId
        ? siblingsQ.eq('activity_id', activityId)
        : siblingsQ.is('activity_id', null));
      if (siblingsError) throw siblingsError;

      for (const sibling of siblings || []) {
        const siblingGroups = getSessionGroups({ start_time: sibling.start_time, end_time: sibling.end_time });
        if (!siblingGroups.some(g => shiftGroups.includes(g))) continue;

        const { count: siblingCount, error: siblingDupError } = await supabase
          .from('staff_assignments')
          .select('assignment_id', { count: 'exact', head: true })
          .eq('theatre_activity_id', sibling.theatre_activity_id)
          .eq('staff_id', staffId);
        if (siblingDupError) throw siblingDupError;
        if (siblingCount > 0) continue;

        const { error: cascadeError } = await createStaffAssignment(departmentId, date, locationId, staffId, shiftId, role, null, sibling.theatre_activity_id, onCall);
        if (cascadeError) throw cascadeError;
      }
    }

    return { data, error: null, theatreActivityId };
  } catch (err) {
    console.error('assignStaffFortnight error:', err);
    return { data: null, error: err };
  }
}

// ============================================================
// ROSTER EXCEL IMPORT — WRITE
// ============================================================
//
// Takes the already-parsed output of parseConsultantWeek/parseRmoWeek/
// parseInternWeek (src/rosterExcelImport.js) and writes it into
// Supabase. Deliberately defaults to a dry run (dryRun: true) — this
// writes real roster data, so every call reports exactly what it would
// do (or did) per person/day, rather than silently succeeding or
// failing partway through with no record of what happened.
//
// The file being imported is treated as that date range's source of
// truth, not a patch: before writing anything new, every existing
// staff_assignments/theatre_activities row for the exact dates the file
// covers is deleted (see replaceExistingRosterForDates), so a re-issued
// roster fully replaces whatever was there rather than layering on top
// of it — a person dropped from a shift, or moved to a different
// location, in the new file shouldn't leave their old assignment sitting
// alongside the new one. Scoped tightly to those two tables and those
// exact dates/this department only: duty_assignments (on-call) and
// staff_availability (leave) are deliberately left untouched — the
// importer never wrote duty_assignments at all, and blanket-clearing
// availability risks silently un-flagging a manually-recorded absence
// (e.g. a same-day sick call) that the sheet has no way to know about.
//
// This delete-then-insert isn't wrapped in a single DB transaction — it's
// a plain sequence of awaited Supabase calls, same as the rest of this
// function. In practice that's fine because the Write button only
// unlocks after a dry run the officer has reviewed; a real import is
// expected to already be free of the blocking errors (unmapped codes,
// missing staff) that dry run would have surfaced.
//
// Resolution order per segment: staff name -> location name -> activity
// name -> an exact-matching (or newly created) shift -> a card via
// assignStaffFortnight, which already handles finding-or-joining an
// existing card by session overlap, deriving consultant/registrar from
// rank, and cascading across sessions for a shift spanning more than
// one — none of that needed rebuilding. A leave code writes no
// assignment at all (the "day off is the absence of a row" convention
// already used throughout this schema) and instead marks
// staff_availability unavailable for that date.
//
// Deliberately does NOT create missing locations/activities — those are
// structural and the department sets them up in Settings themselves; a
// segment naming one that doesn't exist is reported as a per-entry
// error, never silently invented.

// DD/MM/YYYY (as Excel displays it, and as extractConsultantWeek/
// extractRmoWeek/extractInternWeek's date row comes through) -> Date.
// Also accepts a 2-digit year (DD/MM/YY, e.g. edRosterExcelImport.js's
// "08/06/26") — confirmed 2026-08-31 via a real import silently landing in
// 1926: `new Date(year, ...)` treats any year under 100 as 1900+year, so a
// 2-digit year needs +2000 applied explicitly first. This app has no
// legitimate use for an actual 1900s date, so that mapping is unambiguous.
function parseExcelDate(ddmmyy) {
  // eslint-disable-next-line prefer-const
  let [d, m, y] = (ddmmyy || '').split('/').map(Number);
  if (!d || !m || !y) return null;
  if (y < 100) y += 2000;
  return new Date(y, m - 1, d);
}

// Exact-time match only (not nearest/session-bucket) — these times are
// real working hours that matter for fatigue tracking and payroll, so a
// 10:30-20:30 shift should never get silently folded into an existing
// 10:30-21:00 one just because they're close.
export async function findOrCreateShift(departmentId, startTime, endTime) {
  if (!startTime || !endTime) {
    return { data: null, error: new Error('Cannot resolve a shift without both a start and end time') };
  }

  try {
    const { data: existing, error: findError } = await supabase
      .from('shifts')
      .select('shift_id')
      .eq('department_id', departmentId)
      .eq('start_time', startTime)
      .eq('end_time', endTime)
      .eq('active', true)
      .limit(1);
    if (findError) throw findError;
    if (existing && existing.length > 0) return { data: existing[0].shift_id, error: null };

    const session = sessionForDutyTimes(startTime, endTime);
    const { data: newShift, error: createError } = await createShift(
      departmentId, `Imported ${startTime}–${endTime}`, 'weekday', startTime, endTime, session
    );
    if (createError) throw createError;
    return { data: newShift.shift_id, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Every distinct date the parsed week actually covers, as toLocalDateStr
// strings — scopes importRosterWeek's delete-then-replace to exactly the
// dates on the file, never a wider window. Reads dates off every person
// (not just the first) purely defensively; in practice
// parseConsultantWeek/parseRmoWeek/parseInternWeek/parseEdWeek all stamp
// the same 7 dates onto every person for a given week.
function rosterDateStrsFromPeople(people) {
  const dateStrs = new Set();
  people.forEach(person => {
    person.days.forEach(day => {
      const date = parseExcelDate(day.date);
      if (date) dateStrs.add(toLocalDateStr(date));
    });
  });
  return Array.from(dateStrs);
}

// Counts (and, unless dryRun, deletes) every staff_assignments/
// theatre_activities row for this department across exactly these dates —
// see importRosterWeek's header for why a re-import replaces rather than
// merges. Always counts first, dry run or not: the dry-run preview needs
// the number even though it isn't deleting anything yet.
//
// dutyKeys: the on-call duty types this import writes (see
// importRosterWeek) — their duty_assignments rows on these dates are
// replaced too, so a re-import never leaves a previous import's on-call
// behind. Other duty types (e.g. "Anaesthetics (AM)") are never touched.
// keepOnCall: on-call bookings (staff_assignments.on_call) stay, with the
// cards they're on; dutyKeys is empty then too (see importRosterWeek).
async function replaceExistingRosterForDates(departmentId, dateStrs, dryRun, dutyKeys = [], keepOnCall = false) {
  if (dateStrs.length === 0) return { existingAssignmentCount: 0, existingCardCount: 0, existingDutyCount: 0 };

  let existingDutyCount = 0;
  if (dutyKeys.length > 0) {
    const { count, error: dutyCountError } = await supabase
      .from('duty_assignments')
      .select('duty_id', { count: 'exact', head: true })
      .eq('department_id', departmentId)
      .in('date', dateStrs)
      .in('duty_type', dutyKeys);
    if (dutyCountError) throw dutyCountError;
    existingDutyCount = count || 0;
  }

  const notOnCall = (q) => (keepOnCall ? q.or('on_call.is.null,on_call.eq.false') : q);
  // Cards holding an on-call booking that's being kept stay too.
  let keptCardIds = [];
  if (keepOnCall) {
    const { data: onCallRows, error: onCallError } = await supabase
      .from('staff_assignments')
      .select('theatre_activity_id')
      .eq('department_id', departmentId)
      .in('date', dateStrs)
      .eq('on_call', true);
    if (onCallError) throw onCallError;
    keptCardIds = [...new Set((onCallRows || []).map(r => r.theatre_activity_id).filter(Boolean))];
  }
  const notKeptCard = (q) => (keptCardIds.length ? q.not('theatre_activity_id', 'in', `(${keptCardIds.join(',')})`) : q);

  const { count: existingAssignmentCount, error: assignCountError } = await notOnCall(supabase
    .from('staff_assignments')
    .select('assignment_id', { count: 'exact', head: true })
    .eq('department_id', departmentId)
    .in('date', dateStrs));
  if (assignCountError) throw assignCountError;

  const { count: existingCardCount, error: cardCountError } = await notKeptCard(supabase
    .from('theatre_activities')
    .select('theatre_activity_id', { count: 'exact', head: true })
    .eq('department_id', departmentId)
    .in('date', dateStrs));
  if (cardCountError) throw cardCountError;

  if (!dryRun) {
    // Assignments first, then their cards — not relying on the FK's own
    // ON DELETE CASCADE (theatre_activities -> staff_assignments) since a
    // pre-migration or otherwise cardless assignment row (null
    // theatre_activity_id) wouldn't be reached by that cascade anyway;
    // deleting both directly by department+date covers every row either
    // way.
    const { error: deleteAssignError } = await notOnCall(supabase
      .from('staff_assignments')
      .delete()
      .eq('department_id', departmentId)
      .in('date', dateStrs));
    if (deleteAssignError) throw deleteAssignError;

    const { error: deleteCardsError } = await notKeptCard(supabase
      .from('theatre_activities')
      .delete()
      .eq('department_id', departmentId)
      .in('date', dateStrs));
    if (deleteCardsError) throw deleteCardsError;

    if (dutyKeys.length > 0) {
      const { error: deleteDutyError } = await supabase
        .from('duty_assignments')
        .delete()
        .eq('department_id', departmentId)
        .in('date', dateStrs)
        .in('duty_type', dutyKeys);
      if (deleteDutyError) throw deleteDutyError;
    }
  }

  return { existingAssignmentCount: existingAssignmentCount || 0, existingCardCount: existingCardCount || 0, existingDutyCount };
}

// people: the array returned by parseConsultantWeek/parseRmoWeek/
// parseInternWeek. refLists: { staffList, locations, activities,
// leaveTypes, nameMappings } — already-loaded department reference data
// (e.g. officer-roster-view-supabase.jsx's refData), passed in rather
// than fetched again. nameMappings ({ location: { lowercased name:
// location_id }, activity: { ...: activity_id }, staff: { staffLabelKey:
// staff_id } }) comes from the officer's saved roster_import_mappings: a
// name a code points at that the department doesn't have by that exact
// name, or a person's label that doesn't match their staff record.
//
// Error results carry what's needed to fix them from the results list —
// unmappedCode (+ within, for half of a split code), missingLocation /
// missingActivity, or unmatchedLabel (+ the person's section/fte) — see
// RosterExcelImportTab.jsx's Map… button.
//
// addUnnamedAsUnfilled: a row with shifts but no name (person.unnamed)
// becomes empty, graded cards — unfilled on the roster, ready for the
// officer to offer for volunteering at the right level — instead of an
// error. See importUnnamedAsUnfilled below.
//
// On call: the classic format's CALL OBLIGATION notes ("Oncall", "Anaes",
// "Obs", "Oncall + Anaes"...) and its "EDL + OC" shift become
// duty_assignments in refLists.dutyTypes' matching on-call slots (see
// dutyTypeForOnCallKind), replacing those slots on the file's dates. The
// shift-list format (shiftListRosterExcelImport.js) names its slots
// instead — day.onCallDuties, matched to a duty type by label — and
// replaces the slots it names.
//
// A segment can name its job (segment.job, the shift-list format's ED Flow
// vs ED Fast Track, which share location, activity and hours); otherwise
// the job comes from the hours (jobForImportedShift). A day resolving to
// { availability: true/false } marks the person available or unavailable.
//
// Two or more people down for the same slot on the same day is a clash
// (e.g. one on "EDL + OC" with "Oncall + Anaes" and an anaesthetist on
// clinic with "Anaes" — usually the EDL person does ED on call and the
// other does Anaesthetics). Each clash comes back as an 'on call clash'
// result naming the candidates, with the "EDL + OC" person as the
// suggestion; the officer picks one in the preview, passed back as
// onCallChoices ({ clashKey: staff_id, or '' for nobody }). A real run
// with any clash still unchosen writes nothing at all.
export async function importRosterWeek(departmentId, people, refLists, { dryRun = true, onProgress, addUnnamedAsUnfilled = false, onCallChoices = {}, keepOnCall = false } = {}) {
  const { staffList, locations, activities, leaveTypes, dutyTypes = [], nameMappings = { location: {}, activity: {}, staff: {} } } = refLists;
  const findLocation = (name) => {
    const key = name.trim().toLowerCase();
    return locations.find(l => l.name.trim().toLowerCase() === key)
      || locations.find(l => l.location_id === nameMappings.location[key]);
  };
  const findActivity = (name) => {
    if (!name) return null;
    const key = name.trim().toLowerCase();
    return activities.find(a => a.name.trim().toLowerCase() === key)
      || activities.find(a => a.activity_id === nameMappings.activity[key]);
  };
  const results = [];

  // Only a file with a notes row (the classic format's consultant/locum
  // sections) speaks for on-call at all — an ED-format import leaves the
  // duty roster exactly as it is.
  // keepOnCall: the file's on call is ignored and the department's stays
  // exactly as it is (nothing deleted, nothing written).
  if (keepOnCall) people = people.map(p => ({ ...p, days: p.days.map(({ rawOnCall, onCallDuties, ...d }) => d) }));
  const fileHasOnCallNotes = people.some(p => p.days.some(d => 'rawOnCall' in d));
  const onCallDutyByKind = {};
  if (fileHasOnCallNotes) {
    Object.keys(ON_CALL_KIND_LABEL).forEach(kind => { onCallDutyByKind[kind] = dutyTypeForOnCallKind(kind, dutyTypes); });
  }
  const dutyTypeNamed = (label) => {
    const want = label.trim().toLowerCase();
    return dutyTypes.find(dt => dt.active !== false && (dt.label || '').trim().toLowerCase() === want) || null;
  };
  // The slots a shift-list file names, wherever it names them.
  const namedOnCallDuties = new Map(); // label -> duty type
  people.forEach(p => p.days.forEach(d => (d.onCallDuties || []).forEach(label => {
    const dt = dutyTypeNamed(label);
    if (dt) namedOnCallDuties.set(label, dt);
  })));
  const managedDutyKeys = [...new Set([
    ...Object.values(onCallDutyByKind).filter(Boolean).map(dt => dt.key),
    ...Array.from(namedOnCallDuties.values()).map(dt => dt.key),
  ])];

  const staffFor = (person) => {
    const mappedStaffId = nameMappings.staff?.[staffLabelKey(person.rawLabel)];
    return (mappedStaffId && staffList.find(s => s.staff_id === mappedStaffId)) || matchStaffName(person.rawLabel, staffList);
  };

  // Every on-call claim on the file, gathered before anything is deleted
  // so an unchosen clash can stop a real run up front. Unmatched people
  // are left out here — they're already reported below.
  const onCallSlots = new Map(); // "dateStr|dutyKey" -> { date, dutyType, candidates: [{ staffId, staffName, rawLabel, onEdl }] }
  const onCallResults = [];
  if (fileHasOnCallNotes || namedOnCallDuties.size > 0 || people.some(p => p.days.some(d => d.onCallDuties?.length))) {
    people.forEach(person => {
      if (person.unnamed) return;
      const staff = staffFor(person);
      if (!staff) return;
      person.days.forEach(day => {
        const claims = [
          ...(fileHasOnCallNotes ? onCallKindsForDay(day) : []).map(kind => ({ dutyType: onCallDutyByKind[kind], name: ON_CALL_KIND_LABEL[kind], named: false })),
          ...(day.onCallDuties || []).map(label => ({ dutyType: namedOnCallDuties.get(label) || null, name: label, named: true })),
        ];
        claims.forEach(({ dutyType, name, named }) => {
          const onCallEntry = { rawLabel: person.rawLabel, staffId: staff.staff_id, staffName: staff.name, date: day.date };
          const date = parseExcelDate(day.date);
          if (!dutyType) {
            onCallResults.push({
              ...onCallEntry,
              ok: false,
              reason: named
                ? `On call (${name}) — no on-call slot called "${name}" in Settings → On-call and duty types, not imported`
                : `On call (${name}) — no single matching on-call slot in the department's duty types, not imported`,
            });
            return;
          }
          if (!date) {
            onCallResults.push({ ...onCallEntry, ok: false, reason: `Could not parse date "${day.date}"` });
            return;
          }
          const slotKey = `${toLocalDateStr(date)}|${dutyType.key}`;
          if (!onCallSlots.has(slotKey)) onCallSlots.set(slotKey, { date, dateLabel: day.date, dutyType, candidates: [] });
          const slot = onCallSlots.get(slotKey);
          const onEdl = (day.rawShift || '').trim() === 'EDL + OC';
          const existing = slot.candidates.find(c => c.staffId === staff.staff_id);
          if (existing) existing.onEdl = existing.onEdl || onEdl;
          else slot.candidates.push({ staffId: staff.staff_id, staffName: staff.name, rawLabel: person.rawLabel, onEdl });
        });
      });
    });
  }

  // slot -> who it's written for (staff_id), '' for nobody, undefined for
  // a clash still waiting on the officer.
  const onCallWinners = [];
  let unchosenClashes = 0;
  onCallSlots.forEach((slot, slotKey) => {
    if (slot.candidates.length === 1) {
      onCallWinners.push({ slot, staffId: slot.candidates[0].staffId, result: { ...slot.candidates[0], date: slot.dateLabel, ok: true, action: 'on call', dutyLabel: slot.dutyType.label } });
      return;
    }
    const edlCandidates = slot.candidates.filter(c => c.onEdl);
    const choice = onCallChoices[slotKey];
    const chosen = choice !== undefined && (choice === '' || slot.candidates.some(c => c.staffId === choice)) ? choice : undefined;
    const result = {
      rawLabel: slot.dutyType.label,
      date: slot.dateLabel,
      ok: chosen !== undefined,
      action: 'on call clash',
      clashKey: slotKey,
      dutyLabel: slot.dutyType.label,
      candidates: slot.candidates,
      suggestedStaffId: edlCandidates.length === 1 ? edlCandidates[0].staffId : null,
      chosenStaffId: chosen,
      reason: chosen === undefined ? `${slot.candidates.length} people down for ${slot.dutyType.label} — choose who's on call` : undefined,
    };
    if (chosen === undefined) {
      unchosenClashes++;
      onCallResults.push(result);
    } else if (chosen === '') {
      onCallResults.push(result);
    } else {
      onCallWinners.push({ slot, staffId: chosen, result });
    }
  });

  if (!dryRun && unchosenClashes > 0) {
    return {
      data: [...onCallResults, ...onCallWinners.map(w => w.result)],
      error: new Error(`Choose who's on call for ${unchosenClashes} on-call clash${unchosenClashes === 1 ? '' : 'es'} in the dry run first — nothing was written`),
      deletionSummary: null,
    };
  }

  const dateStrs = rosterDateStrsFromPeople(people);
  let deletionSummary;
  let jobTypes;
  try {
    jobTypes = await jobTypesForMatching(departmentId);
    const { existingAssignmentCount, existingCardCount, existingDutyCount } = await replaceExistingRosterForDates(departmentId, dateStrs, dryRun, managedDutyKeys, keepOnCall);
    deletionSummary = { dateStrs, existingAssignmentCount, existingCardCount, existingDutyCount, applied: !dryRun && dateStrs.length > 0 };
  } catch (err) {
    return { data: [], error: err, deletionSummary: null };
  }

  // Each shift goes into its job (ED Day, ED Evening...) by its hours —
  // exact, else the job it overlaps most, interns into the intern jobs
  // (jobForImportedShift) — and
  // everyone in the same job that day shares that job's one card, at the
  // job's hours, each booked on their own shift. The file's dates were
  // cleared above, so every card is made here. A shift with no job at its
  // location and activity falls back to a card of its own, as before.
  const jobCards = new Map(); // "dateStr|job_type_id" -> theatre_activity_id
  const jobCardFor = async (dateStr, job) => {
    const key = `${dateStr}|${job.job_type_id}`;
    if (!jobCards.has(key)) {
      const { data, error } = await createPlannerCard(departmentId, dateStr, job);
      if (error) throw error;
      jobCards.set(key, data.theatre_activity_id);
    }
    return jobCards.get(key);
  };

  for (let personIndex = 0; personIndex < people.length; personIndex++) {
    const person = people[personIndex];
    if (person.unnamed) {
      // Unfilled cards are written after everyone named (below), so a
      // named person's shift can never land on — and silently fill — one.
      if (!addUnnamedAsUnfilled) {
        results.push({ rawLabel: person.rawLabel, ok: false, reason: 'Shifts with no name in this week — not imported. Add the name to the sheet and re-import this week.' });
      }
      onProgress?.(personIndex + 1, people.length);
      continue;
    }

    const staff = staffFor(person);
    if (!staff) {
      results.push({
        rawLabel: person.rawLabel, ok: false, reason: 'No matching staff record', unmatchedLabel: person.rawLabel, section: person.section, fte: person.fte,
        // e.g. "Thomas Newman" -> Tom Newman — offered to the officer, never applied on its own.
        suggestedStaff: suggestStaffMatches(person.rawLabel, staffList).map(st => ({ staff_id: st.staff_id, name: st.name })),
      });
      onProgress?.(personIndex + 1, people.length);
      continue;
    }

    for (const day of person.days) {
      if (!day.rawShift || !day.resolvedShift) continue;
      const resolved = day.resolvedShift;
      const entry = { rawLabel: person.rawLabel, staffId: staff.staff_id, staffName: staff.name, date: day.date, rawShift: day.rawShift };

      if (resolved.unmapped) {
        const reason = resolved.within
          ? `Unmapped code: "${resolved.unmapped}" (in "${resolved.within}")`
          : `Unmapped code: "${resolved.unmapped}"`;
        results.push({ ...entry, ok: false, reason, unmappedCode: resolved.unmapped });
        continue;
      }

      const date = parseExcelDate(day.date);
      if (!date) {
        results.push({ ...entry, ok: false, reason: `Could not parse date "${day.date}"` });
        continue;
      }

      if (resolved.workingElsewhere && !resolved.segments?.length) {
        const action = 'mark working elsewhere';
        if (dryRun) {
          results.push({ ...entry, ok: true, action });
          continue;
        }
        const { error } = await setStaffWorkingElsewhere(departmentId, staff.staff_id, [date]);
        results.push({ ...entry, ok: !error, action, error: error?.message });
        continue;
      }

      if (resolved.availability !== undefined && !resolved.segments?.length) {
        const action = resolved.availability ? 'mark available' : 'mark unavailable';
        if (dryRun) {
          results.push({ ...entry, ok: true, action });
          continue;
        }
        // Unavailable keeps any leave type already recorded for the day.
        const { error } = await bulkSetStaffAvailability(departmentId, staff.staff_id, [date], resolved.availability, resolved.availability ? null : undefined);
        results.push({ ...entry, ok: !error, action, error: error?.message });
        continue;
      }

      if (resolved.leaveCode) {
        const leaveType = leaveTypes.find(lt => lt.code === resolved.leaveCode);
        if (dryRun) {
          results.push({ ...entry, ok: true, action: 'mark unavailable', leaveCode: resolved.leaveCode, leaveTypeId: leaveType?.leave_type_id ?? null });
          if (!resolved.segments?.length) continue;
        } else {
          const { error } = await bulkSetStaffAvailability(departmentId, staff.staff_id, [date], false, leaveType?.leave_type_id ?? null);
          results.push({ ...entry, ok: !error, action: 'mark unavailable', leaveCode: resolved.leaveCode, error: error?.message });
          if (!resolved.segments?.length) continue;
        }
      }

      for (const segment of resolved.segments || []) {
        const location = findLocation(segment.location);
        const activity = findActivity(segment.activity);
        // activity is optional — RFDS and shift-only formats leave segment.activity unset
        const activityMissing = segment.activity && !activity;
        if (!location || activityMissing) {
          const missing = [!location ? `location "${segment.location}"` : null, activityMissing ? `activity "${segment.activity}"` : null].filter(Boolean).join(' and ');
          results.push({
            ...entry,
            ok: false,
            reason: `Not found: ${missing}`,
            missingLocation: location ? null : segment.location,
            missingActivity: activityMissing ? segment.activity : null,
          });
          continue;
        }
        if (!segment.start || !segment.end) {
          results.push({ ...entry, ok: false, reason: `No fixed time for ${segment.location}/${segment.activity} — can't resolve a shift` });
          continue;
        }

        // The sheet's Intern section, or an intern by rank (the ED format
        // has no Intern section) — see jobForImportedShift.
        const isIntern = person.section === 'intern' || /intern/i.test(staff.rank || '');
        const namedJob = segment.job && jobTypes.find(j => j.active !== false && j.name.trim().toLowerCase() === segment.job.trim().toLowerCase()
          && j.location_id === location.location_id && j.activity_id === activity?.activity_id);
        const job = namedJob || jobForImportedShift({ location_id: location.location_id, activity_id: activity?.activity_id ?? null, start_time: segment.start, end_time: segment.end }, jobTypes, isIntern);
        const assigned = { ...entry, action: 'assign', location: location.name, activity: activity?.name ?? null, start: segment.start, end: segment.end, job: job?.name || null };

        if (dryRun) {
          results.push({ ...assigned, ok: true });
          continue;
        }

        const { data: shiftId, error: shiftError } = await findOrCreateShift(departmentId, segment.start, segment.end);
        if (shiftError) {
          results.push({ ...entry, ok: false, reason: `Failed to resolve shift: ${shiftError.message}` });
          continue;
        }

        let cardId = null;
        if (job) {
          try {
            cardId = await jobCardFor(toLocalDateStr(date), job);
          } catch (err) {
            results.push({ ...entry, ok: false, reason: `Failed to add the ${job.name} card: ${err.message}` });
            continue;
          }
        }
        const { error: assignError } = await assignStaffFortnight(departmentId, date, staff.staff_id, shiftId, location.location_id, activity?.activity_id ?? null, false, cardId);
        results.push({ ...assigned, ok: !assignError, error: assignError?.message });
      }
    }

    onProgress?.(personIndex + 1, people.length);
  }

  results.push(...onCallResults);
  for (const { slot, staffId, result } of onCallWinners) {
    if (dryRun) {
      results.push(result);
      continue;
    }
    const { error } = await updateDutyAssignment(departmentId, slot.date, slot.dutyType.key, staffId);
    results.push({ ...result, ok: !error, error: error?.message });
  }

  if (addUnnamedAsUnfilled) {
    const unnamed = people.filter(p => p.unnamed);
    if (unnamed.length > 0) {
      const unfilledResults = await importUnnamedAsUnfilled(departmentId, unnamed, findLocation, findActivity, dryRun, jobTypes, jobCards);
      results.push(...unfilledResults);
    }
  }

  return { data: results, error: null, deletionSummary };
}

// Each shift on an unnamed row → an empty theatre_activities card carrying
// the row's grade (from its sheet section). A shift with a job (an intern
// row tries the intern jobs first, as named interns do) is that job's one
// card for the day — jobCards, shared with the named import — whose empty
// places show the vacancy. A shift with no job is always a fresh card of
// its own, so two of them on the same day are two vacancies. Leave codes are skipped (leave with no
// person means nothing). An on-call duty activity isn't a card at all —
// it's reported, and the duty roster is left as it is.
async function importUnnamedAsUnfilled(departmentId, unnamedPeople, findLocation, findActivity, dryRun, jobTypes, jobCards) {
  const results = [];

  const { data: dutyTypes, error: dutyError } = await supabase
    .from('duty_types')
    .select('activity_type_id')
    .eq('department_id', departmentId);
  if (dutyError) {
    return unnamedPeople.map(p => ({ rawLabel: p.rawLabel, ok: false, reason: `Couldn't check on-call duty types: ${dutyError.message}` }));
  }
  const dutyActivityIds = new Set((dutyTypes || []).map(d => d.activity_type_id));

  for (const person of unnamedPeople) {
    const grade = gradeForSection(person.section);
    const gradeLabel = grade ? GRADE_LABEL[grade] : 'Unknown grade';

    for (const day of person.days) {
      if (!day.rawShift || !day.resolvedShift) continue;
      const resolved = day.resolvedShift;
      const entry = { rawLabel: person.rawLabel, date: day.date, rawShift: day.rawShift, unnamed: true, grade };

      if (resolved.unmapped) {
        const reason = resolved.within
          ? `Unmapped code: "${resolved.unmapped}" (in "${resolved.within}")`
          : `Unmapped code: "${resolved.unmapped}"`;
        results.push({ ...entry, ok: false, reason, unmappedCode: resolved.unmapped });
        continue;
      }
      if (resolved.leaveCode) continue;

      const date = parseExcelDate(day.date);
      if (!date) {
        results.push({ ...entry, ok: false, reason: `Could not parse date "${day.date}"` });
        continue;
      }

      for (const segment of resolved.segments || []) {
        const location = findLocation(segment.location);
        const activity = findActivity(segment.activity);
        // activity is optional — RFDS and shift-only formats leave segment.activity unset
        const activityMissing = segment.activity && !activity;
        if (!location || activityMissing) {
          const missing = [!location ? `location "${segment.location}"` : null, activityMissing ? `activity "${segment.activity}"` : null].filter(Boolean).join(' and ');
          results.push({
            ...entry,
            ok: false,
            reason: `Not found: ${missing}`,
            missingLocation: location ? null : segment.location,
            missingActivity: activityMissing ? segment.activity : null,
          });
          continue;
        }
        if (!segment.start || !segment.end) {
          results.push({ ...entry, ok: false, reason: `No fixed time for ${segment.location}/${segment.activity} — can't resolve a shift` });
          continue;
        }

        const job = jobForImportedShift({ location_id: location.location_id, activity_id: activity?.activity_id ?? null, start_time: segment.start, end_time: segment.end }, jobTypes, person.section === 'intern');
        const unfilled = { ...entry, ok: true, action: 'unfilled', gradeLabel, location: location.name, activity: activity?.name ?? null, start: segment.start, end: segment.end, job: job?.name || null };
        if (activity && dutyActivityIds.has(activity.activity_id)) {
          results.push({ ...unfilled, action: 'unfilled duty' });
          continue;
        }
        if (dryRun) {
          results.push(unfilled);
          continue;
        }

        // A shift with a job is that job's card for the day, empty and
        // graded — or, when someone named is already in that job (their
        // card made above), an open place on it rather than a second card.
        if (job) {
          const dateStr = toLocalDateStr(date);
          const key = `${dateStr}|${job.job_type_id}`;
          if (jobCards.has(key)) {
            results.push({ ...unfilled, sharedJobCard: true });
            continue;
          }
          const { data: card, error: cardError } = await createPlannerCard(departmentId, dateStr, job, { required_grade: grade });
          if (cardError) {
            results.push({ ...entry, ok: false, reason: `Failed to add the ${job.name} card: ${cardError.message}` });
            continue;
          }
          jobCards.set(key, card.theatre_activity_id);
          results.push(unfilled);
          continue;
        }

        const { data: shiftId, error: shiftError } = await findOrCreateShift(departmentId, segment.start, segment.end);
        if (shiftError) {
          results.push({ ...entry, ok: false, reason: `Failed to resolve shift: ${shiftError.message}` });
          continue;
        }
        const { error: insertError } = await supabase
          .from('theatre_activities')
          .insert([{
            department_id: departmentId,
            date: toLocalDateStr(date),
            location_id: location.location_id,
            activity_id: activity?.activity_id ?? null,
            shift_id: shiftId,
            start_time: segment.start,
            end_time: segment.end,
            required_grade: grade,
          }]);
        results.push(insertError ? { ...entry, ok: false, reason: `Failed to add unfilled card: ${insertError.message}` } : unfilled);
      }
    }
  }

  return results;
}

// Saved fixes for import errors — see
// migrations/2026-09-25_roster_import_mappings.sql.
export async function getRosterImportMappings(departmentId) {
  try {
    const { data, error } = await supabase
      .from('roster_import_mappings')
      .select('*')
      .eq('department_id', departmentId)
      .order('kind')
      .order('source');

    return { data: data || [], error };
  } catch (err) {
    return { data: [], error: err };
  }
}

// mapping: { kind, source, location_id?, activity_id?, leave_type_id?,
// staff_id?, start_time?, end_time? }. Upserts on (department, kind, source), so
// re-mapping the same code just replaces the old target.
export async function saveRosterImportMapping(departmentId, mapping) {
  try {
    const { data, error } = await supabase
      .from('roster_import_mappings')
      .upsert([{
        department_id: departmentId,
        kind: mapping.kind,
        source: mapping.source,
        location_id: mapping.location_id || null,
        activity_id: mapping.activity_id || null,
        leave_type_id: mapping.leave_type_id || null,
        staff_id: mapping.staff_id || null,
        start_time: mapping.start_time || null,
        end_time: mapping.end_time || null,
      }], { onConflict: 'department_id,kind,source' })
      .select()
      .single();

    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function deleteRosterImportMapping(mappingId) {
  try {
    const { error } = await supabase
      .from('roster_import_mappings')
      .delete()
      .eq('mapping_id', mappingId);

    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// ROSTER EXCEL EXPORT — READ
// ============================================================
//
// The reverse of the import above: reads one week's real staff_assignments
// (+theatre_activities+shifts+locations), staff_availability (leave), and
// duty_assignments (on-call) out of Supabase and shapes it into the
// per-person-per-day form src/rosterExcelExport.js turns into worksheet
// rows.
//
// Deliberately renders each clinical segment as plain "Location / Activity
// HH:MM-HH:MM" text (done in rosterExcelExport.js) rather than trying to
// reconstruct the import's terse shorthand (ED, OT, Endo...) — several of
// those codes collapse multiple distinct activities onto one abbreviation
// (e.g. "Obs Clinic"/"ANC"/"ObsC"/"Obs" all mean the same thing on the way
// in), so there's no single correct code to reverse to. Leave is the one
// place a short code survives round-trip cleanly, since leave_types.code
// (AL/SL/GP/PDL) is now the authoritative source rather than something to
// guess at.
//
// Note: the Excel import never writes CALL OBLIGATION notes into
// duty_assignments (see importRosterWeek above — it only handles
// leaveCode and segments), so the "Call Obligation" row this produces only
// reflects on-call assigned through the app itself (Fortnight/Day view),
// not whatever was in a CALL OBLIGATION cell of an originally-imported
// week.
const DAY_LABELS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export async function fetchRosterExportWeek(departmentId, weekStartDate, refLists) {
  const { activities, leaveTypes, staffList, staffRanks = [] } = refLists;
  const requiresSupervisionByRank = new Map(staffRanks.map(r => [r.rank, r.requires_supervision]));

  const weekStart = new Date(weekStartDate);
  weekStart.setHours(0, 0, 0, 0);
  const dates = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    return d;
  });
  const dateStrs = dates.map(toLocalDateStr);

  try {
    const [
      { data: assignments, error: aErr },
      { data: availability, error: avErr },
      { data: duties, error: dErr },
      { data: dutyTypes, error: dtErr },
    ] = await Promise.all([
      getAllStaffAssignmentsForRange(departmentId, weekStart, 7),
      getStaffAvailability(departmentId, weekStart),
      getDutyAssignmentsForRange(departmentId, weekStart, 7),
      getDutyTypes(departmentId),
    ]);
    if (aErr) throw aErr;
    if (avErr) throw avErr;
    if (dErr) throw dErr;
    if (dtErr) throw dtErr;

    const activityNameById = new Map((activities || []).map(a => [a.activity_id, a.name]));
    const leaveTypeById = new Map((leaveTypes || []).map(lt => [lt.leave_type_id, lt]));
    const dutyLabelByKey = new Map((dutyTypes || []).map(dt => [dt.key, dt.label]));

    const byStaff = new Map(); // staff_id -> { name, rank, byDate: Map(dateStr -> day) }

    function ensurePerson(staffId, name, rank) {
      if (!byStaff.has(staffId)) byStaff.set(staffId, { name, rank, byDate: new Map() });
      return byStaff.get(staffId);
    }
    function ensureDay(person, dateStr) {
      if (!person.byDate.has(dateStr)) person.byDate.set(dateStr, { segments: [], leaveCode: null, dutyLabels: [] });
      return person.byDate.get(dateStr);
    }

    for (const a of assignments || []) {
      if (!a.staff || !a.shifts) continue; // defensive — every real clinical row has both
      const activityName = activityNameById.get(a.theatre_activities?.activity_id);
      const locationName = a.locations?.name;
      if (!activityName || !locationName) continue; // duty-type picks never reach here (see assignStaffFortnight)
      const person = ensurePerson(a.staff_id, a.staff.name, a.staff.rank);
      const day = ensureDay(person, a.date);
      day.segments.push({
        location: locationName,
        activity: activityName,
        start: (a.shifts.start_time || '').slice(0, 5),
        end: (a.shifts.end_time || '').slice(0, 5),
      });
    }

    for (const av of availability || []) {
      if (av.available !== false) continue;
      const staffRow = (staffList || []).find(s => s.staff_id === av.staff_id);
      if (!staffRow) continue;
      const person = ensurePerson(av.staff_id, staffRow.name, staffRow.rank);
      const day = ensureDay(person, av.date);
      day.leaveCode = leaveTypeById.get(av.leave_type_id)?.code || 'Leave';
    }

    for (const d of duties || []) {
      if (!d.staff) continue;
      const person = ensurePerson(d.staff_id, d.staff.name, d.staff.rank);
      const day = ensureDay(person, d.date);
      day.dutyLabels.push(dutyLabelByKey.get(d.duty_type) || d.duty_type);
    }

    const dateLabels = dates.map(d => `${DAY_LABELS_SHORT[d.getDay()]} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`);

    const section = (rankFilter) => Array.from(byStaff.values())
      .filter(p => rankFilter(p.rank))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(p => ({
        name: p.name,
        days: dateStrs.map(ds => p.byDate.get(ds) || { segments: [], leaveCode: null, dutyLabels: [] }),
      }));

    return {
      data: {
        weekStart: dateStrs[0],
        weekEnd: dateStrs[6],
        dateLabels,
        // "Intern" keeps its own labeled section by that literal name (a
        // universal enough term to single out regardless of department);
        // every other rank splits on requires_supervision. A rank not
        // found in this department's list (shouldn't happen — see the
        // composite FK in migrations/2026-08-31_staff_ranks.sql) defaults
        // to the "rmo" section rather than silently vanishing from the export.
        consultants: section(r => requiresSupervisionByRank.get(r) === false),
        rmo: section(r => r !== 'intern' && requiresSupervisionByRank.get(r) !== false),
        interns: section(r => r === 'intern'),
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: err };
  }
}

// ============================================================
// SHIFT PATTERN RULES
// ============================================================
// A rule occupies a fixed 7-day window ending on the day a shift is being
// assigned: shift_1_id = 6 days before, shift_2_id = 5 days before, ...
// shift_6_id = yesterday, shift_7_id = the shift being assigned today (see
// migrations/2026-08-23_shift_pattern_rules_7day.sql — this used to be a
// 4-day window). NULL in any position is the "Any Shift" wildcard — a rule
// that only cares about the most recent 1-6 days leaves its leading
// position(s) null.

export async function getShiftPatternRules(departmentId) {
  console.log('getShiftPatternRules called', departmentId);

  try {
    const { data, error } = await supabase
      .from('shift_pattern_rules')
      .select(
        '*, shift_1:shift_1_id(shift_id, name), shift_2:shift_2_id(shift_id, name), shift_3:shift_3_id(shift_id, name), shift_4:shift_4_id(shift_id, name), shift_5:shift_5_id(shift_id, name), shift_6:shift_6_id(shift_id, name), shift_7:shift_7_id(shift_id, name)'
      )
      .eq('department_id', departmentId)
      .order('created_at');

    return { data: data || [], error };
  } catch (err) {
    console.error('getShiftPatternRules error:', err);
    return { data: [], error: err };
  }
}

export async function addShiftPatternRule(departmentId, shiftIds, action, description) {
  console.log('addShiftPatternRule called', departmentId, shiftIds, action, description);
  const [shift1, shift2, shift3, shift4, shift5, shift6, shift7] = shiftIds;

  try {
    const { data, error } = await supabase
      .from('shift_pattern_rules')
      .insert([
        {
          department_id: departmentId,
          shift_1_id: shift1 || null,
          shift_2_id: shift2 || null,
          shift_3_id: shift3 || null,
          shift_4_id: shift4 || null,
          shift_5_id: shift5 || null,
          shift_6_id: shift6 || null,
          shift_7_id: shift7 || null,
          rule_action: action,
          description,
        },
      ])
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('addShiftPatternRule error:', err);
    return { data: null, error: err };
  }
}

export async function updateShiftPatternRule(ruleId, shiftIds, action, description) {
  console.log('updateShiftPatternRule called', ruleId, shiftIds, action, description);
  const [shift1, shift2, shift3, shift4, shift5, shift6, shift7] = shiftIds;

  try {
    const { data, error } = await supabase
      .from('shift_pattern_rules')
      .update({
        shift_1_id: shift1 || null,
        shift_2_id: shift2 || null,
        shift_3_id: shift3 || null,
        shift_4_id: shift4 || null,
        shift_5_id: shift5 || null,
        shift_6_id: shift6 || null,
        shift_7_id: shift7 || null,
        rule_action: action,
        description,
      })
      .eq('rule_id', ruleId)
      .select()
      .single();

    return { data, error };
  } catch (err) {
    console.error('updateShiftPatternRule error:', err);
    return { data: null, error: err };
  }
}

export async function deleteShiftPatternRule(ruleId) {
  console.log('deleteShiftPatternRule called', ruleId);

  try {
    const { error } = await supabase
      .from('shift_pattern_rules')
      .delete()
      .eq('rule_id', ruleId);

    return { error };
  } catch (err) {
    console.error('deleteShiftPatternRule error:', err);
    return { error: err };
  }
}

// Wipes every shift pattern rule for a department in one go — for
// starting over rather than deleting a demo/test rule set one row at a
// time. Scoped by department_id so it can never touch another department's
// rules.
export async function deleteAllShiftPatternRules(departmentId) {
  console.log('deleteAllShiftPatternRules called', departmentId);

  try {
    const { error } = await supabase
      .from('shift_pattern_rules')
      .delete()
      .eq('department_id', departmentId);

    return { error };
  } catch (err) {
    console.error('deleteAllShiftPatternRules error:', err);
    return { error: err };
  }
}

// Checks a staff member's 6 previous days plus the shift about to be
// assigned against the department's shift pattern rules, and returns the
// most specific (most non-wildcard positions) matching rule's action. A day
// with no staff_assignments row (a genuine day off) is treated as the
// "Day Off" shift seeded per-department — see
// migrations/2026-08-16_shift_pattern_rules.sql. Defaults to ALLOW when no
// rule matches: patterns are opt-in restrictions, not a whitelist.
export async function validateShiftAssignment(staffId, date, shiftId, departmentId) {
  console.log('validateShiftAssignment called', staffId, date, shiftId, departmentId);
  const allow = { valid: true, action: 'ALLOW', rule: null };

  try {
    const dateStr = toLocalDateStr(date);
    const lookbackStart = new Date(date);
    lookbackStart.setDate(lookbackStart.getDate() - 6);
    const lookbackStartStr = toLocalDateStr(lookbackStart);

    const [rulesRes, assignmentsRes, offShiftRes] = await Promise.all([
      supabase.from('shift_pattern_rules').select('*').eq('department_id', departmentId),
      supabase
        .from('staff_assignments')
        .select('date, shift_id')
        .eq('department_id', departmentId)
        .eq('staff_id', staffId)
        // On call isn't a shift worked, so it never counts towards a rule.
        .eq('on_call', false)
        .gte('date', lookbackStartStr)
        .lt('date', dateStr),
      supabase.from('shifts').select('shift_id').eq('department_id', departmentId).eq('name', 'Day Off').maybeSingle(),
    ]);

    if (rulesRes.error) throw rulesRes.error;
    if (assignmentsRes.error) throw assignmentsRes.error;

    const rules = rulesRes.data || [];
    if (rules.length === 0) return { data: allow, error: null };

    const offShiftId = offShiftRes.data?.shift_id ?? null;
    const shiftByDate = new Map((assignmentsRes.data || []).map(a => [a.date, a.shift_id]));

    const sequence = [6, 5, 4, 3, 2, 1].map(daysAgo => {
      const d = new Date(date);
      d.setDate(d.getDate() - daysAgo);
      const dStr = toLocalDateStr(d);
      return shiftByDate.has(dStr) ? shiftByDate.get(dStr) : offShiftId;
    });
    sequence.push(shiftId);

    let best = null;
    let bestSpecificity = -1;
    for (const rule of rules) {
      const cols = [rule.shift_1_id, rule.shift_2_id, rule.shift_3_id, rule.shift_4_id, rule.shift_5_id, rule.shift_6_id, rule.shift_7_id];
      const isMatch = cols.every((col, i) => col === null || col === sequence[i]);
      if (!isMatch) continue;
      const specificity = cols.filter(c => c !== null).length;
      if (specificity > bestSpecificity) {
        best = rule;
        bestSpecificity = specificity;
      }
    }

    if (!best) return { data: allow, error: null };

    const rule = { description: best.description, rule_action: best.rule_action };
    if (best.rule_action === 'ALLOW') return { data: { valid: true, action: 'ALLOW', rule }, error: null };
    return { data: { valid: false, action: best.rule_action, rule }, error: null };
  } catch (err) {
    console.error('validateShiftAssignment error:', err);
    // Fail open — a broken rules lookup shouldn't block a genuine assignment.
    return { data: allow, error: err };
  }
}

// ============================================================
// AUTH / MEMBERSHIPS
// ============================================================

export async function signIn(email, password) {
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    return { data, error };
  } catch (err) {
    console.error('signIn error:', err);
    return { data: null, error: err };
  }
}

export async function signOut() {
  try {
    const { error } = await supabase.auth.signOut();
    return { error };
  } catch (err) {
    console.error('signOut error:', err);
    return { error: err };
  }
}

// ---- Two-factor authentication (TOTP via Supabase Auth's built-in MFA) ----
// No secrets of our own to store or verify — GoTrue holds the TOTP secret
// and does the code check server-side; these just wrap its `auth.mfa` API
// in the same { data, error } shape as everything else here.

// currentLevel/nextLevel are 'aal1' (password only) or 'aal2' (password +
// a verified second factor). nextLevel > currentLevel is the signal App.js
// uses to show the MfaChallenge step-up screen after a plain password
// sign-in for someone who has 2FA turned on.
export async function getMfaAssuranceLevel() {
  try {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return { data, error };
  } catch (err) {
    console.error('getMfaAssuranceLevel error:', err);
    return { data: null, error: err };
  }
}

export async function listMfaFactors() {
  try {
    const { data, error } = await supabase.auth.mfa.listFactors();
    return { data, error };
  } catch (err) {
    console.error('listMfaFactors error:', err);
    return { data: null, error: err };
  }
}

// Starts enrolling a new TOTP factor — returns an id to challenge/verify
// against, plus a ready-to-render QR code (data: URI) and the plain-text
// secret as a manual-entry fallback. The factor sits unverified (and
// useless for sign-in) until confirmMfaEnrollment succeeds.
export async function enrollMfaFactor() {
  try {
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp' });
    return { data, error };
  } catch (err) {
    console.error('enrollMfaFactor error:', err);
    return { data: null, error: err };
  }
}

// Confirms a freshly enrolled factor (or answers a step-up challenge at
// sign-in) with the 6-digit code from the authenticator app. Wraps the
// challenge+verify pair Supabase splits into two calls, since every caller
// here needs both anyway.
export async function verifyMfaCode(factorId, code) {
  try {
    const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId });
    if (challengeError) throw challengeError;

    const { data, error } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code });
    return { data, error };
  } catch (err) {
    console.error('verifyMfaCode error:', err);
    return { data: null, error: err };
  }
}

export async function unenrollMfaFactor(factorId) {
  try {
    const { data, error } = await supabase.auth.mfa.unenroll({ factorId });
    return { data, error };
  } catch (err) {
    console.error('unenrollMfaFactor error:', err);
    return { data: null, error: err };
  }
}

// Every active staff row linked to the current auth session — one row per
// department the signed-in person belongs to (staff is already the
// per-person-per-department table, so "multi-department" just means more
// than one row sharing the same user_id; no separate join table needed).
// Each membership carries its own `role` ('staff' | 'officer'), since a
// person can be an officer in one department and plain staff in another.
// A super admin (profiles.is_super_admin) isn't necessarily on any `staff`
// row at all — the flag grants them officer-level DB access to every
// department regardless (see is_department_officer in
// migrations/2026-08-21_super_admin.sql), including ones added after they
// were made an admin. So a super admin's "memberships" here are synthesized
// from every department that exists, not looked up from `staff`. Both
// branches return the same flat shape so callers (App.js, DepartmentSwitcher)
// don't need to know which case they're in.
export async function getMyMemberships() {
  console.log('getMyMemberships called');

  try {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!user) return { data: [], isSuperAdmin: false, error: null };

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('is_super_admin')
      .eq('user_id', user.id)
      .maybeSingle();
    if (profileError) throw profileError;

    if (profile?.is_super_admin) {
      const { data, error } = await supabase
        .from('departments')
        .select('department_id, name')
        .order('name');
      if (error) throw error;

      const memberships = (data || []).map(d => ({
        staff_id: null,
        department_id: d.department_id,
        department_name: d.name,
        role: 'officer',
        preferredView: 'officer',
      }));

      console.log('Memberships (super admin):', memberships.length);
      return { data: memberships, isSuperAdmin: true, error: null };
    }

    // Explicit relationship hint (rather than the bare `departments(name)`
    // embed this used to be): coffee_order_removed_staff's own foreign
    // keys to both staff and departments make PostgREST see more than one
    // possible path between the two tables, so an unqualified embed here
    // is ambiguous — this pins it to staff's own direct department_id
    // foreign key, which is the only one that was ever meant.
    const { data, error } = await supabase
      .from('staff')
      .select('staff_id, department_id, name, rank, role, preferred_view, departments!staff_department_id_fkey(name)')
      .eq('user_id', user.id)
      .eq('active', true)
      .order('name');

    if (error) throw error;

    const memberships = (data || []).map(s => ({
      staff_id: s.staff_id,
      department_id: s.department_id,
      department_name: s.departments?.name,
      role: s.role,
      preferredView: s.preferred_view,
    }));

    console.log('Memberships:', memberships.length);
    return { data: memberships, isSuperAdmin: false, error: null };
  } catch (err) {
    console.error('getMyMemberships error:', err);
    return { data: [], isSuperAdmin: false, error: err };
  }
}

// Lets a staff member edit specific fields on their own `staff` row
// (phone, email, coffee_order, activity_restrictions — the same four
// fields staffRosterView.jsx already exposes as self-service) without
// touching fte/payroll_number/role/user_id/rank/active, which stay
// officer-only. Routed through SECURITY DEFINER RPCs rather than a table
// policy since RLS can't restrict by column, only by row. See
// migrations/2026-08-21_rls_policies_self_service.sql. Each mirrors the
// equivalent officer-side function above (updateStaffPhone, etc.) in
// return shape, so callers can swap one for the other without changes.
export async function updateMyPhone(staffId, phone) {
  console.log('updateMyPhone called', staffId, phone);
  try {
    const { error } = await supabase.rpc('update_my_phone', { p_staff_id: staffId, p_phone: phone || null });
    return { error };
  } catch (err) {
    console.error('updateMyPhone error:', err);
    return { error: err };
  }
}

// Routed through the same update-staff-email Edge Function as the
// officer-facing updateStaffEmail above (not the update_my_email RPC —
// that can only reach the `staff` table, not auth.users, so it couldn't
// keep the login email in sync). The Edge Function allows this because the
// caller is editing their own staff row (staff.user_id = auth.uid()).
export async function updateMyEmail(staffId, email) {
  console.log('updateMyEmail called', staffId, email);
  try {
    const { data, error } = await supabase.functions.invoke('update-staff-email', {
      body: { staffId, email },
    });

    if (error) throw error;
    if (data?.error) throw new Error(data.error);

    return { error: null };
  } catch (err) {
    console.error('updateMyEmail error:', err);
    return { error: err };
  }
}

export async function updateMyCoffeeOrder(staffId, coffeeOrder) {
  console.log('updateMyCoffeeOrder called', staffId, coffeeOrder);
  try {
    const { error } = await supabase.rpc('update_my_coffee_order', { p_staff_id: staffId, p_coffee_order: coffeeOrder || null });
    return { error };
  } catch (err) {
    console.error('updateMyCoffeeOrder error:', err);
    return { error: err };
  }
}

export async function updateMyActivityRestrictions(staffId, activityNames) {
  console.log('updateMyActivityRestrictions called', staffId, activityNames);
  try {
    const { error } = await supabase.rpc('update_my_activity_restrictions', { p_staff_id: staffId, p_activity_names: activityNames });
    return { error };
  } catch (err) {
    console.error('updateMyActivityRestrictions error:', err);
    return { error: err };
  }
}

// Persists which view (officer or staff) an officer wants to land on next
// time they log into this department — see
// migrations/2026-08-22_officer_preferred_view.sql. A no-op for super
// admins (staff_id is null there; the RPC's WHERE clause simply matches no
// row), which is fine — the toggle in App.js still works for the rest of
// their session, it just doesn't persist across logins.
export async function updateMyPreferredView(staffId, view) {
  console.log('updateMyPreferredView called', staffId, view);
  try {
    const { error } = await supabase.rpc('update_my_preferred_view', { p_staff_id: staffId, p_view: view });
    return { error };
  } catch (err) {
    console.error('updateMyPreferredView error:', err);
    return { error: err };
  }
}

// Creates a brand-new, empty department — nothing else references its
// department_id yet, so staff/roster/etc. are naturally blank until
// populated. Gated by the departments_insert_super_admin RLS policy (see
// migrations/2026-08-22_departments_insert_policy.sql), which only a super
// admin can satisfy; a non-super-admin's insert is rejected by Postgres
// itself, surfacing here as `error`.
export async function createDepartment(name) {
  console.log('createDepartment called', name);
  try {
    const { data, error } = await supabase
      .from('departments')
      .insert({ department_id: crypto.randomUUID(), name })
      .select('department_id, name')
      .single();

    return { data, error };
  } catch (err) {
    console.error('createDepartment error:', err);
    return { data: null, error: err };
  }
}

// Invites a new staff login via the invite-staff Edge Function (creating an
// auth user requires the service_role key, which must never reach the
// browser — see supabase/functions/invite-staff/index.ts). The function
// re-checks officer status itself server-side; this call fails harmlessly
// if the caller isn't actually an officer for departmentId.
// staffId (optional): links this invite to an already-existing, unlinked
// staff row (see the "Invite" action on a "Not linked" row in
// StaffAccountsTab) instead of creating a new one — see
// supabase/functions/invite-staff/index.ts for the two modes.
// Pay variations to the ESO: a doctor's own variations not yet emailed
// (details_sent_at), and marking them sent. Times only; patient details
// never come here.
export async function getMyUnsentVariations(staffId) {
  const { data, error } = await supabase.from('callbacks').select('*, shifts(name, start_time, end_time)')
    .eq('staff_id', staffId).not('ended_at', 'is', null).is('details_sent_at', null).order('started_at');
  return { data: data || [], error };
}
export async function getMyLastVariationSend(staffId) {
  const { data } = await supabase.from('callbacks').select('details_sent_at')
    .eq('staff_id', staffId).not('details_sent_at', 'is', null).order('details_sent_at', { ascending: false }).limit(1);
  return data?.[0]?.details_sent_at || null;
}
export async function markMyVariationsSent(callbackIds) {
  const { error } = await supabase.rpc('mark_my_variations_sent', { p_callback_ids: callbackIds });
  return { error };
}
// Called in when not on call: the department's switch, and who may.
export async function setDepartmentAllowCalledIn(departmentId, allow) {
  const { error } = await supabase.from('departments').update({ allow_called_in: !!allow }).eq('department_id', departmentId);
  return { error };
}
export async function setStaffCanBeCalledIn(staffId, can) {
  const { error } = await supabase.from('staff').update({ can_be_called_in: !!can }).eq('staff_id', staffId);
  return { error };
}

export async function saveVariationsEmail(departmentId, email) {
  const { error } = await supabase.from('departments').update({ variations_email: email?.trim().toLowerCase() || null }).eq('department_id', departmentId);
  return { error };
}

// A rostering officer who isn't clinical (Staff Accounts): left out of
// rostering everywhere (staff.non_clinical), with no FTE.
export async function markStaffNonClinical(staffId) {
  const { error } = await supabase.from('staff').update({ non_clinical: true, fte: 0 }).eq('staff_id', staffId);
  return { error };
}

export async function inviteStaff(departmentId, name, emailRaw, rank, role, staffId = null) {
  console.log('inviteStaff called', departmentId, name, emailRaw, rank, role, staffId);
  // Logins are found by email exactly, so send it as the logins store it:
  // lower case ("Jane.Citizen@…" must find jane.citizen@…'s login).
  const email = (emailRaw || '').trim().toLowerCase();

  try {
    // Explicitly pass the current access token so the Edge Function always
    // gets a valid JWT. supabase-js's automatic header works most of the
    // time, but an expired or missing session produces "Not authenticated"
    // from the function rather than a clear error here.
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session?.access_token) {
      throw new Error('Your session has expired — please refresh the page and log in again, then retry.');
    }
    const { data, error } = await supabase.functions.invoke('invite-staff', {
      headers: { Authorization: `Bearer ${session.access_token}` },
      body: {
        departmentId,
        name,
        email,
        rank,
        role,
        staffId,
        // Same redirect the "Forgot password" flow uses (Login.jsx) — without
        // it, Supabase falls back to the project's default Site URL, which
        // may not point at this deployment, and the invite link never lands
        // on the SetPassword screen.
        redirectTo: window.location.origin + window.location.pathname,
      },
    });

    if (error) {
      // The function's own reason, not "returned a non-2xx status code".
      let message = error.message;
      try { message = (await error.context.json()).error ?? message; } catch { /* keep the generic one */ }
      throw new Error(message);
    }
    if (data?.error) throw new Error(data.error);

    return { data: data?.data ?? data, error: null };
  } catch (err) {
    console.error('inviteStaff error:', err);
    return { data: null, error: err };
  }
}

// Fallback for when the invite/reinvite email gets spam-filtered: sets a
// random temporary password on an account (server-side — see
// supabase/functions/generate-temp-password/index.ts) so the officer can
// relay it out-of-band (WhatsApp, SMS, in person). Also flags the account
// so the recipient is forced through SetPassword on next login (see
// my_must_reset_password/clear_my_must_reset_password below).
// email (optional): required only when staffId isn't linked to an account
// yet — the Edge Function creates (or links) the account using it instead
// of erroring, so this same call also covers "One-Time Password" for a
// not-yet-linked staff member.
export async function generateTempPassword(departmentId, staffId, email = null) {
  console.log('generateTempPassword called', departmentId, staffId, email);

  try {
    const { data, error } = await supabase.functions.invoke('generate-temp-password', {
      body: { departmentId, staffId, email },
    });

    if (error) throw error;
    if (data?.error) throw new Error(data.error);

    return { data: data?.data ?? data, error: null };
  } catch (err) {
    console.error('generateTempPassword error:', err);
    return { data: null, error: err };
  }
}

// Emails a one-time password (from generateTempPassword) to the staff
// member, from ruralroster@gmail.com — see generate-temp-password's
// emailPassword mode.
export async function emailTempPassword(departmentId, staffId, password) {
  try {
    const { data, error } = await supabase.functions.invoke('generate-temp-password', {
      body: { departmentId, staffId, emailPassword: password },
    });
    if (error) {
      let message = error.message;
      try { message = (await error.context.json()).error ?? message; } catch { /* keep the generic one */ }
      throw new Error(message);
    }
    if (data?.error) throw new Error(data.error);
    return { data: data?.data ?? data, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Whether the current session's account was just given a temporary
// password by an officer and hasn't chosen its own yet — checked by App.js
// alongside the invite/recovery-link check to force SetPassword either way.
// Goes through a SECURITY DEFINER function rather than a direct table read
// since `profiles` has no RLS policies (see
// migrations/2026-08-27_must_reset_password.sql).
export async function getMustResetPassword() {
  try {
    const { data, error } = await supabase.rpc('my_must_reset_password');
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// Clears the flag above once the account holder has set their own
// password via SetPassword.
export async function clearMustResetPassword() {
  try {
    const { error } = await supabase.rpc('clear_my_must_reset_password');
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ============================================================
// MEETINGS
// ============================================================
//
// Named, timed sessions on a day (Junior teaching, ID meeting) that only
// remind the people they apply to: a phone notification shortly before
// and/or an email that morning, sent by the meeting-reminders Edge
// Function. See migrations/2026-10-31_meetings.sql and meetingAudience.js.

const MEETING_FIELDS = ['name', 'location_id', 'start_time', 'end_time', 'audience', 'push_minutes_before', 'email_morning', 'join_url', 'dial_in'];

// { meetingTypes, missing, error } — missing until the migration is run.
export async function getMeetingTypes(departmentId) {
  try {
    const { data, error } = await supabase
      .from('meeting_types')
      .select('*')
      .eq('department_id', departmentId)
      .order('sort_order')
      .order('name');
    if (error) return { meetingTypes: [], missing: isMissingTableError(error), error: isMissingTableError(error) ? null : error };
    return { meetingTypes: data || [], missing: false, error: null };
  } catch (err) {
    console.error('getMeetingTypes error:', err);
    return { meetingTypes: [], missing: false, error: err };
  }
}

export async function createMeetingType(departmentId, fields) {
  try {
    const { data, error } = await supabase
      .from('meeting_types')
      .insert([{ department_id: departmentId, ...pickFields(fields, [...MEETING_FIELDS, 'sort_order']) }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('createMeetingType error:', err);
    return { data: null, error: err };
  }
}

export async function updateMeetingType(meetingTypeId, fields) {
  try {
    const { data, error } = await supabase
      .from('meeting_types')
      .update(pickFields(fields, [...MEETING_FIELDS, 'sort_order', 'active']))
      .eq('meeting_type_id', meetingTypeId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('updateMeetingType error:', err);
    return { data: null, error: err };
  }
}

// Meetings already on the Planner keep their own copy, so they stay.
export async function deleteMeetingType(meetingTypeId) {
  try {
    const { error } = await supabase.from('meeting_types').delete().eq('meeting_type_id', meetingTypeId);
    return { error };
  } catch (err) {
    console.error('deleteMeetingType error:', err);
    return { error: err };
  }
}

// Meetings between two dates (inclusive), with their location's name.
// Empty, not an error, until the migration is run.
export async function getMeetings(departmentId, fromStr, toStr) {
  try {
    const { data, error } = await supabase
      .from('meetings')
      .select('*, locations(name)')
      .eq('department_id', departmentId)
      .gte('date', fromStr)
      .lte('date', toStr)
      .order('date')
      .order('start_time');
    if (error && isMissingTableError(error)) return { data: [], error: null };
    return { data: data || [], error };
  } catch (err) {
    console.error('getMeetings error:', err);
    return { data: [], error: err };
  }
}

// A meeting on one day, copying its type's settings (its time can be
// overridden, as a template does).
export async function createMeetingFromType(departmentId, dateStr, meetingType, times = null) {
  try {
    const { data, error } = await supabase
      .from('meetings')
      .insert([{
        department_id: departmentId,
        meeting_type_id: meetingType.meeting_type_id,
        date: dateStr,
        ...pickFields(meetingType, MEETING_FIELDS),
        ...(times || {}),
      }])
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('createMeetingFromType error:', err);
    return { data: null, error: err };
  }
}

export async function updateMeeting(meetingId, fields) {
  try {
    const { data, error } = await supabase
      .from('meetings')
      .update(pickFields(fields, MEETING_FIELDS))
      .eq('meeting_id', meetingId)
      .select()
      .single();
    return { data, error };
  } catch (err) {
    console.error('updateMeeting error:', err);
    return { data: null, error: err };
  }
}

export async function deleteMeeting(meetingId) {
  try {
    const { error } = await supabase.from('meetings').delete().eq('meeting_id', meetingId);
    return { error };
  } catch (err) {
    console.error('deleteMeeting error:', err);
    return { error: err };
  }
}

// The week's meetings into a template saved from the Planner. Meetings
// with no type (their type was deleted) can't be laid out again, so
// they're left out.
export async function saveWeekMeetingsToTemplate(weekTemplateId, weekStartDate, meetings) {
  const monday = new Date(`${toLocalDateStr(weekStartDate)}T00:00:00`);
  const rows = meetings.filter(m => m.meeting_type_id).map(m => ({
    week_template_id: weekTemplateId,
    day_of_week: Math.round((new Date(`${m.date}T00:00:00`) - monday) / 86400000),
    meeting_type_id: m.meeting_type_id,
    start_time: m.start_time,
    end_time: m.end_time,
  }));
  if (rows.length === 0) return { error: null };
  const { error } = await supabase.from('week_template_meetings').insert(rows);
  return { error: error && isMissingTableError(error) ? null : error };
}

// A template's meetings onto a week, skipping any already there (same
// type and start time that day). Settings come from the type as it is now.
export async function applyTemplateMeetings(departmentId, weekStartDate, weekTemplateId, { fromDate = null } = {}) {
  try {
    const { data: rows, error } = await supabase.from('week_template_meetings').select('*').eq('week_template_id', weekTemplateId);
    if (error) return { error: isMissingTableError(error) ? null : error };
    if (!rows?.length) return { error: null };
    const weekStartStr = toLocalDateStr(weekStartDate);
    const dateFor = (dow) => {
      const d = new Date(`${weekStartStr}T00:00:00`);
      d.setDate(d.getDate() + dow);
      return toLocalDateStr(d);
    };
    const [{ meetingTypes, error: typesError }, { data: existing, error: existingError }] = await Promise.all([
      getMeetingTypes(departmentId),
      getMeetings(departmentId, weekStartStr, dateFor(6)),
    ]);
    if (typesError || existingError) return { error: typesError || existingError };
    for (const row of rows) {
      const type = meetingTypes.find(t => t.meeting_type_id === row.meeting_type_id);
      const date = dateFor(row.day_of_week);
      if (!type || (fromDate && date < fromDate)) continue;
      if (existing.some(m => m.date === date && m.meeting_type_id === row.meeting_type_id && m.start_time?.slice(0, 5) === row.start_time?.slice(0, 5))) continue;
      const res = await createMeetingFromType(departmentId, date, type, { start_time: row.start_time, end_time: row.end_time });
      if (res.error) return { error: res.error };
    }
    return { error: null };
  } catch (err) {
    console.error('applyTemplateMeetings error:', err);
    return { error: err };
  }
}

// ============================================================
// BIRTHDAYS — see migrations/2026-11-06b_birthdays.sql. Opt-in day and
// month (no year), private to the person; the coffee run and the person
// themselves hear about it on the day.
// ============================================================

// { day, month, dairy_free, gluten_free } or null if they haven't opted in.
export async function getMyBirthday(staffId) {
  try {
    const { data, error } = await supabase
      .from('staff_birthdays')
      .select('day, month, dairy_free, gluten_free')
      .eq('staff_id', staffId)
      .maybeSingle();
    return { data: data || null, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

// birthday: { day, month, dairy_free, gluten_free } to opt in or change
// it, null to opt out.
export async function setMyBirthday(staffId, birthday) {
  console.log('setMyBirthday called', staffId, birthday);
  try {
    const { error } = birthday
      ? await supabase.from('staff_birthdays').upsert({
        staff_id: staffId, day: birthday.day, month: birthday.month,
        dairy_free: !!birthday.dairy_free, gluten_free: !!birthday.gluten_free,
      })
      : await supabase.from('staff_birthdays').delete().eq('staff_id', staffId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

// ── Flight legs ──────────────────────────────────────────────────────────────

export async function insertFlightLeg({ staffId, departmentId, legName, startedAt }) {
  try {
    const { data, error } = await supabase.from('flight_legs').insert({
      staff_id: staffId,
      department_id: departmentId,
      leg_name: legName.trim(),
      started_at: startedAt,
    }).select('flight_leg_id').single();
    return { data, error };
  } catch (err) {
    return { data: null, error: err };
  }
}

export async function completeFlightLeg({ flightLegId, completedAt, durationSeconds }) {
  try {
    const { error } = await supabase.from('flight_legs')
      .update({ completed_at: completedAt, duration_seconds: durationSeconds })
      .eq('flight_leg_id', flightLegId);
    return { error };
  } catch (err) {
    return { error: err };
  }
}

export async function getRecentFlightLegs(staffId, limit = 20) {
  try {
    const { data, error } = await supabase.from('flight_legs')
      .select('flight_leg_id, leg_name, started_at, completed_at, duration_seconds')
      .eq('staff_id', staffId)
      .not('completed_at', 'is', null)
      .order('started_at', { ascending: false })
      .limit(limit);
    return { data: data || [], error };
  } catch (err) {
    return { data: [], error: err };
  }
}

// ── Birthdays ─────────────────────────────────────────────────────────────────

// [{ staff_id, name, dairy_free, gluten_free }] whose birthday it is
// today in this department.
export async function getBirthdaysToday(departmentId) {
  try {
    const { data, error } = await supabase.rpc('birthdays_today', { p_department_id: departmentId });
    return { data: data || [], error };
  } catch (err) {
    return { data: [], error: err };
  }
}

// ============================================================
// LEAVE REQUESTS — migrations/2026-12-08_leave_requests.sql
// ============================================================

// Per day: how many of `rank` are away (approved leave + pending
// requests), not counting excludeStaffId, and the rank's maximum.
export async function getLeaveCounts(departmentId, rank, fromStr, toStr, excludeStaffId = null) {
  const { data, error } = await supabase.rpc('leave_counts', {
    p_department_id: departmentId, p_rank: rank, p_from: fromStr, p_to: toStr, p_exclude_staff: excludeStaffId,
  });
  return { data: data || [], error };
}

export async function getMyLeaveRequests(staffId) {
  const { data, error } = await supabase
    .from('leave_requests')
    .select('*, leave_types(name, code)')
    .eq('staff_id', staffId)
    .order('start_date', { ascending: false })
    .limit(50);
  return { data: data || [], error };
}

export async function createLeaveRequest({ departmentId, staffId, leaveTypeId, startDate, endDate, note, overLimitReason }) {
  const { data, error } = await supabase
    .from('leave_requests')
    .insert([{
      department_id: departmentId,
      staff_id: staffId,
      leave_type_id: leaveTypeId,
      start_date: startDate,
      end_date: endDate,
      note: note?.trim() || null,
      over_limit_reason: overLimitReason?.trim() || null,
    }])
    .select()
    .single();
  if (!error && data) notifyLeave('leave_request', data.leave_request_id);
  return { data, error };
}

export async function withdrawMyLeaveRequest(requestId) {
  const { data, error } = await supabase.rpc('withdraw_my_leave_request', { p_request_id: requestId });
  return { data, error };
}

// Officer: pending requests first, then the last 60 days' decisions.
export async function getDepartmentLeaveRequests(departmentId) {
  const since = new Date();
  since.setDate(since.getDate() - 60);
  const { data, error } = await supabase
    .from('leave_requests')
    .select('*, staff:staff_id(staff_id, name, rank, fte), leave_types(name, code, counts_towards_cap)')
    .eq('department_id', departmentId)
    .or(`status.eq.pending,created_at.gte.${since.toISOString()}`)
    .order('start_date');
  return { data: data || [], error };
}

// overrideReason: needed to approve over a hard limit (the database
// refuses otherwise, and logs it in leave_limit_overrides).
export async function decideLeaveRequest(requestId, approve, note, hoursPerDay, overrideReason = null) {
  const { data, error } = await supabase.rpc('decide_leave_request', {
    p_request_id: requestId, p_approve: approve, p_note: note || null, p_hours_per_day: hoursPerDay ?? null,
    p_override_reason: overrideReason?.trim() || null,
  });
  if (!error) notifyLeave('leave_decision', requestId);
  return { data, error };
}

// Shifts the person is booked on in a date range (to take them off when
// their leave is approved).
export async function getStaffBookingsInRange(staffId, fromStr, toStr) {
  const { data, error } = await supabase
    .from('staff_assignments')
    .select('assignment_id, date, leave_code, on_call, locations(name), shifts(name)')
    .eq('staff_id', staffId)
    .gte('date', fromStr)
    .lte('date', toStr)
    .order('date');
  return { data: (data || []).filter(a => !a.leave_code), error };
}

export async function setRankMaxOnLeave(ruleId, maxOnLeave) {
  const { error } = await supabase.from('rank_supervision_rules').update({ max_on_leave: maxOnLeave }).eq('rule_id', ruleId);
  return { error };
}

// ── Hard and soft leave limits — migrations/2026-12-13_leave_hard_soft_limits.sql ──

// Per day, for this person: a row for their rank and one for their
// seniority group ({ day, scope, label, approved, pending, soft_max,
// hard_max }), not counting them. See mergeLimitCounts in leavePlanning.js.
export async function getLeaveLimitCounts(departmentId, staffId, fromStr, toStr) {
  const { data, error } = await supabase.rpc('leave_limit_counts', {
    p_department_id: departmentId, p_staff_id: staffId, p_from: fromStr, p_to: toStr,
  });
  return { data: data || [], error };
}

// Soft (max_on_leave) and hard (hard_max_on_leave) limit for a rank,
// saved together so the database's "hard not below soft" check sees both.
export async function setRankLeaveLimits(ruleId, softMax, hardMax) {
  const { error } = await supabase.from('rank_supervision_rules')
    .update({ max_on_leave: softMax, hard_max_on_leave: hardMax }).eq('rule_id', ruleId);
  return { error };
}

// 'senior', 'junior', or null for automatic.
export async function setRankLeaveGroup(ruleId, leaveGroup) {
  const { error } = await supabase.from('rank_supervision_rules').update({ leave_group: leaveGroup || null }).eq('rule_id', ruleId);
  return { error };
}

export async function getLeaveGroupLimits(departmentId) {
  const { data, error } = await supabase.from('leave_group_limits').select('*').eq('department_id', departmentId);
  return { data: data || [], error };
}

export async function saveLeaveGroupLimit(departmentId, leaveGroup, softMax, hardMax) {
  const { error } = await supabase.from('leave_group_limits').upsert([{
    department_id: departmentId, leave_group: leaveGroup, soft_max: softMax, hard_max: hardMax, updated_at: new Date().toISOString(),
  }], { onConflict: 'department_id,leave_group' });
  return { error };
}

// Officer adds leave that's already approved (Leave Requests > Add leave),
// with the hard-limit check done in the database.
export async function addApprovedLeave({ staffId, leaveTypeId, startDate, endDate, hoursPerDay, overrideReason }) {
  const { data, error } = await supabase.rpc('add_approved_leave', {
    p_staff_id: staffId, p_leave_type_id: leaveTypeId, p_start: startDate, p_end: endDate,
    p_hours_per_day: hoursPerDay ?? null, p_override_reason: overrideReason?.trim() || null,
  });
  return { data, error };
}

// The last 60 days' approvals and additions over a hard limit.
export async function getLeaveLimitOverrides(departmentId) {
  const since = new Date();
  since.setDate(since.getDate() - 60);
  const { data, error } = await supabase
    .from('leave_limit_overrides')
    .select('override_id, start_date, end_date, breaches, reason, created_at, staff:staff_id(name, rank), by:overridden_by(name)')
    .eq('department_id', departmentId)
    .gte('created_at', since.toISOString())
    .order('created_at', { ascending: false });
  return { data: data || [], error };
}

export async function setLeaveTypeCountsTowardsCap(leaveTypeId, counts) {
  const { error } = await supabase.from('leave_types').update({ counts_towards_cap: !!counts }).eq('leave_type_id', leaveTypeId);
  return { error };
}

export async function saveLeaveRequestsEmail(departmentId, email) {
  const { error } = await supabase.from('departments').update({ leave_requests_email: email?.trim().toLowerCase() || null }).eq('department_id', departmentId);
  return { error };
}

export async function getLeaveRequestsEmail(departmentId) {
  const { data, error } = await supabase.from('departments').select('leave_requests_email').eq('department_id', departmentId).maybeSingle();
  return { data: data?.leave_requests_email || '', error };
}

// Fire-and-forget email (notify-volunteering): 'leave_request' to the
// department's leave address or officers, 'leave_decision' to the person.
function notifyLeave(event, leaveRequestId) {
  supabase.functions
    .invoke('notify-volunteering', { body: { event, leaveRequestId } })
    .then(({ data, error }) => {
      if (error) console.error(`notify-volunteering (${event}) failed:`, error);
      else console.log(`notify-volunteering (${event})`, data?.data);
    })
    .catch(err => console.error(`notify-volunteering (${event}) failed:`, err));
}

// Officer leave calendar: every leave day (unavailable with a leave type)
// in the department from fromStr to toStr.
export async function getDepartmentLeaveDays(departmentId, fromStr, toStr) {
  const { data, error } = await supabase
    .from('staff_availability')
    .select('staff_id, date, leave_type_id')
    .eq('department_id', departmentId)
    .eq('available', false)
    .not('leave_type_id', 'is', null)
    .gte('date', fromStr)
    .lte('date', toStr)
    .limit(10000);
  return { data: data || [], error };
}
