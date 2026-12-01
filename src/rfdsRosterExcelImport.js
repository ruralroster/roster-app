import * as XLSX from 'xlsx';

// ============================================================
// RFDS ROSTER EXCEL IMPORT
// ============================================================
//
// The RFDS master spreadsheet covers all bases in one sheet ("Roster").
// This parser reads one base at a time, determined by the department name
// (e.g. "Cairns" from "Cairns Aeromedical"). When you're in Cairns
// Aeromedical and import the file, it finds the Cairns section; when
// you're in Charleville Aeromedical, it finds Charleville.
//
// Sheet layout:
//   Row 1:   "", "", "Week 49\n30/11/2026", <date>, <date>, ...
//   Col A:   base name when a new base starts (Brisbane, Cairns, etc.)
//   Col B:   role-group header (Pilot, Nursing, Medical Officers, DTOs)
//             OR person name (e.g. "Beath (200), Mike")
//   Col C+:  one column per day, holding a duty code or "away" code
//
// Some people have a second overflow row immediately below (empty col A
// and B) holding extra duties on the same days (e.g. a training block
// on top of a shift).
//
// "Away" codes mean the person is at another base that day — no shift
// is created for this base. The base's own duty codes (D1, N, D2, etc.)
// and leave codes are imported.
//
// Role groups → Rstar locations:
//   Pilot / Flying (P) → "Pilots"
//   Nursing / Nurse    → "Nursing"
//   Medical Officers   → "Medical Officers"
//   Telehealth         → "Telehealth"
//   DTOs               → "DTOs"
//
// Output per person: { rawLabel, section, days: [{ date 'DD/MM/YYYY',
// rawShift, resolvedShift: { segments | leaveCode | availability | null } }] }
// matching the standard importRosterWeek contract.

// ── Stream classification ─────────────────────────────────────────────────
// Used to pre-sort Medical Officers in Check for Missing Staff so only the
// right doctors are offered for each department.
// THD/THN/THD2/THHS/THDA/THDP are RFDS telehealth shifts — they count as
// aeromedical, not PHC, so an MO doing mostly telehealth duty (like Joshua
// Lightfoot) is correctly pre-ticked for the Aeromedical dept.
export const AERO_SHIFT_CODES = new Set(['D1','N','D2','SBYD','SBYN','NGT','UNCX','DMD','DMN','DTD','DTN','THD','THN','THD2','THHS','THDA','THDP']);
export const PHC_SHIFT_CODES  = new Set(['TPHC','PHC','PHCM','QE','QEJ','QL','OCCE','RSQ','NP']);

// Maps (section, rawShift) → duty type key for Cairns Aeromedical.
// D1 crew are the duty team; N crew take over at night.
// D2, SBYD, SBYN don't hold a duty slot.
export function rfdsDutyKey(section, rawShift) {
  const shift = (rawShift || '').replace(/^\*/, '').trim();
  // Telehealth codes appear in Medical Officers section (not a separate
  // Telehealth section), so match by code regardless of section.
  if (shift === 'THD' || shift === 'THD2') return 'day_telehealth';
  if (shift === 'THN')                     return 'night_telehealth';
  if (shift === 'D1') {
    if (section === 'Medical Officers') return 'day_mo';
    if (section === 'Nursing')          return 'day_nurse';
    if (section === 'Pilots')           return 'day_pilot';
  }
  if (shift === 'N') {
    if (section === 'Medical Officers') return 'night_mo';
    if (section === 'Nursing')          return 'night_nurse';
    if (section === 'Pilots')           return 'night_pilot';
  }
  return null;
}

// 'aero' | 'phc' | 'both' | 'other' (leave/away only)
export function classifyDoctor(dayCodes) {
  const hasAero = dayCodes.some(c => AERO_SHIFT_CODES.has(c));
  const hasPHC  = dayCodes.some(c => PHC_SHIFT_CODES.has(c));
  if (hasAero && hasPHC) return 'both';
  if (hasAero) return 'aero';
  if (hasPHC)  return 'phc';
  return 'other';
}

