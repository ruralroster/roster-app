import React, { useState, useEffect } from 'react';
import * as XLSX from 'xlsx';
import { AlertCircle, Loader, Upload, X } from 'lucide-react';
import { importRosterWeek, createStaff, updateStaffFTE, updateStaffPayrollNumber, updateDepartmentRosterImportFormat, getRosterImportMappings, saveRosterImportMapping, deleteRosterImportMapping, upsertRfdsdutyAssignments } from './supabaseClient';
import { getWeekDateRanges, parseRosterWeek, applyCodeMappings, applyPrimaryAllocation, resolveShiftCode, resolveRmoShiftCode, resolveInternShiftCode, getClassicStaffRoster, matchStaffName, suggestStaffMatches, cleanStaffLabel, staffLabelKey } from './rosterExcelImport';
import { getEdSheetNames, getEdWeekDateRanges, parseEdWeek, getEdStaffRoster, resolveEdShiftCode } from './edRosterExcelImport';
import { getShiftListDateRanges, parseShiftListRange, getShiftListStaffRoster } from './shiftListRosterExcelImport';
import useScreenTime from './useScreenTime';
import { getAdminSheets, getAdminWeekRanges, parseAdminRange, getAdminStaffRoster, adminHistoryTabs } from './adminRosterExcelImport';
import { getMareebaSheets, getMareebaWeekRanges, parseMareebaRange, getMareebaStaffRoster } from './mareebaRosterExcelImport';
import { getGastroSheets, getGastroWeekRanges, parseGastroRange, getGastroStaffRoster } from './gastroRosterExcelImport';
import { getTullySheets, getTullyWeekRanges, parseTullyRange, applyTullyMappings, getTullyStaffRoster, tullyStaffTabs } from './tullyRosterExcelImport';
import { parseRfdsRoster, getRfdsAllPeople, rfdsDutyKey } from './rfdsRosterExcelImport';

// The classic format has a separate code table per section (consultant /
// RMO / intern) — the known half of a split code could be from any of
// them, so try each in turn. Used by applyCodeMappings.
const resolveClassicAnySection = (code) => {
  for (const resolve of [resolveShiftCode, resolveRmoShiftCode, resolveInternShiftCode]) {
    const resolved = resolve(code);
    if (resolved && !resolved.unmapped) return resolved;
  }
  return { unmapped: code };
};

const MAPPING_KIND_LABEL = { code: 'Code', location: 'Location name', activity: 'Activity name', staff: 'Staff name' };

// A 'staff' mapping's source: the raw label with its spacing tidied but
// its case kept (for display); looked up case-insensitively via
// staffLabelKey.
const staffMappingSource = (rawLabel) => (rawLabel || '').replace(/\s+/g, ' ').trim();

const FORMATS = [
  { value: 'classic', label: 'Consultant / Registrar / Intern (longhand shift text)' },
  { value: 'ed', label: 'Shift-code (e.g. Emergency Department: "0730B", "2200A")' },
  { value: 'shift_list', label: 'Shift list (e.g. Atherton: "ED Flow SMO - WD", several a day, with on call)' },
  { value: 'tully', label: 'Fortnight tabs (e.g. Tully: hours over a Work Area, SBOC on call)' },
  { value: 'gastro', label: 'Session tabs (e.g. Cairns Gastroenterology: rooms and clinics by AM/PM, staff codes)' },
  { value: 'mareeba', label: 'Days down, people across (e.g. Mareeba: four weeks, back-up on call by name)' },
  { value: 'admin', label: 'Admin fortnight tabs (hours over a Work Area code: RCP, PTS, REV…)' },
  { value: 'rfds', label: 'RFDS master roster (all bases in one sheet — imports the base matching this department)' },
];

// Formats with one tab per roster period, picked from a Sheet list.
const SHEET_FORMATS = ['ed', 'tully', 'gastro', 'mareeba', 'admin'];

// Tully's "All fortnights up to now" choice in the tab list: every
// fortnight tab that has started, imported one after another — a year of
// history for fairness in one go.
const ALL_TULLY_TABS = '__all_started__';
const todayIso = () => {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
};
// Gastro: the four-week roster that's on now, else the first.
const currentGastroSheet = (wb) => {
  const tabs = getGastroSheets(wb);
  return (tabs.filter(t => t.monday <= todayIso()).pop() || tabs[0])?.sheetName;
};
// Admin: the tab that's on now (its Actual if there is one), else the first.
const currentAdminSheet = (wb) => {
  const tabs = adminHistoryTabs(wb);
  return tabs[tabs.length - 1] || getAdminSheets(wb)[0]?.sheetName;
};
const startedTullySheets = (wb) => getTullySheets(wb).filter(t => t.monday <= todayIso()).map(t => t.sheetName);
// The tabs "All fortnights up to now" imports, for the formats that have it.
const historyTabs = (wb, fmt) => (fmt === 'admin' ? adminHistoryTabs(wb) : startedTullySheets(wb));

// Tully: the fortnight tab that's on now (the latest that has started),
// else the first.
const currentTullySheet = (wb) => {
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const tabs = getTullySheets(wb);
  return (tabs.filter(t => t.monday <= todayStr).pop() || tabs[0])?.sheetName;
};