// ── "Away at another base" codes ─────────────────────────────────────────
// These fill a person's row on days they're at a different base. Skip them.
const AWAY_CODES = new Set([
  'CS', 'CS-P',           // Cairns
  'TL',                   // Townsville
  'MA', 'MA-P',           // Mount Isa
  'CV',                   // Charleville
  'BN',                   // Brisbane
  'BD', 'BDA',            // Bundaberg / Bundaberg Academy
  'RK',                   // Rockhampton
  'RM',                   // Roma
  'MCY',                  // Maroochydore
  'FSP',                  // Flight Standards
  'NSP',                  // Network Support
  'YWA',                  // Yowah
  'WFH',                  // Work from home
  'WCM',                  // Unknown base (treat as away)
  'YKA', 'YKST',          // Likely Yeppoon / other
  'WDHO', 'WDH',          // Unknown
  'W1C7', 'W2C9', 'W3C1', 'W2C4', 'W2C5', 'W2C7', 'W3C3',
  'W3C5', 'W1C1', 'W4C1', 'W2C1', 'W3C7', 'W4C5', 'W1C5', // Cyclic codes
]);

// ── Shift codes → Rstar shift names ──────────────────────────────────────
const SHIFT_MAP = {
  D1:   { shift: 'Day Shift',     start: '06:00', end: '18:00' },
  N:    { shift: 'Night Shift',   start: '18:00', end: '06:00' },
  D2:   { shift: 'Day 2 Shift',   start: '09:00', end: '21:00' },
  SBYD: { shift: 'Standby Day',   start: '06:00', end: '18:00' },
  SBYN: { shift: 'Standby Night', start: '18:00', end: '06:00' },
  // Less common aeromedical codes
  DMD:  { shift: 'Day Shift',     start: '05:00', end: '17:00' },
  DMN:  { shift: 'Night Shift',   start: '17:00', end: '05:00' },
  DTD:  { shift: 'Day Shift',     start: '05:00', end: '17:00' },
  DTN:  { shift: 'Night Shift',   start: '17:00', end: '05:00' },
  NP:   { shift: 'Day Shift',     start: '06:00', end: '18:00' },
  PHC:  { shift: 'Day Shift',     start: '06:30', end: '17:30' },
  THD:  { shift: 'Day Shift',     start: '06:00', end: '18:00' },
  THD2: { shift: 'Day 2 Shift',   start: '06:00', end: '18:00' },
  THN:  { shift: 'Night Shift',   start: '18:00', end: '06:00' },
  QE:   { shift: 'Day Shift',     start: '07:00', end: '15:30' },
  QEJ:  { shift: 'Day Shift',     start: '09:30', end: '18:00' },
  QL:   { shift: 'Night Shift',   start: '14:30', end: '23:00' },
  OCCE: { shift: 'Day Shift',     start: '05:00', end: '15:00' },
};

// ── Leave codes ───────────────────────────────────────────────────────────
const LEAVE_CODES = new Set([
  'ANN', 'LSL', 'PERS', 'CARE', 'PARP', 'PARU', 'PERU', 'STDY', 'LWOP',
  'TILT', 'TLMT', 'PHOL', 'RD', 'OFFR', 'OFF', 'RDO', 'OFL', 'TVLF',
  'TVLH', 'UAVL', 'ADMN', 'TRNG', 'OR', 'MGT', 'NGT', 'GREY', 'ADH',
  'MGTH', 'ARDO', 'TPHC', 'CSD', 'NCSD', 'CUIO', 'CURO', 'CUSC', 'HOC',
  'MEO', 'NEO', 'FD', 'FRRY', 'RRMB', 'USTG', 'UNCX', 'RPC', 'IPC',
  'DMDT', 'DMNT', 'DTPC', 'D1S', 'D2S', 'ULT', 'CYC4', 'IM', 'PROJ',
  '1/2A', '1/2C', 'A-C', 'N-ML', 'THHS', 'THDA', 'THDP',
  // Clinic visits (RFDS outreach — leave the person off this base's roster)
  'BDV', 'BIE', 'BKT', 'BOU', 'C', 'CCC', 'CCGO', 'CCOE', 'CCRY', 'CEIN',
  'CFSA', 'CGNV', 'CGTN', 'CKOW', 'CLHR', 'CMSP', 'CMT', 'CMW', 'CO',
  'CPMP', 'CPND', 'CRVW', 'CWHS', 'DAJ', 'DAY', 'EUO', 'EUYW', 'GDS',
  'JDAO', 'JDA', 'MTI', 'NITE', 'OCCE', 'PHC', 'PHCM', 'RSQ', 'STO',
  'TGM', 'TH', 'AHP', 'CMT', 'XSCK', 'XSQA', 'XSGS',
]);