// Officer-facing tool for importing a week of the department's Excel
// roster (exelRosters/*.xlsx). Three layouts are supported so far — see
// rosterExcelImport.js, edRosterExcelImport.js and
// shiftListRosterExcelImport.js for what each covers. The shift-list
// format can import its whole file in one go (a month), not just a week.
// A future department with yet another layout needs its own parser module
// added here the same way, not a rewrite of this component.
//
// Which format applies is a per-department setting (departments.
// roster_import_format — migrations/2026-09-01_department_roster_import_
// format.sql), not a free choice every officer sees: a department only
// ever uses its own layout, so the picker is hidden for everyone except a
// super-admin, who sets it once when onboarding a department.
//
// Always runs a dry run first — nothing is written to Supabase until the
// officer reviews that report and explicitly confirms. Re-running is
// safe: assignStaffFortnight (which the real write goes through) already
// joins an existing card instead of duplicating it, and a leave day just
// re-marks the same availability row.
export default function RosterExcelImportTab({ departmentId, department, staffList, locations, activities, leaveTypes, dutyTypes = [], staffRanks = [], onStaffChanged, isSuperAdmin = false, onDepartmentChanged }) {
  const [format, setFormat] = useState(() => department?.roster_import_format || 'classic');
  // Time spent importing counts as rostering (Reports > Business case).
  useScreenTime(departmentId, 'import');
  const [savingFormat, setSavingFormat] = useState(false);

  // Keeps format in sync if `department` loads/changes after this
  // component's first render (e.g. Settings opened before initializeDepartment
  // finishes) — a super-admin's own in-progress dropdown pick still wins
  // once it round-trips back through onDepartmentChanged, since that
  // updates department.roster_import_format to the same value.
  useEffect(() => {
    if (department?.roster_import_format) setFormat(department.roster_import_format);
  }, [department?.roster_import_format]);

  const handleSuperAdminFormatChange = async (nextFormat) => {
    handleFormatChange(nextFormat);
    setSavingFormat(true);
    try {
      const { error: saveError } = await updateDepartmentRosterImportFormat(departmentId, nextFormat);
      if (saveError) throw saveError;
      if (onDepartmentChanged) onDepartmentChanged({ roster_import_format: nextFormat });
    } catch (err) {
      setError(`Failed to save this department's roster format: ${err.message}`);
    } finally {
      setSavingFormat(false);
    }
  };
  const departmentName = department?.name || '';
  const [rawBuffer, setRawBuffer] = useState(null); // kept for RFDS re-parse
  const [workbook, setWorkbook] = useState(null);
  const [fileName, setFileName] = useState('');
  const [sheetNames, setSheetNames] = useState([]);
  const [sheetName, setSheetName] = useState('');
  const [weekRanges, setWeekRanges] = useState([]);
  const [weekIndex, setWeekIndex] = useState(0);
  // RFDS: date range to import — defaults to current calendar fortnight
  const [rfdsFromDate, setRfdsFromDate] = useState(() => {
    const t = new Date(); t.setDate(t.getDate() - t.getDay() + 1); // Monday of this week
    // Round down to nearest 2-week block from a known epoch (2024-01-01)
    const epoch = new Date('2024-01-01'); const diff = Math.floor((t - epoch) / 86400000);
    const offset = diff % 14; t.setDate(t.getDate() - offset);
    return t.toISOString().slice(0, 10);
  });
  const [rfdsToDate, setRfdsToDate] = useState(() => {
    const t = new Date(); t.setDate(t.getDate() - t.getDay() + 1);
    const epoch = new Date('2024-01-01'); const diff = Math.floor((t - epoch) / 86400000);
    const offset = diff % 14; t.setDate(t.getDate() - offset + 13);
    return t.toISOString().slice(0, 10);
  });
  const [dutyAssignmentResult, setDutyAssignmentResult] = useState(null);
  const [results, setResults] = useState(null); // dry-run or real results, from importRosterWeek
  // What importRosterWeek found (dry run) or removed (real run) already on
  // file for the exact dates being imported, before writing the new ones —
  // see that function's header for why a re-import replaces rather than
  // merges. Cleared alongside `results` everywhere below.
  const [deletionSummary, setDeletionSummary] = useState(null);
  const [wasDryRun, setWasDryRun] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // ED-only: people the sheet mentions who have no matching staff record
  // yet — a brand-new department has none at all. Reviewed and created
  // here rather than silently auto-created by the importer itself, same
  // "never silently create/guess" rule as everything else in this import.
  // FTE starts at 0 for every unmatched person (the officer's call, not
  // the sheet's) and is set per person before creating.
  const [missingStaff, setMissingStaff] = useState(null); // [{ rawLabel, name, fte, suggestedRank, rank, create }]
  const [creatingStaff, setCreatingStaff] = useState(false);
  const [creatingProgress, setCreatingProgress] = useState(null); // { current, total }
  const [importProgress, setImportProgress] = useState(null); // { current, total }
  // A row with shifts but no name: on → empty cards graded by the row's
  // sheet section (unfilled, ready to offer for volunteering); off → an
  // error and nothing written. See importRosterWeek.
  const [addUnnamedAsUnfilled, setAddUnnamedAsUnfilled] = useState(true);
  // On: the import leaves on call exactly as it is (doesn't delete it, and
  // doesn't write the file's). See importRosterWeek.
  const [keepOnCall, setKeepOnCall] = useState(false);
  // A dual allocation like "Ward 2/ED": on (the trial, from 2026-10-16) →
  // the first allocation for the whole day; off → split AM/PM as before.
  // See applyPrimaryAllocation.
  const [usePrimaryAllocation, setUsePrimaryAllocation] = useState(true);
  // Who the officer picked for each on-call clash in the dry run —
  // { clashKey: staff_id, or '' for nobody }. Kept across re-runs of the
  // same week (e.g. after a Map… fix), cleared for a new file or week.
  // Write to Roster stays disabled until every clash has a pick. See
  // importRosterWeek.
  const [onCallChoices, setOnCallChoices] = useState({});
  // The results list: just the errors, just the on-call clashes, or both;
  // neither shows everything. Kept across re-runs (e.g. after a Map… fix).
  const [showErrors, setShowErrors] = useState(false);
  const [showClashes, setShowClashes] = useState(false);
  useEffect(() => { setOnCallChoices({}); }, [workbook, sheetName, weekIndex, format]);

  // Saved fixes for import errors (roster_import_mappings) — applied to
  // every dry run / write, and editable from the results list's Map…
  // button. mappingDraft is the open Map… form, if any.
  const [mappings, setMappings] = useState([]);
  const [mappingDraft, setMappingDraft] = useState(null); // { kind, source, mode, location_id, activity_id, leave_type_id, start_time, end_time } — plus, for kind 'staff': staff_id, new_name, new_rank, new_fte
  const [savingMapping, setSavingMapping] = useState(false);

  const loadMappings = async () => {
    const { data, error: loadError } = await getRosterImportMappings(departmentId);
    if (loadError) {
      setError(`Failed to load saved mappings: ${loadError.message}`);
      return mappings;
    }
    setMappings(data);
    return data;
  };

  useEffect(() => {
    if (departmentId) loadMappings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [departmentId]);

  // Saved mappings -> the two shapes the import needs: codeMap for
  // applyCodeMappings, nameMappings for importRosterWeek. A mapping whose
  // target has since been deleted is just skipped.
  const buildMappingLookups = (list) => {
    const codeMap = {};
    const nameMappings = { location: {}, activity: {}, staff: {} };
    for (const m of list) {
      if (m.kind === 'code') {
        if (m.leave_type_id) {
          const leaveType = leaveTypes.find(lt => lt.leave_type_id === m.leave_type_id);
          if (leaveType) codeMap[m.source] = { leaveCode: leaveType.code };
        } else {
          const location = locations.find(l => l.location_id === m.location_id);
          const activity = activities.find(a => a.activity_id === m.activity_id);
          if (location && activity && m.start_time && m.end_time) {
            codeMap[m.source] = { segments: [{ location: location.name, activity: activity.name, start: m.start_time.slice(0, 5), end: m.end_time.slice(0, 5) }] };
          }
        }
      } else if (m.kind === 'location' && m.location_id) {
        nameMappings.location[m.source.trim().toLowerCase()] = m.location_id;
      } else if (m.kind === 'activity' && m.activity_id) {
        nameMappings.activity[m.source.trim().toLowerCase()] = m.activity_id;
      } else if (m.kind === 'staff' && m.staff_id) {
        nameMappings.staff[staffLabelKey(m.source)] = m.staff_id;
      }
    }
    return { codeMap, nameMappings };
  };

  const loadEdSheet = (wb, name, sheetFormat = format) => {
    setSheetName(name);
    setWeekRanges(sheetFormat === 'tully'
      ? (name === ALL_TULLY_TABS ? [{ label: `The whole of each (${startedTullySheets(wb).length} fortnights)` }] : getTullyWeekRanges(wb, name))
      : sheetFormat === 'gastro' ? getGastroWeekRanges(wb, name)
      : sheetFormat === 'mareeba' ? getMareebaWeekRanges(wb, name)
      : sheetFormat === 'admin'
        ? (name === ALL_TULLY_TABS ? [{ label: `The whole of each (${historyTabs(wb, 'admin').length} fortnights)` }] : getAdminWeekRanges(wb, name))
      : getEdWeekDateRanges(wb, name));
    setWeekIndex(0);
    setMissingStaff(null);
    setResults(null);
    setDeletionSummary(null);
    setDutyAssignmentResult(null);
  };

  const handleFormatChange = (nextFormat) => {
    setFormat(nextFormat);
    setResults(null);
    setDeletionSummary(null);
    setDutyAssignmentResult(null);
    setMissingStaff(null);
    if (workbook && nextFormat === 'ed') {
      const names = getEdSheetNames(workbook);
      setSheetNames(names);
      loadEdSheet(workbook, names[0], nextFormat);
    } else if (workbook && nextFormat === 'admin') {
      setSheetNames(getAdminSheets(workbook).map(t => t.sheetName));
      loadEdSheet(workbook, currentAdminSheet(workbook), nextFormat);
    } else if (workbook && nextFormat === 'mareeba') {
      const tabs = getMareebaSheets(workbook);
      setSheetNames(tabs);
      if (tabs.length) loadEdSheet(workbook, tabs[0], nextFormat);
    } else if (workbook && nextFormat === 'gastro') {
      const tabs = getGastroSheets(workbook);
      setSheetNames(tabs.map(t => t.sheetName));
      loadEdSheet(workbook, currentGastroSheet(workbook), nextFormat);
    } else if (workbook && nextFormat === 'tully') {
      setSheetNames(getTullySheets(workbook).map(t => t.sheetName));
      loadEdSheet(workbook, currentTullySheet(workbook), nextFormat);
    } else if (workbook && nextFormat === 'shift_list') {
      setWeekRanges(getShiftListDateRanges(workbook));
      setWeekIndex(0);
    } else if (workbook && nextFormat === 'classic') {
      setWeekRanges(getWeekDateRanges(workbook));
      setWeekIndex(0);
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    setError(null);
    setResults(null);
    setDeletionSummary(null);
    setMissingStaff(null);
    try {
      const buffer = await file.arrayBuffer();
      setRawBuffer(buffer);
      const wb = XLSX.read(buffer, { type: 'array' });
      setWorkbook(wb);
      setFileName(file.name);
      if (format === 'ed') {
        const names = getEdSheetNames(wb);
        setSheetNames(names);
        loadEdSheet(wb, names[0]);
      } else if (format === 'admin') {
        const tabs = getAdminSheets(wb);
        if (!tabs.length) throw new Error('no fortnight tabs found (tabs are named by their Monday, e.g. "23.11.26")');
        setSheetNames(tabs.map(t => t.sheetName));
        loadEdSheet(wb, currentAdminSheet(wb));
      } else if (format === 'mareeba') {
        const tabs = getMareebaSheets(wb);
        if (!tabs.length) throw new Error('no roster found (weekdays in column N, day numbers in column O)');
        setSheetNames(tabs);
        loadEdSheet(wb, tabs[0]);
      } else if (format === 'gastro') {
        const tabs = getGastroSheets(wb);
        if (!tabs.length) throw new Error('no roster tabs found (tabs are named like "R6 16.11.26")');
        setSheetNames(tabs.map(t => t.sheetName));
        loadEdSheet(wb, currentGastroSheet(wb));
      } else if (format === 'tully') {
        const tabs = getTullySheets(wb);
        if (!tabs.length) throw new Error("no fortnight tabs found (tabs are named by their Monday, e.g. \"09.11.26\")");
        setSheetNames(tabs.map(t => t.sheetName));
        loadEdSheet(wb, currentTullySheet(wb));
      } else if (format === 'rfds') {
        // The whole 6 months is one import — no week/sheet picker needed.
        setWeekRanges([{ label: 'The whole 6-month roster' }]);
        setWeekIndex(0);
      } else if (format === 'shift_list') {
        setWeekRanges(getShiftListDateRanges(wb));
        setWeekIndex(0);
      } else {
        setWeekRanges(getWeekDateRanges(wb));
        setWeekIndex(0);
      }
    } catch (err) {
      setError(`Failed to read file: ${err.message}`);
      setWorkbook(null);
    } finally {
      setLoading(false);
    }
  };

  // Classic format: a suggested rank from the section the person's in,
  // picked from this department's OWN rank list (ranks are per-department,
  // so there's no fixed name to suggest) — the officer can change it.
  const suggestClassicRank = (section) => {
    const senior = staffRanks.filter(r => r.requires_supervision === false);
    const junior = staffRanks.filter(r => r.requires_supervision !== false);
    if (section === 'locum') return (staffRanks.find(r => /locum/i.test(r.rank)) || senior[0])?.rank || '';
    if (section === 'consultant') return senior[0]?.rank || '';
    if (section === 'intern') return staffRanks.find(r => /intern/i.test(r.rank))?.rank || '';
    return junior.find(r => !/intern/i.test(r.rank))?.rank || '';
  };

  // Shift-list format: a role's grade (getShiftListStaffRoster) -> this
  // department's rank for it. A house officer takes a rank named for one
  // (house officer / resident / basic trainee), else the registrar's.
  const shiftListRank = (grade) => {
    if (grade === 'senior') return suggestClassicRank('consultant');
    if (grade === 'intern') return suggestClassicRank('intern');
    if (grade === 'house officer') {
      return staffRanks.find(r => r.requires_supervision !== false && /house|resident|basic|pho|rmo/i.test(r.rank))?.rank || suggestClassicRank('registrar');
    }
    if (grade === 'registrar') return suggestClassicRank('registrar');
    return '';
  };

  // extraStaff / mappingList cover records and mappings just created,
  // before the parent's staffList prop and the mappings state catch up.
  const checkMissingStaff = (extraStaff = [], mappingList = mappings) => {
    if (!workbook) return;
    const knownStaff = [...staffList, ...extraStaff];
    const mappedLabels = new Set(mappingList.filter(m => m.kind === 'staff' && m.staff_id).map(m => staffLabelKey(m.source)));
    if (format === 'shift_list') {
      // The file gives full names, FTE and phone numbers, and each role
      // suggests one of the department's ranks (shiftListRank).
      const missing = getShiftListStaffRoster(workbook)
        .filter(p => !mappedLabels.has(staffLabelKey(p.name)) && !matchStaffName(p.name, knownStaff))
        .map(p => {
          const rank = shiftListRank(p.grade);
          const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
          return { rawLabel: p.name, name: p.name, fte: p.fte ?? 0, phone: p.phone, suggestedRank: rank, rank, create: suggestedStaff.length === 0, suggestedStaff };
        });
      setMissingStaff(missing);
      return;
    }
    if (format === 'rfds') {
      const isPHC = /phc|primary health/i.test(departmentName);
      const baseName = (departmentName || '').replace(/\s+(aeromedical|phc|primary health care).*/i, '').trim() || 'Cairns';
      const nurseRank = isPHC ? 'PHC Nurse' : 'Flight Nurse';
      const missing = getRfdsAllPeople(rawBuffer, baseName, { nurseRank })
        .filter(p => !mappedLabels.has(staffLabelKey(p.rawLabel)) && !matchStaffName(p.name, knownStaff))
        .map(p => {
          const rank = staffRanks.some(r => r.rank === p.rank) ? p.rank : staffRanks[0]?.rank || '';
          const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
          // For MOs: pre-tick aero/both for Aeromedical depts, phc/both for PHC depts.
          // PHC-only doctors in an Aeromedical import are shown but unticked, with a note.
          const streamOk = p.section !== 'Medical Officers' ? true
            : isPHC ? (p.stream === 'phc' || p.stream === 'both')
            : (p.stream === 'aero' || p.stream === 'both');
          const streamNote = p.section === 'Medical Officers' && !streamOk
            ? (isPHC ? 'Aeromedical only — add to Aeromedical dept instead' : 'PHC stream — add to Cairns PHC instead')
            : p.section === 'Medical Officers' && p.stream === 'both' ? 'Works both streams'
            : p.section === 'Medical Officers' && p.stream === 'other' ? 'No shifts this period — confirm before adding'
            : null;
          return {
            rawLabel: p.rawLabel, name: p.name, fte: p.fte,
            suggestedRank: p.rank, rank,
            create: streamOk && suggestedStaff.length === 0,
            suggestedStaff, streamNote,
          };
        });
      setMissingStaff(missing);
      return;
    }
    if (format === 'admin') {
      // The three latest fortnights: name, payroll number, and FTE from
      // their hours (76 a fortnight is 1.0). Rank: the department's first.
      const missing = getAdminStaffRoster(workbook)
        .filter(p => !mappedLabels.has(staffLabelKey(p.name)) && !matchStaffName(p.name, knownStaff))
        .map(p => {
          const rank = staffRanks.find(r => /officer|ao/i.test(r.rank))?.rank || staffRanks[0]?.rank || '';
          const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
          return { rawLabel: p.name, name: p.name, fte: p.fte, payroll: p.payroll, suggestedRank: rank, rank, create: suggestedStaff.length === 0, suggestedStaff };
        });
      setMissingStaff(missing);
      return;
    }
    if (format === 'mareeba') {
      // Everyone across the sheet: rank from their half (SMO, PHO) or NP,
      // FTE from the row under the days (locums and casuals 0).
      const missing = getMareebaStaffRoster(workbook, sheetName)
        .filter(p => !mappedLabels.has(staffLabelKey(p.name)) && !matchStaffName(p.name, knownStaff))
        .map(p => {
          const rank = staffRanks.some(r => r.rank === p.rank) ? p.rank : suggestClassicRank(p.section);
          const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
          return { rawLabel: p.name, name: p.name, fte: p.fte, suggestedRank: rank, rank, create: suggestedStaff.length === 0, suggestedStaff };
        });
      setMissingStaff(missing);
      return;
    }
    if (format === 'gastro') {
      // Everyone in the Reference tab: rank from their specialty (if the
      // department has that rank), FTE 1.0 for gastroenterologists, 0 for
      // visiting specialties (on the roster, no login unless invited).
      const missing = getGastroStaffRoster(workbook)
        .filter(p => !mappedLabels.has(staffLabelKey(p.name)) && !matchStaffName(p.name, knownStaff))
        .map(p => {
          const rank = staffRanks.some(r => r.rank === p.rank) ? p.rank : '';
          const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
          return { rawLabel: p.name, name: p.name, fte: p.fte, suggestedRank: rank, rank, create: suggestedStaff.length === 0, suggestedStaff };
        });
      setMissingStaff(missing);
      return;
    }
    if (format === 'tully') {
      // The three latest fortnights that have started: names, payroll
      // numbers and FTE (SMOs from their shifts a fortnight) come from the
      // file; the section suggests the rank.
      const missing = getTullyStaffRoster(workbook)
        .filter(p => !mappedLabels.has(staffLabelKey(p.name)) && !matchStaffName(p.name, knownStaff))
        .map(p => {
          const rank = suggestClassicRank(p.section);
          const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
          return { rawLabel: p.name, name: p.name, fte: p.fte ?? 1, payroll: p.payroll, suggestedRank: rank, rank, create: suggestedStaff.length === 0, suggestedStaff };
        });
      setMissingStaff(missing);
      return;
    }
    if (format !== 'ed') {
      // Labels carry trailing speciality words ("Linda Thomson
      // Obstetrics"), so "already has a record" uses the same matching
      // the import itself does, not an exact name compare.
      const missing = getClassicStaffRoster(workbook)
        .filter(p => !mappedLabels.has(staffLabelKey(p.rawLabel)) && !matchStaffName(p.rawLabel, knownStaff))
        .map(p => {
          const rank = suggestClassicRank(p.section);
          // A likely existing record ("Thomas Newman" vs Tom Newman) starts
          // unticked, so the question gets answered before a duplicate is made.
          const suggestedStaff = suggestStaffMatches(p.rawLabel, knownStaff);
          return { rawLabel: p.rawLabel, name: p.name, fte: 0, suggestedRank: rank, rank, create: suggestedStaff.length === 0, suggestedStaff };
        });
      setMissingStaff(missing);
      return;
    }
    const roster = getEdStaffRoster(workbook);
    const existingNames = new Set(knownStaff.map(s => s.name.trim().toLowerCase()));
    const missing = roster
      .filter(p => !existingNames.has(p.name.toLowerCase()) && !mappedLabels.has(staffLabelKey(p.name)))
      .map(p => {
        const suggestedStaff = suggestStaffMatches(p.name, knownStaff);
        return {
          rawLabel: p.name,
          name: p.name,
          fte: 0,
          suggestedRank: p.suggestedRank,
          rank: staffRanks.some(r => r.rank === p.suggestedRank) ? p.suggestedRank : '',
          create: suggestedStaff.length === 0,
          suggestedStaff,
        };
      });
    setMissingStaff(missing);
  };

  const updateMissingStaffField = (index, field, value) => {
    setMissingStaff(prev => prev.map((p, i) => i === index ? { ...p, [field]: value } : p));
  };

  const handleCreateMissingStaff = async () => {
    const toCreate = missingStaff.filter(p => p.create);
    if (toCreate.length === 0) return;
    if (toCreate.some(p => !p.rank)) {
      setError('Every staff member being created needs a rank picked first.');
      return;
    }

    if (toCreate.some(p => !p.name.trim())) {
      setError('Every staff member being created needs a name.');
      return;
    }
    if (toCreate.some(p => Number.isNaN(parseFloat(p.fte)) || parseFloat(p.fte) < 0)) {
      setError('Every staff member being created needs an FTE of 0 or more.');
      return;
    }

    setCreatingStaff(true);
    setCreatingProgress({ current: 0, total: toCreate.length });
    setError(null);
    const created = [];
    try {
      for (let i = 0; i < toCreate.length; i++) {
        const person = toCreate[i];
        const name = person.name.trim();
        const { data, error: createError } = await createStaff(departmentId, name, person.rank, person.phone || '');
        if (createError) throw new Error(`${name}: ${createError.message}`);
        if (data) created.push(data);
        const fte = parseFloat(person.fte);
        if (fte !== 1 && data) {
          const { error: fteError } = await updateStaffFTE(data.staff_id, fte);
          if (fteError) throw new Error(`${name}: created, but failed to set FTE: ${fteError.message}`);
        }
        if (person.payroll && data) {
          const { error: payrollError } = await updateStaffPayrollNumber(data.staff_id, person.payroll);
          if (payrollError) throw new Error(`${name}: created, but failed to set the payroll number: ${payrollError.message}`);
        }
        // A corrected name no longer matches the sheet's label on its own
        // (e.g. "Rach Boland Obstetrics" created as "Rachel Boland"), so
        // remember which record that label means.
        if (data && !matchStaffName(person.rawLabel, [data])) {
          const { error: mapError } = await saveRosterImportMapping(departmentId, { kind: 'staff', source: staffMappingSource(person.rawLabel), staff_id: data.staff_id });
          if (mapError) throw new Error(`${name}: created, but failed to save the name mapping: ${mapError.message}`);
        }
        setCreatingProgress({ current: i + 1, total: toCreate.length });
      }
      if (onStaffChanged) await onStaffChanged();
      const fresh = await loadMappings();
      checkMissingStaff(created, fresh);
    } catch (err) {
      setError(`Failed to create staff: ${err.message}`);
    } finally {
      setCreatingStaff(false);
      setCreatingProgress(null);
    }
  };

  // mappingList overrides the `mappings` state — used straight after
  // saving one, before the state update has landed.
  const runImport = async (dryRun, mappingList = mappings, extraStaff = []) => {
    if (!workbook) return;
    const allTabs = (format === 'tully' || format === 'admin') && sheetName === ALL_TULLY_TABS;
    const what = allTabs ? `all ${historyTabs(workbook, format).length} fortnights up to now`
      : format === 'rfds' ? 'the whole 6-month RFDS roster'
      : format === 'shift_list' && weekIndex === 0 ? 'the whole file' : (format === 'tully' || format === 'admin') && weekIndex === 0 ? 'this fortnight'
      : (format === 'gastro' || format === 'mareeba') && weekIndex === 0 ? 'these four weeks' : 'this week';
    if (!dryRun && !window.confirm(`Write ${what} to the roster now? Review the dry run above first if you haven't already.`)) {
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const { codeMap, nameMappings } = buildMappingLookups(mappingList);
      const refs = { staffList: [...staffList, ...extraStaff], locations, activities, leaveTypes, dutyTypes, nameMappings };
      if (allTabs) {
        // One tab at a time, each replacing just its own dates.
        const tabs = historyTabs(workbook, format);
        const allResults = [];
        const summary = { dateStrs: [], existingAssignmentCount: 0, existingCardCount: 0, existingDutyCount: 0, applied: !dryRun };
        for (let t = 0; t < tabs.length; t++) {
          const tabPeople = format === 'admin'
            ? applyCodeMappings(parseAdminRange(workbook, tabs[t], 0), codeMap, (c) => ({ unmapped: c }))
            : applyTullyMappings(parseTullyRange(workbook, tabs[t], 0), codeMap);
          const { data, error: importError, deletionSummary: tabSummary } = await importRosterWeek(departmentId, tabPeople, refs, {
            dryRun, addUnnamedAsUnfilled, onCallChoices, keepOnCall,
            onProgress: (current, total) => setImportProgress({ current, total, label: `Fortnight ${t + 1} of ${tabs.length} (${tabs[t]}): ${current} of ${total} people` }),
          });
          if (importError) throw new Error(`${tabs[t]}: ${importError.message}`);
          allResults.push(...data);
          if (tabSummary) {
            summary.dateStrs.push(...tabSummary.dateStrs);
            summary.existingAssignmentCount += tabSummary.existingAssignmentCount;
            summary.existingCardCount += tabSummary.existingCardCount;
            summary.existingDutyCount += tabSummary.existingDutyCount;
          }
        }
        setResults(allResults);
        setDeletionSummary(summary);
        setWasDryRun(dryRun);
        return;
      }
      let people;
      if (format === 'rfds') {
        const baseName = (departmentName || '').replace(/\s+(aeromedical|phc|primary health care).*/i, '').trim() || 'Cairns';
        const { people: rfdsP } = parseRfdsRoster(rawBuffer, baseName);
        const knownNames = new Set([...staffList, ...extraStaff].map(s => s.name.trim().toLowerCase()));
        const filtered = rfdsP.filter(p => knownNames.has(p.rawLabel.trim().toLowerCase()));
        // Filter days to the selected date range (DD/MM/YYYY → YYYY-MM-DD compare)
        const toISO = (ddmmyyyy) => { const [d,m,y] = ddmmyyyy.split('/'); return `${y}-${m}-${d}`; };
        people = filtered.map(p => ({
          ...p,
          days: p.days.filter(day => {
            const iso = toISO(day.date);
            return (!rfdsFromDate || iso >= rfdsFromDate) && (!rfdsToDate || iso <= rfdsToDate);
          }),
        })).filter(p => p.days.length > 0);
      } else if (format === 'shift_list') {
        // Saved code mappings are applied per shift name inside the parser,
        // since a day can hold several.
        people = parseShiftListRange(workbook, weekIndex, codeMap);
      } else if (format === 'gastro') {
        people = applyCodeMappings(parseGastroRange(workbook, sheetName, weekIndex), codeMap, (c) => ({ unmapped: c }));
      } else if (format === 'mareeba') {
        people = applyCodeMappings(parseMareebaRange(workbook, sheetName, weekIndex), codeMap, (c) => ({ unmapped: c }));
      } else if (format === 'admin') {
        people = applyCodeMappings(parseAdminRange(workbook, sheetName, weekIndex), codeMap, (c) => ({ unmapped: c }));
      } else if (format === 'tully') {
        // A mapped work area keeps the sheet's hours for that day.
        people = applyTullyMappings(parseTullyRange(workbook, sheetName, weekIndex), codeMap);
      } else {
        const parsed = format === 'ed' ? parseEdWeek(workbook, sheetName, weekIndex) : parseRosterWeek(workbook, weekIndex);
        const baseResolve = format === 'ed' ? resolveEdShiftCode : resolveClassicAnySection;
        const mapped = applyCodeMappings(parsed, codeMap, baseResolve);
        people = usePrimaryAllocation ? applyPrimaryAllocation(mapped, codeMap, baseResolve) : mapped;
      }
      setImportProgress({ current: 0, total: people.length });
      const { data, error: importError, deletionSummary: nextDeletionSummary } = await importRosterWeek(
        departmentId, people,
        { staffList: [...staffList, ...extraStaff], locations, activities, leaveTypes, dutyTypes, nameMappings },
        { dryRun, addUnnamedAsUnfilled, onCallChoices, keepOnCall, onProgress: (current, total) => setImportProgress({ current, total }) }
      );
      if (importError) throw importError;

      // RFDS: after a real write, create duty assignments for D1/N crew.
      if (format === 'rfds' && !dryRun) {
        const allStaff = [...staffList, ...extraStaff];
        const dutyRows = [];
        const noAccountNames = new Set();
        const noShiftNames = new Set();
        for (const person of people) {
          const staff = allStaff.find(s => s.name.trim().toLowerCase() === person.rawLabel.trim().toLowerCase());
          if (!staff) {
            // Check if this person has any duty-eligible shift — if so, flag as missing account
            const hasDutyShift = person.days.some(d => d.rawShift && rfdsDutyKey(person.section, d.rawShift));
            if (hasDutyShift) noAccountNames.add(`${person.rawLabel} (${person.section})`);
            continue;
          }
          for (const day of person.days) {
            if (!day.rawShift || !day.resolvedShift?.segments) continue;
            const key = rfdsDutyKey(person.section, day.rawShift);
            if (!key) continue;
            // DD/MM/YYYY → YYYY-MM-DD
            const [dd, mm, yyyy] = day.date.split('/');
            const iso = `${yyyy}-${mm}-${dd}`;
            dutyRows.push({ department_id: departmentId, date: iso, duty_type: key, staff_id: staff.staff_id });
          }
        }
        // Deduplicate by (date, duty_type) — two MOs on D1 on the same day
        // both map to day_mo; Supabase rejects two rows with the same conflict
        // key in one batch. Keep the last match (arbitrary but consistent).
        const dutyMap = new Map();
        for (const row of dutyRows) dutyMap.set(`${row.date}|${row.duty_type}`, row);
        const dedupedDutyRows = [...dutyMap.values()];
        const missingAccounts = [...noAccountNames];
        if (dedupedDutyRows.length) {
          const { error: dutyError } = await upsertRfdsdutyAssignments(dedupedDutyRows);
          setDutyAssignmentResult({ count: dedupedDutyRows.length, error: dutyError ? dutyError.message || String(dutyError) : null, missingAccounts });
        } else {
          setDutyAssignmentResult({ count: 0, error: null, missingAccounts });
        }
      }

      setResults(data);
      setDeletionSummary(nextDeletionSummary);
      setWasDryRun(dryRun);
    } catch (err) {
      setError(`Import failed: ${err.message}`);
    } finally {
      setLoading(false);
      setImportProgress(null);
    }
  };

  // extra: for kind 'staff', the result row's { section } — used to
  // pre-fill a new staff member's rank. FTE always starts at 0.
  const openMappingDraft = (kind, source, extra = {}) => {
    const existing = mappings.find(m => m.kind === kind && m.source === source);
    const suggestedRank = extra.section ? suggestClassicRank(extra.section) : '';
    setMappingDraft({
      kind,
      source,
      staff_mode: existing?.staff_id || kind !== 'staff' ? 'existing' : 'new',
      staff_id: existing?.staff_id || '',
      new_name: cleanStaffLabel(source),
      new_rank: staffRanks.some(r => r.rank === suggestedRank) ? suggestedRank : '',
      new_fte: 0,
      mode: existing?.leave_type_id ? 'leave' : 'shift',
      location_id: existing?.location_id || '',
      activity_id: existing?.activity_id || '',
      leave_type_id: existing?.leave_type_id || '',
      start_time: existing?.start_time?.slice(0, 5) || '08:00',
      end_time: existing?.end_time?.slice(0, 5) || '18:00',
    });
  };

  // Picking a location for a code pre-fills that location's own default
  // times, if it has them — still editable.
  const handleDraftLocationChange = (locationId) => {
    const location = locations.find(l => l.location_id === locationId);
    setMappingDraft(prev => ({
      ...prev,
      location_id: locationId,
      ...(prev.kind === 'code' && location?.default_start_time && location?.default_end_time
        ? { start_time: location.default_start_time.slice(0, 5), end_time: location.default_end_time.slice(0, 5) }
        : {}),
    }));
  };

  const mappingDraftIsComplete = (d) => {
    if (!d) return false;
    if (d.kind === 'location') return !!d.location_id;
    if (d.kind === 'activity') return !!d.activity_id;
    if (d.kind === 'staff') return d.staff_mode === 'existing' ? !!d.staff_id : !!(d.new_name.trim() && d.new_rank && parseFloat(d.new_fte) >= 0);
    if (d.mode === 'leave') return !!d.leave_type_id;
    return !!(d.location_id && d.activity_id && d.start_time && d.end_time);
  };

  const handleSaveMapping = async () => {
    const d = mappingDraft;
    if (!mappingDraftIsComplete(d)) return;
    setSavingMapping(true);
    try {
      if (d.kind === 'staff') {
        let staffId = d.staff_id;
        const extraStaff = [];
        if (d.staff_mode === 'new') {
          const name = d.new_name.trim();
          const { data, error: createError } = await createStaff(departmentId, name, d.new_rank, '');
          if (createError) throw createError;
          const fte = parseFloat(d.new_fte);
          if (!Number.isNaN(fte) && fte !== 1) {
            const { error: fteError } = await updateStaffFTE(data.staff_id, fte);
            if (fteError) throw new Error(`created ${name}, but failed to set FTE: ${fteError.message}`);
          }
          staffId = data.staff_id;
          extraStaff.push(data);
        }
        const { error: saveError } = await saveRosterImportMapping(departmentId, { kind: 'staff', source: d.source, staff_id: staffId });
        if (saveError) throw saveError;
        setMappingDraft(null);
        if (d.staff_mode === 'new' && onStaffChanged) await onStaffChanged();
        const fresh = await loadMappings();
        await runImport(true, fresh, extraStaff);
        return;
      }
      const isLeave = d.kind === 'code' && d.mode === 'leave';
      const { error: saveError } = await saveRosterImportMapping(departmentId, {
        kind: d.kind,
        source: d.source,
        location_id: d.kind !== 'activity' && !isLeave ? d.location_id : null,
        activity_id: d.kind !== 'location' && !isLeave ? d.activity_id : null,
        leave_type_id: isLeave ? d.leave_type_id : null,
        start_time: d.kind === 'code' && !isLeave ? d.start_time : null,
        end_time: d.kind === 'code' && !isLeave ? d.end_time : null,
      });
      if (saveError) throw saveError;
      setMappingDraft(null);
      const fresh = await loadMappings();
      // Re-check straight away so the officer sees the error clear.
      await runImport(true, fresh);
    } catch (err) {
      setError(`Failed to save mapping: ${err.message}`);
    } finally {
      setSavingMapping(false);
    }
  };

  // "Same person?" yes — from a results row or the missing staff list.
  // Saves the sheet label -> existing record mapping (same as Fix name),
  // then refreshes whichever list asked.
  const handleConfirmSamePerson = async (rawLabel, staffId, from) => {
    setError(null);
    const { error: saveError } = await saveRosterImportMapping(departmentId, { kind: 'staff', source: staffMappingSource(rawLabel), staff_id: staffId });
    if (saveError) {
      setError(`Failed to save the name match: ${saveError.message}`);
      return;
    }
    const fresh = await loadMappings();
    if (from === 'missing') checkMissingStaff([], fresh);
    else await runImport(true, fresh);
  };

  const handleDeleteMapping = async (mappingId) => {
    const { error: deleteError } = await deleteRosterImportMapping(mappingId);
    if (deleteError) {
      setError(`Failed to delete mapping: ${deleteError.message}`);
      return;
    }
    setResults(null);
    setDeletionSummary(null);
    await loadMappings();
  };

  // What a result row's Map… button fixes — an unknown code, or a
  // location/activity name the department doesn't have. A row missing
  // both a location and an activity gets a button for each.
  const mappableTargets = (r) => {
    if (r.ok) return [];
    if (r.unmappedCode) return [{ kind: 'code', source: r.unmappedCode }];
    if (r.unmatchedLabel) return [{ kind: 'staff', source: staffMappingSource(r.unmatchedLabel), section: r.section, fte: r.fte }];
    return [
      r.missingLocation ? { kind: 'location', source: r.missingLocation } : null,
      r.missingActivity ? { kind: 'activity', source: r.missingActivity } : null,
    ].filter(Boolean);
  };

  const describeMappingTarget = (m) => {
    if (m.kind === 'staff') return staffList.find(st => st.staff_id === m.staff_id)?.name || '(staff member not loaded)';
    if (m.leave_type_id) return `Leave: ${leaveTypes.find(lt => lt.leave_type_id === m.leave_type_id)?.name || '(deleted leave type)'}`;
    const location = m.location_id ? (locations.find(l => l.location_id === m.location_id)?.name || '(deleted location)') : null;
    const activity = m.activity_id ? (activities.find(a => a.activity_id === m.activity_id)?.name || '(deleted activity)') : null;
    const times = m.start_time && m.end_time ? ` ${m.start_time.slice(0, 5)}–${m.end_time.slice(0, 5)}` : '';
    return [location, activity].filter(Boolean).join(' / ') + times;
  };

  const activeLocations = locations.filter(l => l.active !== false);
  const draftLocation = mappingDraft ? locations.find(l => l.location_id === mappingDraft.location_id) : null;
  // A location limited to certain activities only offers those, same as
  // everywhere else a location's activity is picked.
  const draftActivities = draftLocation?.allowed_activity_ids?.length > 0
    ? activities.filter(a => draftLocation.allowed_activity_ids.includes(a.activity_id))
    : activities;

  const isClash = (r) => r.action === 'on call clash';
  const unchosenClashCount = results?.filter(r => isClash(r) && !(r.clashKey in onCallChoices)).length ?? 0;
  const okCount = results?.filter(r => !isClash(r) && r.ok && !r.action?.startsWith('unfilled')).length ?? 0;
  const unfilledCount = results?.filter(r => r.ok && r.action?.startsWith('unfilled')).length ?? 0;
  const errorCount = results?.filter(r => !isClash(r) && !r.ok).length ?? 0;
  const clashCount = results?.filter(isClash).length ?? 0;
  const shownResults = (results || [])
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (!showErrors && !showClashes) || (showErrors && !isClash(r) && !r.ok) || (showClashes && isClash(r)));

  return (
    <div>
      <div className="mb-4">
        <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Roster format</label>
        {isSuperAdmin ? (
          <>
            <select
              value={format}
              onChange={(e) => handleSuperAdminFormatChange(e.target.value)}
              disabled={savingFormat}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm disabled:opacity-50"
            >
              {FORMATS.map(f => (
                <option key={f.value} value={f.value}>{f.label}</option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">Super-admin only — this sets which format this department always uses, for every officer.</p>
          </>
        ) : (
          <p className="px-3 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50 text-gray-700">
            {FORMATS.find(f => f.value === format)?.label || format}
          </p>
        )}
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-300 rounded-lg flex gap-2 items-start">
          <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}

      <label className="flex items-center justify-center gap-2 w-full px-4 py-3 border-2 border-dashed border-gray-300 rounded-lg text-sm text-gray-600 hover:border-blue-400 hover:bg-blue-50 cursor-pointer transition mb-4">
        <Upload size={18} />
        {fileName || 'Choose an Excel roster file (.xlsx)'}
        <input type="file" accept=".xlsx" onChange={handleFileChange} className="hidden" />
      </label>

      {workbook && SHEET_FORMATS.includes(format) && (
        <div className="mb-4">
          <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">{format === 'tully' ? 'Fortnight (tab)' : format === 'gastro' ? 'Roster (tab)' : 'Sheet'}</label>
          <select
            value={sheetName}
            onChange={(e) => loadEdSheet(workbook, e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
          >
            {(format === 'tully' || format === 'admin') && <option value={ALL_TULLY_TABS}>All fortnights up to now ({historyTabs(workbook, format).length} tabs, for fairness history)</option>}
            {sheetNames.map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </div>
      )}

      {workbook && format === 'rfds' && (
        <div className="mb-4">
          <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Dates to import</label>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-gray-500 mb-1">From</label>
              <input type="date" value={rfdsFromDate} onChange={e => { setRfdsFromDate(e.target.value); setResults(null); setDutyAssignmentResult(null); }} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">To</label>
              <input type="date" value={rfdsToDate} onChange={e => { setRfdsToDate(e.target.value); setResults(null); setDutyAssignmentResult(null); }} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
            </div>
          </div>
          <p className="text-xs text-gray-500 mt-1">Leave both blank to import the whole spreadsheet.</p>
        </div>
      )}
      {workbook && format !== 'rfds' && (
        <div className="mb-4">
          <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">{['shift_list', 'tully', 'gastro', 'mareeba', 'admin'].includes(format) ? 'Dates to import' : 'Week to import'}</label>
          <select
            value={weekIndex}
            onChange={(e) => { setWeekIndex(parseInt(e.target.value, 10)); setResults(null); setDeletionSummary(null); }}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
          >
            {weekRanges.map((range, i) => (
              <option key={i} value={i}>{range.label || `Week ${i + 1} (${range.start}–${range.end})`}</option>
            ))}
          </select>
        </div>
      )}

      {workbook && (
        <div className="mb-4">
          <button
            onClick={() => checkMissingStaff()}
            className="w-full px-4 py-2 bg-purple-100 hover:bg-purple-200 text-purple-900 font-medium rounded-lg transition text-sm"
          >
            Check for Missing Staff
          </button>
          {format === 'tully' && (
            <p className="text-xs text-gray-500 mt-1">Looks at the three latest fortnights that have started ({tullyStaffTabs(workbook).join(', ')}), with payroll numbers and FTE from the file (SMOs: 10 shifts a fortnight is 1.0).</p>
          )}

          {missingStaff && (
            missingStaff.length === 0 ? (
              <p className="text-xs text-gray-500 mt-2">Everyone in this file already has a staff record.</p>
            ) : (
              <div className="mt-3 p-3 border border-purple-200 bg-purple-50 rounded-lg space-y-2">
                <p className="text-xs font-semibold text-purple-900">
                  {missingStaff.length} {missingStaff.length === 1 ? 'person' : 'people'} in this file have no staff record yet:
                </p>
                {missingStaff.map((p, i) => (
                  <div key={p.rawLabel} className={`flex flex-wrap items-center gap-2 p-2 rounded border ${p.streamNote && !p.create ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-200'}`}>
                    <input
                      type="checkbox"
                      checked={p.create}
                      onChange={(e) => updateMissingStaffField(i, 'create', e.target.checked)}
                    />
                    <input
                      type="text"
                      value={p.name}
                      onChange={(e) => updateMissingStaffField(i, 'name', e.target.value)}
                      disabled={!p.create}
                      title={p.rawLabel !== p.name ? `From the sheet: "${p.rawLabel}"` : undefined}
                      className="text-sm font-medium text-gray-900 flex-1 min-w-[8rem] px-2 py-1 border border-gray-300 rounded disabled:opacity-50"
                    />
                    <label className="flex items-center gap-1 text-xs text-gray-500">
                      FTE
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        value={p.fte}
                        onChange={(e) => updateMissingStaffField(i, 'fte', e.target.value)}
                        disabled={!p.create}
                        className="w-16 px-1 py-1 border border-gray-300 rounded text-xs disabled:opacity-50"
                      />
                    </label>
                    <select
                      value={p.rank}
                      onChange={(e) => updateMissingStaffField(i, 'rank', e.target.value)}
                      disabled={!p.create}
                      className="px-2 py-1 border border-gray-300 rounded text-xs disabled:opacity-50"
                    >
                      <option value="">— Select a rank —</option>
                      {staffRanks.map(r => (
                        <option key={r.rule_id} value={r.rank}>{r.rank}</option>
                      ))}
                    </select>
                    {p.streamNote && (
                      <span className="text-xs basis-full text-amber-700 italic">{p.streamNote}</span>
                    )}
                    {p.suggestedStaff?.map(st => (
                      <span key={st.staff_id} className="text-xs text-purple-900 basis-full flex items-center gap-2">
                        Is this {st.name}?
                        <button
                          onClick={() => handleConfirmSamePerson(p.rawLabel, st.staff_id, 'missing')}
                          className="px-2 py-0.5 bg-purple-600 hover:bg-purple-700 text-white font-medium rounded transition"
                        >
                          Yes, same person
                        </button>
                        <span className="text-gray-500">or tick the box to create a new record</span>
                      </span>
                    ))}
                    {p.suggestedRank && !staffRanks.some(r => r.rank === p.suggestedRank) && (
                      <span className="text-xs text-amber-700 basis-full">
                        Suggested rank "{p.suggestedRank}" doesn't exist yet — add it in Settings → Ranks, or pick a different one.
                      </span>
                    )}
                  </div>
                ))}
                <button
                  onClick={handleCreateMissingStaff}
                  disabled={creatingStaff || missingStaff.every(p => !p.create)}
                  className="w-full px-3 py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-medium rounded-lg transition text-sm flex items-center justify-center gap-2"
                >
                  {creatingStaff && <Loader size={16} className="animate-spin" />}
                  Create Selected Staff
                </button>
                {creatingProgress && <ProgressBar current={creatingProgress.current} total={creatingProgress.total} />}
              </div>
            )
          )}
        </div>
      )}

      {workbook && (
        <div className="mb-4">
          <label className="flex items-start gap-2 mb-3 text-sm text-gray-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={keepOnCall}
              onChange={(e) => { setKeepOnCall(e.target.checked); setResults(null); setDeletionSummary(null); }}
              className="mt-0.5"
            />
            <span>
              Keep on call as it is
              <span className="block text-xs text-gray-500">
                The import doesn't delete anyone's on call for these dates, and doesn't add the file's: on call stays exactly as it is in Rstar. Untick to replace it with the file's.
              </span>
            </span>
          </label>
          {format === 'classic' && (
            <label className="flex items-start gap-2 mb-3 text-sm text-gray-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={addUnnamedAsUnfilled}
                onChange={(e) => { setAddUnnamedAsUnfilled(e.target.checked); setResults(null); }}
                className="mt-0.5"
              />
              <span>
                Add unnamed shifts as unfilled
                <span className="block text-xs text-gray-500">
                  A row with shifts but no name becomes empty shifts on the roster, marked with the grade of its section (SMO, Registrar or Intern) so they can be offered for volunteering to that level and above only. Untick to leave them off the roster.
                </span>
              </span>
            </label>
          )}
          {format === 'classic' && (
            <label className="flex items-start gap-2 mb-3 text-sm text-gray-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={usePrimaryAllocation}
                onChange={(e) => { setUsePrimaryAllocation(e.target.checked); setResults(null); }}
                className="mt-0.5"
              />
              <span>
                Dual allocations: first allocation for the whole day (trial)
                <span className="block text-xs text-gray-500">
                  A shift like "Ward 2/ED" puts the person in Ward 2 for the whole day instead of Ward 2 in the morning and ED in the afternoon. Untick to split the day as before.
                </span>
              </span>
            </label>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => runImport(true)}
              disabled={loading}
              className="flex-1 px-4 py-2 bg-gray-800 hover:bg-gray-900 disabled:opacity-50 text-white font-medium rounded-lg transition text-sm flex items-center justify-center gap-2"
            >
              {loading && <Loader size={16} className="animate-spin" />}
              Dry Run
            </button>
            <button
              onClick={() => runImport(false)}
              disabled={loading || !results || unchosenClashCount > 0}
              title={!results ? 'Run a dry run first' : unchosenClashCount > 0 ? 'Choose who\'s on call for each clash below first' : undefined}
              className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-medium rounded-lg transition text-sm"
            >
              Write to Roster
            </button>
          </div>
          {importProgress && <ProgressBar current={importProgress.current} total={importProgress.total} label={importProgress.label || `${importProgress.current} of ${importProgress.total} people`} />}
        </div>
      )}

      {deletionSummary && (
        <div className={`mb-3 p-3 rounded-lg border flex gap-2 items-start ${
          deletionSummary.existingAssignmentCount === 0 && deletionSummary.existingCardCount === 0 && !deletionSummary.existingDutyCount
            ? 'bg-gray-50 border-gray-200'
            : 'bg-amber-50 border-amber-300'
        }`}>
          <AlertCircle size={16} className={`flex-shrink-0 mt-0.5 ${
            deletionSummary.existingAssignmentCount === 0 && deletionSummary.existingCardCount === 0 && !deletionSummary.existingDutyCount ? 'text-gray-400' : 'text-amber-600'
          }`} />
          <p className="text-xs text-gray-700">
            {deletionSummary.existingAssignmentCount === 0 && deletionSummary.existingCardCount === 0 && !deletionSummary.existingDutyCount ? (
              <>No existing roster data found for the {deletionSummary.dateStrs.length} date{deletionSummary.dateStrs.length === 1 ? '' : 's'} in this file — nothing to replace.</>
            ) : deletionSummary.applied ? (
              <>
                This file is the source of truth for these dates — <strong>{deletionSummary.existingAssignmentCount}</strong> existing assignment{deletionSummary.existingAssignmentCount === 1 ? '' : 's'} across <strong>{deletionSummary.existingCardCount}</strong> card{deletionSummary.existingCardCount === 1 ? '' : 's'} {deletionSummary.existingCardCount === 1 ? 'was' : 'were'} deleted{deletionSummary.existingDutyCount > 0 && <>, along with <strong>{deletionSummary.existingDutyCount}</strong> on-call slot{deletionSummary.existingDutyCount === 1 ? '' : 's'}</>}, before writing the roster below.
              </>
            ) : (
              <>
                This file is the source of truth for these dates — writing it for real will <strong>delete {deletionSummary.existingAssignmentCount}</strong> existing assignment{deletionSummary.existingAssignmentCount === 1 ? '' : 's'} across <strong>{deletionSummary.existingCardCount}</strong> card{deletionSummary.existingCardCount === 1 ? '' : 's'}{deletionSummary.existingDutyCount > 0 && <>, and <strong>{deletionSummary.existingDutyCount}</strong> on-call slot{deletionSummary.existingDutyCount === 1 ? '' : 's'} ({['shift_list', 'tully', 'gastro', 'mareeba'].includes(format) ? 'the on-call slots this file names, replaced by its on call' : 'ED/Anaesthetics/Obstetrics on call, replaced by the sheet\'s CALL OBLIGATION row'})</>}, before writing the roster below. Other duty slots and recorded leave are never touched by an import.
              </>
            )}
          </p>
        </div>
      )}

      {dutyAssignmentResult && !wasDryRun && (
        <div className={`mb-3 p-3 rounded-lg text-sm ${dutyAssignmentResult.error ? 'bg-red-50 border border-red-200 text-red-800' : 'bg-green-50 border border-green-200 text-green-800'}`}>
          <p className="font-medium">
            {dutyAssignmentResult.error
              ? `First On assignments failed: ${dutyAssignmentResult.error}`
              : dutyAssignmentResult.count === 0
                ? 'No First On assignments to create (no D1/N duty codes in range).'
                : `${dutyAssignmentResult.count} First On assignment${dutyAssignmentResult.count === 1 ? '' : 's'} written.`}
          </p>
          {dutyAssignmentResult.missingAccounts?.length > 0 && (
            <p className="mt-1 text-xs opacity-80">
              No account (skipped): {dutyAssignmentResult.missingAccounts.join(', ')}
            </p>
          )}
        </div>
      )}

      {results && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-semibold text-gray-900">
              {wasDryRun ? 'Dry run result' : 'Import result'} — {okCount} would {wasDryRun ? '' : 'did '}succeed, {unfilledCount > 0 ? `${unfilledCount} unfilled, ` : ''}{clashCount > 0 ? `${clashCount} on-call clash${clashCount === 1 ? '' : 'es'}, ` : ''}{errorCount} error{errorCount === 1 ? '' : 's'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-2 text-xs">
            <span className="text-gray-600">Show only:</span>
            <button
              onClick={() => setShowErrors(v => !v)}
              aria-pressed={showErrors}
              className={`px-2.5 py-1 rounded-full border font-medium ${showErrors ? 'bg-red-600 border-red-600 text-white' : 'bg-white border-red-300 text-red-700 hover:bg-red-50'}`}
            >
              Errors ({errorCount})
            </button>
            <button
              onClick={() => setShowClashes(v => !v)}
              aria-pressed={showClashes}
              className={`px-2.5 py-1 rounded-full border font-medium ${showClashes ? 'bg-amber-600 border-amber-600 text-white' : 'bg-white border-amber-300 text-amber-800 hover:bg-amber-50'}`}
            >
              On-call clashes ({clashCount})
            </button>
            {(showErrors || showClashes) && (
              <span className="text-gray-500">{shownResults.length} of {results.length} shown · tap again to show everything</span>
            )}
          </div>
          {wasDryRun && unchosenClashCount > 0 && (
            <div className="mb-2 p-3 rounded-lg border bg-amber-50 border-amber-300 flex gap-2 items-start">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5 text-amber-600" />
              <p className="text-xs text-gray-700">
                <strong>{unchosenClashCount}</strong> on-call slot{unchosenClashCount === 1 ? ' has' : 's have'} more than one person down for {unchosenClashCount === 1 ? 'it' : 'them'} on the sheet. Choose who's on call for each one below before writing{format === 'classic' ? ' — the person on the EDL + OC shift is suggested' : ''}.
              </p>
            </div>
          )}
          <div className="max-h-96 overflow-y-auto border border-gray-200 rounded-lg divide-y divide-gray-100">
            {shownResults.length === 0 && <p className="p-2 text-xs text-gray-500">Nothing to show with this filter.</p>}
            {shownResults.map(({ r, i }) => (
              <div key={i} className={`p-2 text-xs ${isClash(r) ? (r.clashKey in onCallChoices ? 'bg-white' : 'bg-amber-50') : !r.ok ? 'bg-red-50' : r.action?.startsWith('unfilled') ? 'bg-amber-50' : 'bg-white'}`}>
                <span className="font-semibold text-gray-900">{isClash(r) ? r.dutyLabel : (r.staffName || r.rawLabel)}</span>
                {r.date && <span className="text-gray-500"> · {r.date}</span>}
                {isClash(r) ? (
                  <span className="text-amber-800">
                    {' — '}{r.candidates.length} people down for it. On call:
                    {[...r.candidates.map(c => ({ value: c.staffId, label: c.onEdl && c.staffId === r.suggestedStaffId ? `${c.staffName} (EDL + OC, suggested)` : c.staffName })), { value: '', label: 'Nobody' }].map(option => {
                      const picked = onCallChoices[r.clashKey] === option.value;
                      return (
                        <button
                          key={option.value || 'nobody'}
                          onClick={() => wasDryRun && setOnCallChoices(prev => ({ ...prev, [r.clashKey]: option.value }))}
                          disabled={!wasDryRun}
                          className={`ml-2 px-2 py-0.5 font-medium rounded transition ${picked ? 'bg-blue-600 text-white' : 'bg-white border border-amber-300 text-amber-900 hover:bg-amber-100'}`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </span>
                ) : r.action === 'unfilled' ? (
                  <span className="text-amber-800">
                    {' — '}Added as unfilled ({r.gradeLabel}): {r.job ? `${r.job}${r.sharedJobCard ? ' (an open place on its card)' : ''}: ` : ''}{r.location} / {r.activity} {r.start}–{r.end}
                  </span>
                ) : r.action === 'unfilled duty' ? (
                  <span className="text-amber-800">
                    {' — '}On-call duty with no name ({r.gradeLabel}): {r.activity} — not changed; assign it in the duty roster
                  </span>
                ) : r.ok ? (
                  <span className="text-gray-700">
                    {' — '}
                    {r.action === 'mark unavailable'
                      ? (r.leaveCode ? `Leave (${r.leaveCode})` : 'Unavailable')
                      : r.action === 'mark available'
                        ? 'Available'
                      : r.action === 'on call'
                        ? `On call: ${r.dutyLabel}`
                        : `${r.job ? `${r.job}: ` : ''}${r.location} / ${r.activity} ${r.start}–${r.end}`}
                  </span>
                ) : (
                  <span className="text-red-700"> — {r.reason || r.error}</span>
                )}
                {!r.ok && r.suggestedStaff?.map(st => (
                  <button
                    key={`same-${st.staff_id}`}
                    onClick={() => handleConfirmSamePerson(r.unmatchedLabel, st.staff_id, 'results')}
                    className="ml-2 px-2 py-0.5 bg-purple-100 hover:bg-purple-200 text-purple-900 font-medium rounded transition"
                  >
                    Same person as {st.name}?
                  </button>
                ))}
                {mappableTargets(r).map(t => (
                  <button
                    key={`${t.kind}|${t.source}`}
                    onClick={() => openMappingDraft(t.kind, t.source, t)}
                    className="ml-2 px-2 py-0.5 bg-blue-100 hover:bg-blue-200 text-blue-900 font-medium rounded transition"
                  >
                    {t.kind === 'staff' ? `Fix name "${t.source}"` : t.kind === 'code' ? `Map "${t.source}"` : `Map ${t.kind} "${t.source}"`}…
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Collapsed by default — they're applied to every run either way,
          and the Map… buttons in the results open them for editing. */}
      {mappings.length > 0 && (
        <details className="mt-4">
          <summary className="text-xs font-semibold text-gray-600 uppercase mb-2 cursor-pointer select-none hover:text-gray-900">
            Saved mappings ({mappings.length})
          </summary>
          <div className="border border-gray-200 rounded-lg divide-y divide-gray-100">
            {mappings.map(m => (
              <div key={m.mapping_id} className="p-2 text-xs flex items-center justify-between gap-2">
                <span>
                  <span className="text-gray-500">{MAPPING_KIND_LABEL[m.kind]} </span>
                  <span className="font-semibold text-gray-900">"{m.source}"</span>
                  <span className="text-gray-700"> → {describeMappingTarget(m)}</span>
                </span>
                <div className="flex gap-1 flex-shrink-0">
                  <button
                    onClick={() => openMappingDraft(m.kind, m.source)}
                    className="px-2 py-0.5 bg-blue-100 hover:bg-blue-200 text-blue-900 font-medium rounded transition"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => handleDeleteMapping(m.mapping_id)}
                    className="px-2 py-0.5 bg-red-100 hover:bg-red-200 text-red-900 font-medium rounded transition"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {mappingDraft && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg shadow-lg p-6 w-full max-w-md max-h-[85vh] overflow-y-auto">
            <div className="flex justify-between items-start mb-4">
              <h2 className="text-lg font-bold text-gray-900">
                {mappingDraft.kind === 'staff' ? `Who is "${mappingDraft.source}"?` : `Map ${mappingDraft.kind === 'code' ? 'code' : mappingDraft.kind} "${mappingDraft.source}"`}
              </h2>
              <button onClick={() => setMappingDraft(null)} className="p-1 hover:bg-gray-100 rounded-lg">
                <X size={20} />
              </button>
            </div>
            <p className="text-xs text-gray-500 mb-4">
              Saved for this department — every later import (any week, any file) treats "{mappingDraft.source}" this way.
            </p>

            {mappingDraft.kind === 'code' && (
              <div className="flex gap-4 mb-4 text-sm">
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={mappingDraft.mode === 'shift'} onChange={() => setMappingDraft(prev => ({ ...prev, mode: 'shift' }))} />
                  A shift
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={mappingDraft.mode === 'leave'} onChange={() => setMappingDraft(prev => ({ ...prev, mode: 'leave' }))} />
                  Leave
                </label>
              </div>
            )}

            {mappingDraft.kind === 'staff' ? (
              <>
                <div className="flex gap-4 mb-4 text-sm">
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={mappingDraft.staff_mode === 'existing'} onChange={() => setMappingDraft(prev => ({ ...prev, staff_mode: 'existing' }))} />
                    Existing staff member
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={mappingDraft.staff_mode === 'new'} onChange={() => setMappingDraft(prev => ({ ...prev, staff_mode: 'new' }))} />
                    New staff member
                  </label>
                </div>
                {mappingDraft.staff_mode === 'existing' ? (
                  <div className="mb-4">
                    <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Staff member</label>
                    <select
                      value={mappingDraft.staff_id}
                      onChange={(e) => setMappingDraft(prev => ({ ...prev, staff_id: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                    >
                      <option value="">— Select a staff member —</option>
                      {[...staffList].filter(st => st.active !== false).sort((a, b) => a.name.localeCompare(b.name)).map(st => (
                        <option key={st.staff_id} value={st.staff_id}>{st.name}</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <>
                    <div className="mb-4">
                      <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Name</label>
                      <input
                        type="text"
                        value={mappingDraft.new_name}
                        onChange={(e) => setMappingDraft(prev => ({ ...prev, new_name: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                      />
                      <p className="text-xs text-gray-500 mt-1">Guessed from the sheet — correct it if needed (e.g. "Rach" → "Rachel").</p>
                    </div>
                    <div className="mb-4 flex gap-3">
                      <div className="flex-1">
                        <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Rank</label>
                        <select
                          value={mappingDraft.new_rank}
                          onChange={(e) => setMappingDraft(prev => ({ ...prev, new_rank: e.target.value }))}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        >
                          <option value="">— Select a rank —</option>
                          {staffRanks.map(r => (
                            <option key={r.rule_id} value={r.rank}>{r.rank}</option>
                          ))}
                        </select>
                      </div>
                      <div className="w-24">
                        <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">FTE</label>
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={mappingDraft.new_fte}
                          onChange={(e) => setMappingDraft(prev => ({ ...prev, new_fte: e.target.value }))}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        />
                      </div>
                    </div>
                    <p className="text-xs text-gray-500 mb-4">FTE starts at 0 (casual/locum) — set it if they work a regular fraction.</p>
                  </>
                )}
              </>
            ) : mappingDraft.kind === 'code' && mappingDraft.mode === 'leave' ? (
              <div className="mb-4">
                <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Leave type</label>
                <select
                  value={mappingDraft.leave_type_id}
                  onChange={(e) => setMappingDraft(prev => ({ ...prev, leave_type_id: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                >
                  <option value="">— Select a leave type —</option>
                  {leaveTypes.map(lt => (
                    <option key={lt.leave_type_id} value={lt.leave_type_id}>{lt.name} ({lt.code})</option>
                  ))}
                </select>
              </div>
            ) : (
              <>
                {mappingDraft.kind !== 'activity' && (
                  <div className="mb-4">
                    <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Location</label>
                    <select
                      value={mappingDraft.location_id}
                      onChange={(e) => handleDraftLocationChange(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                    >
                      <option value="">— Select a location —</option>
                      {activeLocations.map(l => (
                        <option key={l.location_id} value={l.location_id}>{l.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                {mappingDraft.kind !== 'location' && (
                  <div className="mb-4">
                    <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Activity</label>
                    <select
                      value={mappingDraft.activity_id}
                      onChange={(e) => setMappingDraft(prev => ({ ...prev, activity_id: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                    >
                      <option value="">— Select an activity —</option>
                      {(mappingDraft.kind === 'code' ? draftActivities : activities).map(a => (
                        <option key={a.activity_id} value={a.activity_id}>{a.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                {mappingDraft.kind === 'code' && (
                  <div className="mb-4">
                    <label className="block text-xs font-semibold text-gray-600 uppercase mb-2">Times</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="time"
                        value={mappingDraft.start_time}
                        onChange={(e) => setMappingDraft(prev => ({ ...prev, start_time: e.target.value }))}
                        className="px-2 py-1 border border-gray-300 rounded text-sm"
                      />
                      <span className="text-gray-400">–</span>
                      <input
                        type="time"
                        value={mappingDraft.end_time}
                        onChange={(e) => setMappingDraft(prev => ({ ...prev, end_time: e.target.value }))}
                        className="px-2 py-1 border border-gray-300 rounded text-sm"
                      />
                    </div>
                    <p className="text-xs text-gray-500 mt-1">In a split code like "OT/{mappingDraft.source}", the half's own morning/afternoon times are used instead.</p>
                  </div>
                )}
              </>
            )}

            <div className="flex gap-2">
              <button
                onClick={() => setMappingDraft(null)}
                className="flex-1 px-4 py-2 bg-gray-200 hover:bg-gray-300 text-gray-800 font-medium rounded-lg transition text-sm"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveMapping}
                disabled={savingMapping || !mappingDraftIsComplete(mappingDraft)}
                className="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium rounded-lg transition text-sm flex items-center justify-center gap-2"
              >
                {savingMapping && <Loader size={16} className="animate-spin" />}
                Save &amp; re-check
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Both the staff-creation loop and the actual import loop write one row/
// person at a time via sequential awaited Supabase calls (see
// handleCreateMissingStaff and importRosterWeek's onProgress) — a big
// roster genuinely takes a while, so this exists to show it's moving
// rather than leaving the officer looking at a spinner with no sense of
// whether it's stuck.
function ProgressBar({ current, total, label }) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  return (
    <div className="mt-2">
      <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
        <div className="bg-blue-600 h-2 rounded-full transition-all" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-gray-500 mt-1 text-center">{label || `${current} of ${total}`} ({pct}%)</p>
    </div>
  );
}