// ── Role-group → Rstar location ───────────────────────────────────────────
function roleToLocation(roleHeader) {
  const h = roleHeader.toLowerCase();
  if (/pilot|flying|^p$/.test(h)) return 'Pilots';
  if (/nurs/.test(h)) return 'Nursing';
  if (/medical|^mo$|doctor/.test(h)) return 'Medical Officers';
  if (/telehealth/.test(h)) return 'Telehealth';
  if (/dto/.test(h)) return 'DTOs';
  return null; // unknown group — still import, location will be mapped later
}

// ── Date parsing ──────────────────────────────────────────────────────────
// Row 1 col C+ has "Week 49\n30/11/2026" or just "1/12/2026" etc.
// IMPORTANT: strip whitespace AFTER splitting on newline, not before.
// "Week 01\n4/01/2027" stripped of all whitespace becomes "Week014/01/2027",
// and the regex then greedily matches "14/01/2027" (using the "1" from "01")
// instead of the correct "04/01/2027". Splitting on the newline first avoids
// the digit-merge.
function parseHeaderDate(val) {
  if (!val) return null;
  const s = String(val);
  // If the cell has a newline (week header), the date is on the last line.
  const datePart = s.includes('\n') ? s.split('\n').pop().trim() : s.trim();
  const m = datePart.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  return `${m[1].padStart(2,'0')}/${m[2].padStart(2,'0')}/${m[3]}`;
}

// ── Code + section → aircraft/telehealth segment ─────────────────────────
// Maps a duty code (e.g. 'D1') and spreadsheet section ('Pilots', 'Nursing',
// 'Medical Officers') to the aircraft or telehealth location where the person
// actually works, plus their activity type (role). Returns null for codes
// handled by LEAVE_CODES / AWAY_CODES / PHC_SHIFT_CODES.
function rfdsSegment(code, section) {
  const ROLE = {
    'Pilots':           'Pilot',
    'Nursing':          'Flight Nurse',
    'Medical Officers': 'Medical Officer',
    'Telehealth':       'Telehealth MO',
  };

  // Telehealth codes — map to Telehealth location regardless of section,
  // because telehealth MOs appear in the Medical Officers section in the sheet.
  if (code === 'THD' || code === 'THD2') return { location: 'Telehealth Day',   activity: 'Telehealth MO', start: '06:00', end: '18:00' };
  if (code === 'THN')                    return { location: 'Telehealth Night',  activity: 'Telehealth MO', start: '18:00', end: '06:00' };

  const role = ROLE[section];
  if (!role) return null;

  // All crew for the same aircraft share one card (job: location name).
  // The staff member's rank (Pilot / Flight Nurse / Medical Officer) shows
  // their role in the day view without needing separate per-role job cards.
  if (code === 'D1')           return { location: 'Day 1 Aircraft', activity: 'Aeromedical Crew', job: 'Day 1 Aircraft', start: '06:00', end: '18:00' };
  if (code === 'D2')           return { location: 'Day 2 Aircraft', activity: 'Aeromedical Crew', job: 'Day 2 Aircraft', start: '09:00', end: '21:00' };
  if (code === 'N')            return { location: 'Night Aircraft',  activity: 'Aeromedical Crew', job: 'Night Aircraft',  start: '18:00', end: '06:00' };
  if (code === 'DMD' || code === 'DTD') return { location: 'Day 1 Aircraft', activity: 'Aeromedical Crew', job: 'Day 1 Aircraft', start: '05:00', end: '17:00' };
  if (code === 'DMN' || code === 'DTN') return { location: 'Night Aircraft',  activity: 'Aeromedical Crew', job: 'Night Aircraft',  start: '17:00', end: '05:00' };
  if (code === 'SBYD')         return { location: 'Admin',          activity: 'Admin', start: '06:00', end: '18:00' };
  if (code === 'SBYN')         return { location: 'Admin',          activity: 'Admin', start: '18:00', end: '06:00' };

  return null;
}

// ── Code → resolvedShift ──────────────────────────────────────────────────
function resolveCode(code, section) {
  const c = (code || '').trim().replace(/^\*/, '').trim();
  if (!c || c === '-') return null;
  if (AWAY_CODES.has(c)) return null;

  const seg = rfdsSegment(c, section);
  if (seg) return { segments: [seg] };

  if (PHC_SHIFT_CODES.has(c)) return { leaveCode: c };
  if (LEAVE_CODES.has(c)) return { leaveCode: c };
  return { unmapped: c };
}

// ── Main export ───────────────────────────────────────────────────────────

/**
 * Parse the RFDS master roster for one base.
 *
 * @param {ArrayBuffer} buffer   - The .xlsx file contents
 * @param {string}      baseName - The base to extract, e.g. "Cairns"
 *                                 (matched case-insensitively against col A)
 * @returns {{ people: Array, dates: string[] }}
 *   people: standard importRosterWeek entries
 *   dates:  all date strings in the file ('DD/MM/YYYY')
 */
export function parseRfdsRoster(buffer, baseName) {
  const wb = XLSX.read(buffer, { type: 'array' });
  const ws = wb.Sheets['Roster'] || wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });

  if (!rows.length) throw new Error('Empty spreadsheet');

  // Row 0 (index 0): date headers starting at col 2
  const headerRow = rows[0];
  const dates = headerRow.slice(2).map(parseHeaderDate);

  const baseNorm = baseName.toLowerCase().replace(/\s+aeromedical.*/, '').trim();
  const people = [];
  let inBase = false;
  let currentLocation = null;
  let prevEntry = null; // for overflow rows

  for (let ri = 1; ri < rows.length; ri++) {
    const row = rows[ri];
    const colA = String(row[0] || '').trim();
    const colB = String(row[1] || '').trim();

    // Col A: base header — exact match only, so "Cairns Primary Health Care"
    // doesn't get pulled in when importing "Cairns" Aeromedical.
    if (colA) {
      inBase = colA.toLowerCase() === baseNorm;
      if (!inBase) { prevEntry = null; continue; }
      currentLocation = null;
      prevEntry = null;
      continue;
    }
    if (!inBase) continue;

    // Col B empty, col A empty: overflow row for the previous person
    if (!colB) {
      if (prevEntry) {
        // Merge extra codes into the previous entry's days
        row.slice(2).forEach((cell, ci) => {
          const c = String(cell).trim();
          if (!c || AWAY_CODES.has(c)) return;
          const date = dates[ci];
          if (!date) return;
          const existing = prevEntry.days.find(d => d.date === date);
          if (!existing) return;
          const overflow = resolveCode(c, currentLocation || 'Medical Officers');
          if (!overflow) return;
          if (!existing.resolvedShift) {
            // No primary code — use this code as the shift
            existing.rawShift = c;
            existing.resolvedShift = overflow;
          } else if (overflow.segments) {
            // Primary is leave (e.g. ADH) but overflow is a shift (e.g. THN) —
            // merge the segments in so both are recorded (leave day + night shift).
            if (!existing.resolvedShift.segments) existing.resolvedShift.segments = [];
            existing.resolvedShift.segments.push(...overflow.segments);
          }
        });
      }
      continue;
    }

    // Col B is a role-group header (no codes on this row, or only totals)
    const potentialLocation = roleToLocation(colB);
    const hasAnyCodes = row.slice(2).some(v => String(v).trim().length > 0);
    if (potentialLocation && !hasAnyCodes) {
      currentLocation = potentialLocation;
      prevEntry = null;
      continue;
    }
    // Also treat as a role header if it matches but HAS codes (e.g. some sheets
    // have a header row with sample data) — be conservative: only switch if
    // the first code-looking cell is not a person name
    if (potentialLocation && colB === colB.replace(/[,()]/, '')) {
      currentLocation = potentialLocation;
      // Fall through: might be a person row too, but unlikely for pure headers
      if (!hasAnyCodes) continue;
    }

    // Skip totals rows
    if (/^totals?$/i.test(colB)) { prevEntry = null; continue; }

    // Person row
    const location = currentLocation || 'Medical Officers';
    const days = dates.map((date, ci) => {
      if (!date) return null;
      const raw = String(row[2 + ci] || '').trim();
      return { date, rawShift: raw, resolvedShift: resolveCode(raw, location) };
    }).filter(Boolean);

    // Normalise "Surname, Firstname" → "Firstname Surname" so the rawLabel
    // matches staff names created by getRfdsAllPeople (first-last format).
    const rawNorm = (() => {
      const r = colB.replace(/^\*\s*/, '');
      const ci = r.indexOf(',');
      if (ci === -1) return r.trim();
      const surname = r.slice(0, ci).replace(/\s*\(.*?\)\s*/g, '').trim();
      const given = r.slice(ci + 1).trim().split(/\s+/)[0];
      return given ? `${given} ${surname}` : surname;
    })();
    const entry = { rawLabel: rawNorm, section: location, days };
    people.push(entry);
    prevEntry = entry;
  }

  return { people, dates: dates.filter(Boolean) };
}

/**
 * Everyone named in the base's section, for "Check for Missing Staff".
 * Returns [{ rawLabel, name, section, rank }].
 */
/**
 * Everyone named in the base's section, for "Check for Missing Staff".
 * Returns [{ rawLabel, name, section, rank, fte, stream }].
 *
 * stream: 'aero' | 'phc' | 'both' | 'other'
 *   Medical Officers are classified by their actual shift codes so the
 *   import tab can pre-tick the right ones for each RFDS department and
 *   flag PHC-only doctors for Cairns PHC instead.
 *
 * nurseRank: the rank name to use for the Nursing section. Pass
 *   'Flight Nurse' for Aeromedical, 'PHC Nurse' for PHC.
 */
export function getRfdsAllPeople(buffer, baseName, { nurseRank = 'Flight Nurse' } = {}) {
  const { people } = parseRfdsRoster(buffer, baseName);
  return people.map(p => {
    // Strip leading * and aircraft notes, e.g. "* Beath (200), Mike" → "Mike Beath"
    const raw = p.rawLabel.replace(/^\*\s*/, '');
    const commaIdx = raw.indexOf(',');
    let name = raw;
    if (commaIdx > -1) {
      const before = raw.slice(0, commaIdx).replace(/\s*\(.*?\)\s*/g, '').trim();
      const after = raw.slice(commaIdx + 1).trim().split(/\s+/)[0];
      name = after ? `${after} ${before}` : before;
    }
    const rank = {
      'Pilots': 'Pilot',
      'Nursing': nurseRank,
      'Medical Officers': 'Medical Officer',
      'Telehealth': 'Telehealth MO',
      'DTOs': 'DTO',
    }[p.section] || 'Medical Officer';

    // Classify MOs by their actual codes so the import tab can pre-sort them.
    // Include overflow segment locations (e.g. THN on a day whose main row is ADH)
    // so that telehealth-night-only MOs are classified as 'aero', not 'other'.
    const segmentCodes = p.days.flatMap(d =>
      (d.resolvedShift?.segments || []).map(s =>
        s.location === 'Telehealth Night' ? 'THN'
        : s.location === 'Telehealth Day' ? 'THD'
        : s.location?.includes('Aircraft') ? 'D1'
        : null
      ).filter(Boolean)
    );
    const dayCodes = [...p.days.map(d => d.rawShift).filter(Boolean), ...segmentCodes];
    const stream = p.section === 'Medical Officers' ? classifyDoctor(dayCodes) : 'aero';

    return { rawLabel: p.rawLabel, name, section: p.section, rank, fte: 1.0, stream };
  });
}
