import * as XLSX from 'xlsx';

// ============================================================
// MAREEBA ROSTER EXCEL IMPORT
// ============================================================
//
// A sixth layout (see rosterExcelImport.js's header for why each layout
// gets its own module): Mareeba Hospital's four-weekly roster, confirmed
// 2026-11-24 against "ROSTER - 23rd November 2026 to 19th December 2026"
// and 2026-12-23 against "ROSTER - 21st December 26 to 17th January 27",
// which moved the columns around.
//
//   - Days down, people across. One column is the weekday, the next the
//     day of the month: N and O in November's file, A and B in December's.
//     The importer finds the pair wherever it is; the row above the first
//     day is the header row. The dates run on from the first day row (a
//     row that isn't a day, e.g. "Term 5.2 Commences", is skipped).
//   - The months come from the header above the weekdays ("Nov 26 - Dec
//     26") when it has them, otherwise from the tab's name ("Dec-Jan 27"),
//     checked against the first row's weekday (Monday the 21st is December
//     2026, not 2027). With neither, the nearest month to today whose date
//     falls on that weekday.
//   - From the column after the day numbers, each column is a person
//     ("SMO Toby Hopton", "Dr Jane Citizen (Locum)", "Mel Green - NP",
//     "Registrar\nJane Citizen", "NP (ED)\nMel Green") or one of:
//       a gap to fill ("Second SMO on Ward", "Shifts to be filled",
//         "Critical Shifts to fill", "Critical Shifts", "2nd SMO Shifts",
//         "Second PHO", "jdoc To be confirmed"): empty places, senior in
//         the SMO half, junior after it;
//       a back-up on-call slot ("ED Back up", "Obs Back-up", "Anaest
//         Backup"), each day's cell a first name ("Pip", "Rachel B",
//         "0745 Cass", "Cass (1715-0745)", "Cass until 1800 then Salome");
//         "bypass" and other notes aren't names;
//       "Visiting Surgeon": sessions (Endo, PAC, Dental, Surg Clinic) as
//         cards with nobody booked.
//     The junior half starts at the first "Second PHO" column, or the
//     first Registrar / PHO / RMO / Intern column and any gap columns just
//     before it ("Critical Shifts" after the back-ups in December's file).
//   - Daily counts are left out: columns A-L in November's file (left of
//     the days), and in December's the block on the right ("ED SMO AM",
//     "PHO Night"...): the roster ends at the first column whose day cells
//     are all plain numbers.
//   - The row under the days gives each person's FTE ("0.75", "Casual").
//   - A cell is "<where> <hh:mm-hh:mm>" ("Emergency 12:30-2200", "ED:07:45 -
//     16:15", "L: 1230-2130", "N:2100-0830", "Ward/Ward 0745-1715", "OT ED
//     1700-2200"), leave ("Rec Leave", "LSL", "PDL", "Mat Leave", "Carer's
//     Leave"), "Not Available"/"NA", "OFF" (nothing), or bare hours in a
//     column whose header names the place ("NP (ED)"). "CST 4 hrs" with no
//     times starts at 07:45 like the sheet's timed CST cells ("CST 4 hrs
//     0745-1145", "CST 6hrs 0745-1415": half an hour longer from 5 hours).
//     Anything else (Travel, Sick Leave, Stand Down, notes) comes back
//     unmapped for Map… on the Import tab. Cell colours (overtime, shift
//     change) are left out.
//   - Main shifts go on Mareeba's standard shifts for the grade (confirmed
//     2026-11-24): SMO day 07:45-17:15, SMO ED late 12:30-22:00, PHO day
//     07:45-16:45, PHO late 12:30-21:30, PHO night 21:00-08:30. Admin, CST,
//     part days (under 8 hours), the nurse practitioner and starts more
//     than an hour from the standard shift's ("ED 10:30-20:00", "L
//     1030-2030", decided 2026-12-23) keep their exact hours.
//
// Output matches the other parsers' { rawLabel, days: [{ date, rawShift,
// resolvedShift, onCallDuties }] }, so it flows through importRosterWeek.

export const MAREEBA_SHIFTS = {
  smoDay: { start: '07:45', end: '17:15' },
  smoLate: { start: '12:30', end: '22:00' },
  phoDay: { start: '07:45', end: '16:45' },
  phoLate: { start: '12:30', end: '21:30' },
  phoNight: { start: '21:00', end: '08:30' },
};
export const SMO_ACTIVITY = 'SMO Cover';
export const PHO_ACTIVITY = 'PHO Cover';
export const VISITING_ACTIVITY = 'Visiting Surgeon';
export const BACKUP_LABELS = { ed: 'ED Back-up', obs: 'Obs Back-up', anaes: 'Anaesthetic Back-up' };

const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const FULL_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const TIME_RE =/(\d{1,2})[:.]?(\d{2})\s*-\s*(\d{1,2})[:.]?(\d{2})/;
const NON_CLINICAL = 'Non-clinical';
const CST_START = '07:45';

const text = (v) => (v ?? '').toString().replace(/\s+/g, ' ').trim();
const key = (v) => text(v).toLowerCase();

// Where a cell's first word or two says the day is spent. A leading "OT"
// (overtime) is dropped first: "OT ED 1700-2200" is a shift in ED.
const PLACES = [
  [/^(emergency|ed|l|n)$/, 'Emergency'],
  [/^east$/, 'East Ward'],
  [/^west$/, 'West Ward'],
  [/^ward/, 'Ward'],
  [/^(lg|lotus)/, 'Lotus Glen'],
  [/^gp\/admin/, NON_CLINICAL],
  [/^gp/, 'GP Clinic'],
  [/^mat/, 'Maternity'],
  [/^(theatre|surg theatre|surgical ot|anaesthetics)/, 'Theatre'],
  [/^surg clinic/, 'Surgical Clinic'],
  [/^(g(en)?\.? ?surg|surg)\b/, 'Theatre'],
  [/^(doc )?pac/, 'PAC Clinic'],
  [/^dental/, 'Dental'],
  [/^endo/, 'Theatre'],
  [/^dimbulah/, 'Dimbulah'],
  [/^ost/, 'OST Remote'],
  [/^(admin|non clinical|cst|concilliation|education)/, NON_CLINICAL],
];
export function placeFor(label) {
  const k = key(label).replace(/[:\s]+$/, '').replace(/^ot\s+/, '');
  const hit = PLACES.find(([re]) => re.test(k));
  return hit ? hit[1] : null;
}

const LEAVE = [
  [/^(na\/)?rec leave/, 'AL'],
  [/^lsl/, 'LSL'],
  [/^mat leave/, 'ML'],
  [/^pdl/, 'PDL'],
  [/^carer'?s leave/, 'CL'],
  [/^leave/, 'AL'],
];
const leaveFor = (v) => LEAVE.find(([re]) => re.test(key(v)))?.[1] || null;
const NOT_AVAILABLE_RE = /^(not available|na)$/i;
const OFF_RE = /^off$/i;
const CST_HOURS_RE = /^cst\s*(\d+(?:\.\d+)?)\s*hrs?$/i;

const hhmm = (h, m) => `${h.padStart(2, '0')}:${m}`;
const minutes = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const clock = (mins) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const lengthOf = ({ start, end }) => { let d = minutes(end) - minutes(start); if (d <= 0) d += 24 * 60; return d / 60; };

// The standard shift for a main shift, or the exact hours (non-clinical,
// part days, the nurse practitioner). A start more than an hour from the
// standard shift's ("ED 10:30-20:00", "L 1030-2030") keeps its written
// hours (Ben, 2026-12-23).
const SNAP_WINDOW = 60;
export function standardMareebaHours(section, place, hours, exact) {
  if (exact || place === NON_CLINICAL || lengthOf(hours) < 8) return hours;
  const s = minutes(hours.start);
  const near = (shift) => (Math.abs(minutes(shift.start) - s) <= SNAP_WINDOW ? shift : hours);
  if (section === 'rmo') {
    if (s >= 19 * 60) return near(MAREEBA_SHIFTS.phoNight);
    if (s >= 10 * 60) return near(MAREEBA_SHIFTS.phoLate);
    return near(MAREEBA_SHIFTS.phoDay);
  }
  if (s >= 10 * 60 && place === 'Emergency') return near(MAREEBA_SHIFTS.smoLate);
  return s < 10 * 60 ? near(MAREEBA_SHIFTS.smoDay) : hours;
}

// One cell -> what importRosterWeek reads. defaultPlace: where bare hours
// ("0700-1730") are worked, from the column's header ("NP (ED)").
export function resolveMareebaCell(value, section, exact = false, defaultPlace = null) {
  const v = text(value);
  if (!v) return null;
  const leave = leaveFor(v);
  if (leave) return { leaveCode: leave };
  if (NOT_AVAILABLE_RE.test(v)) return { availability: false };
  if (OFF_RE.test(v)) return null;
  const cst = v.match(CST_HOURS_RE);
  if (cst) {
    const h = Number(cst[1]);
    const span = Math.round((h + (h >= 5 ? 0.5 : 0)) * 60);
    return { segments: [{ location: NON_CLINICAL, activity: 'Admin Time', start: CST_START, end: clock(minutes(CST_START) + span) }] };
  }
  const m = v.match(TIME_RE);
  if (!m) {
    // A place with no hours ("LG/LG"): that grade's standard day there.
    const place = placeFor(v);
    if (place && place !== NON_CLINICAL) {
      const hours = section === 'rmo' ? MAREEBA_SHIFTS.phoDay : MAREEBA_SHIFTS.smoDay;
      return { segments: [{ location: place, activity: section === 'rmo' ? PHO_ACTIVITY : SMO_ACTIVITY, start: hours.start, end: hours.end }] };
    }
    return { unmapped: v };
  }
  const before = v.slice(0, m.index).replace(/[:\s]+$/, '');
  const place = before ? placeFor(before) : defaultPlace;
  if (!place) return { unmapped: before || v };
  const hours = standardMareebaHours(section, place, { start: hhmm(m[1], m[2]), end: hhmm(m[3], m[4]) }, exact);
  const activity = place === NON_CLINICAL ? 'Admin Time' : section === 'rmo' ? PHO_ACTIVITY : SMO_ACTIVITY;
  return { segments: [{ location: place, activity, start: hours.start, end: hours.end }] };
}

// The role words a header can start with, ahead of the name.
const ROLE_PREFIX_RE = /^(?:(?:dr|smo|facem|dms|np|registrar|reg|pho|rmo|opera rmo|ed intern|ward intern|intern|jmo)\.?\s+)+/i;
const JUNIOR_ROLE_RE = /^(?:locum\s+)?(?:registrar|reg|pho|rmo|opera rmo|ed intern|ward intern|intern|jmo)\b/i;

// "SMO Toby Hopton" / "Locum SMO\nJane Citizen (FACEM)" -> { name, locum,
// casual, np, role }. role: 'Registrar', 'PHO', 'RMO', 'Intern' or null.
export function cleanMareebaName(raw) {
  const t = text(raw);
  const locum = /locum/i.test(t);
  const casual = /casual/i.test(t);
  const np = /-\s*np\b/i.test(t) || /^np\b/i.test(t);
  const lead = t.replace(/^locum\s+/i, '');
  const role = /^reg(istrar)?\b/i.test(lead) ? 'Registrar'
    : /^pho\b/i.test(lead) ? 'PHO'
    : /^(opera )?rmo\b/i.test(lead) ? 'RMO'
    : /^(ed |ward )?intern\b/i.test(lead) ? 'Intern'
    : null;
  const name = t
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(locum|tbc)\b/ig, ' ')
    .replace(/-\s*(np|jdoc)\b/ig, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(ROLE_PREFIX_RE, '')
    .trim();
  return { name, locum, casual, np, role };
}

const columnKind = (header) => {
  const k = key(header);
  if (!k) return null;
  if (/ed back.?up/.test(k)) return { kind: 'backup', label: BACKUP_LABELS.ed };
  if (/obs back.?up/.test(k)) return { kind: 'backup', label: BACKUP_LABELS.obs };
  if (/anaest?h?e?t?i?c? ?back.?up/.test(k)) return { kind: 'backup', label: BACKUP_LABELS.anaes };
  if (/visiting surgeon/.test(k)) return { kind: 'visiting' };
  if (/fill|\b(second|2nd) (smo|pho)\b|to be confirmed|supervisor|\bshifts?\b/.test(k)) return { kind: 'gap' };
  return { kind: 'person' };
};

const isWeekday = (v) => /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/.test(key(v));
const weekdayIndex = (v) => WEEKDAYS.indexOf(key(v).slice(0, 3).toUpperCase());
const isDayNumber = (v) => /^\d{1,2}$/.test(text(v)) && Number(text(v)) >= 1 && Number(text(v)) <= 31;

// The weekday column: the one with the most weekday cells that have a day
// number beside them.
function findDayColumns(rows) {
  const counts = new Map();
  rows.slice(0, 120).forEach(row => {
    (row || []).forEach((v, c) => { if (isWeekday(v) && isDayNumber(row[c + 1])) counts.set(c, (counts.get(c) || 0) + 1); });
  });
  let best = -1;
  let bestCount = 0;
  counts.forEach((n, c) => { if (n > bestCount) { best = c; bestCount = n; } });
  return bestCount >= 3 ? { weekdayCol: best, dayCol: best + 1 } : null;
}

// Month and year of the first day row. Header months ("Nov 26 - Dec 26")
// are taken as written; otherwise the tab name's first month ("Dec-Jan
// 27"), in whichever nearby year puts the first day on its weekday;
// otherwise the nearest such month to today.
function firstMonth(headerText, sheetName, firstWeekday, firstDay, today = new Date()) {
  const months = key(headerText).match(/([a-z]{3})\w*\s+(\d{2})/);
  if (months && MONTHS.includes(months[1])) return { month: MONTHS.indexOf(months[1]), year: 2000 + Number(months[2]) };
  const fits = (y, mo) => {
    const d = new Date(y, mo, firstDay);
    return d.getMonth() === mo && (d.getDay() + 6) % 7 === firstWeekday;
  };
  const named = (key(sheetName).match(/[a-z]+/g) || []).map(w => FULL_MONTHS.findIndex(f => w.length >= 3 && f.startsWith(w))).filter(i => i >= 0);
  const yearMatch = key(sheetName).match(/\b(20\d{2}|\d{2})\b/);
  const yearHint = yearMatch ? (yearMatch[1].length === 2 ? 2000 + Number(yearMatch[1]) : Number(yearMatch[1])) : today.getFullYear();
  const nearest = (candidates, ref) => candidates.sort((a, b) => Math.abs(new Date(a.year, a.month, firstDay) - ref) - Math.abs(new Date(b.year, b.month, firstDay) - ref))[0];
  if (named.length) {
    const month = named[0];
    const candidates = [];
    for (let y = yearHint - 2; y <= yearHint + 2; y++) if (fits(y, month)) candidates.push({ month, year: y });
    if (candidates.length) return nearest(candidates, new Date(yearHint, month, firstDay));
  }
  const candidates = [];
  for (let i = -12; i <= 12; i++) {
    const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
    if (fits(d.getFullYear(), d.getMonth())) candidates.push({ month: d.getMonth(), year: d.getFullYear() });
  }
  if (candidates.length) return nearest(candidates, today);
  throw new Error(`Can't tell which month the roster starts in ("${text(headerText) || sheetName}")`);
}

// The sheet's layout: header row, day rows with their dates, FTE row and
// each column's kind.
function readLayout(workbook, sheetName) {
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });
  const cols = findDayColumns(rows);
  if (!cols) throw new Error('No days found: expecting a column of weekdays (MON, TUE...) with the day numbers beside it');
  const { weekdayCol, dayCol } = cols;
  const firstPersonCol = dayCol + 1;
  const dayRow = (r) => isWeekday(rows[r]?.[weekdayCol]) && isDayNumber(rows[r]?.[dayCol]);
  const first = rows.findIndex((_, r) => dayRow(r));
  if (first < 1) throw new Error('No header row above the first day');
  const headerRow = first - 1;
  const header = rows[headerRow] || [];
  const start = firstMonth(header[weekdayCol], sheetName, weekdayIndex(rows[first][weekdayCol]), Number(text(rows[first][dayCol])));
  let { month, year } = start;
  const days = [];
  let last = null;
  for (let r = first; r < rows.length; r++) {
    if (!dayRow(r)) {
      if (days.length && rows.slice(r, r + 3).every((_, i) => !dayRow(r + i))) break;
      continue;
    }
    const d = Number(text(rows[r][dayCol]));
    if (last !== null && d < last) { month += 1; if (month > 11) { month = 0; year += 1; } }
    last = d;
    days.push({ row: r, date: `${String(d).padStart(2, '0')}/${String(month + 1).padStart(2, '0')}/${year}` });
  }
  const lastDayRow = days[days.length - 1].row;
  const fteRow = rows.slice(lastDayRow + 1, lastDayRow + 4).find(r => r.slice(firstPersonCol).some(v => /^(\d*\.?\d+|casual)$/i.test(text(v)))) || [];

  // The roster ends at the first column of plain numbers (daily counts).
  let endCol = header.length;
  for (let c = firstPersonCol; c < header.length; c++) {
    const cells = days.map(d => text(rows[d.row][c])).filter(Boolean);
    if (cells.length && cells.every(v => /^\d+(\.\d+)?$/.test(v))) { endCol = c; break; }
  }

  // The junior half: the first "Second PHO", or the first junior role with
  // the gap columns just before it.
  let juniorFrom = Infinity;
  for (let c = firstPersonCol; c < endCol; c++) {
    if (/second pho/i.test(text(header[c]))) { juniorFrom = c; break; }
    if (columnKind(header[c])?.kind === 'person' && JUNIOR_ROLE_RE.test(text(header[c]))) {
      juniorFrom = c;
      while (juniorFrom - 1 >= firstPersonCol && columnKind(header[juniorFrom - 1])?.kind === 'gap') juniorFrom -= 1;
      break;
    }
  }

  const columns = [];
  for (let c = firstPersonCol; c < endCol; c++) {
    const kind = columnKind(header[c]);
    if (!kind) continue;
    const paren = text(header[c]).match(/\(([^)]*)\)/);
    columns.push({ col: c, header: text(header[c]), section: c >= juniorFrom ? 'rmo' : 'consultant', fte: text(fteRow[c]), defaultPlace: paren ? placeFor(paren[1]) : null, ...kind });
  }
  return { rows, days, columns };
}

export function getMareebaSheets(workbook) {
  return workbook.SheetNames.filter(name => {
    try { readLayout(workbook, name); return true; } catch { return false; }
  });
}

// Picker ranges: the whole sheet, then each week.
export function getMareebaWeekRanges(workbook, sheetName) {
  const { days } = readLayout(workbook, sheetName);
  const ranges = [{ start: days[0].date, end: days[days.length - 1].date, label: `Whole roster (${days[0].date}–${days[days.length - 1].date})`, from: 0, count: days.length }];
  for (let i = 0; i < days.length; i += 7) {
    const week = days.slice(i, i + 7);
    ranges.push({ start: week[0].date, end: week[week.length - 1].date, label: `Week ${i / 7 + 1} (${week[0].date}–${week[week.length - 1].date})`, from: i, count: week.length });
  }
  return ranges;
}

const NICKNAMES = {
  andy: ['andrew'], drew: ['andrew'], pete: ['peter'], nick: ['nicolas', 'nicholas'], cass: ['cassandra'],
  aidy: ['adrian'], ade: ['adrian'], liz: ['elizabeth'], beth: ['elizabeth'], kate: ['katherine', 'catherine'],
  tom: ['thomas'], tim: ['timothy'], sam: ['samuel', 'samantha'], dan: ['daniel'], ben: ['benjamin'],
  mike: ['michael'], chris: ['christopher', 'christine'], jen: ['jennifer'], matt: ['matthew'], rob: ['robert'],
  rach: ['rachel'],
};

// A back-up cell's words, with what isn't a name taken off: "(1715-0745)",
// a leading "0745", "from 1700", "oncall until 1800".
const backupNameText = (part) => text(part)
  .replace(/\([^)]*\)/g, ' ')
  .replace(/^\d{3,4}\s+/, '')
  .replace(/\b(from|until|on ?call)\b.*$/i, '')
  .replace(/\s+/g, ' ')
  .trim();

// The names in a back-up cell: one, or two for "Cass until 1800 then
// Salome". None for a note ("bypass", "Bypass 1700", a date range).
export function backupCellNames(cell) {
  return text(cell).split(/\bthen\b/i)
    .map(backupNameText)
    .filter(n => n && /^[a-z][a-z'-]*( [a-z]\.?)?$/i.test(n) && !/^bypass$/i.test(n));
}

// A back-up cell's name ("Pip", "Rachel B", "Salome from 1700", "(no am
// cover) Andy") -> the full name of the one person it can mean among the
// roster's own people, or null if it could mean more than one (Map… on
// the Import tab then remembers who it is).
export function resolveBackupName(cell, people) {
  const cleaned = backupNameText(cell);
  const [firstRaw, initialRaw] = cleaned.split(' ');
  if (!firstRaw) return null;
  const first = firstRaw.toLowerCase();
  const initial = (initialRaw || '').replace(/\W/g, '').toLowerCase().slice(0, 1);
  const firsts = new Set([first, ...(NICKNAMES[first] || [])]);
  const fits = (exactOnly) => people.filter(p => {
    const [f, ...rest] = p.toLowerCase().split(' ');
    const surname = rest[rest.length - 1] || '';
    return (firsts.has(f) || (!exactOnly && f.startsWith(first))) && (!initial || surname.startsWith(initial));
  });
  // An exact first name (or nickname) first; only then a shortened one.
  const exact = fits(true);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const partial = fits(false);
  return partial.length === 1 ? partial[0] : null;
}

// One sheet, one range (getMareebaWeekRanges index) -> importRosterWeek's
// people: everyone named (every date in the range, so a re-import replaces
// exactly those), plus unnamed gaps and visiting-surgeon sessions.
export function parseMareebaRange(workbook, sheetName, rangeIndex = 0) {
  const { rows, days, columns } = readLayout(workbook, sheetName);
  const range = getMareebaWeekRanges(workbook, sheetName)[rangeIndex] || getMareebaWeekRanges(workbook, sheetName)[0];
  const shown = days.slice(range.from, range.from + range.count);
  const personCols = columns.filter(c => c.kind === 'person');
  const people = new Map();
  const seniorNames = [];

  for (const c of personCols) {
    const { name, np } = cleanMareebaName(c.header);
    if (!name) continue;
    if (c.section === 'consultant') seniorNames.push(name);
    people.set(name, {
      rawLabel: name,
      section: c.section,
      days: shown.map(d => {
        const raw = text(rows[d.row][c.col]);
        return { date: d.date, rawShift: raw, resolvedShift: resolveMareebaCell(raw, c.section, np, c.defaultPlace) };
      }),
    });
  }

  // Back-ups: each day's name goes on that person's day as on call; a
  // name that could be more than one person stays as its own entry, to map.
  for (const c of columns.filter(x => x.kind === 'backup')) {
    shown.forEach((d, i) => {
      for (const name of backupCellNames(rows[d.row][c.col])) {
        // Back-ups are senior: matched among the SMO half.
        const label = resolveBackupName(name, seniorNames) || name;
        if (!people.has(label)) {
          people.set(label, { rawLabel: label, section: 'consultant', days: shown.map(x => ({ date: x.date, rawShift: '', resolvedShift: null })) });
        }
        const day = people.get(label).days[i];
        if (!(day.onCallDuties || []).includes(c.label)) day.onCallDuties = [...(day.onCallDuties || []), c.label];
      }
    });
  }

  // Gaps and visiting sessions: an unnamed entry per column.
  const extras = [];
  for (const c of columns.filter(x => x.kind === 'gap' || x.kind === 'visiting')) {
    const entry = {
      rawLabel: c.header,
      section: c.kind === 'visiting' ? 'visiting' : c.section,
      unnamed: true,
      days: shown.map(d => {
        const raw = text(rows[d.row][c.col]);
        if (!raw) return { date: d.date, rawShift: '', resolvedShift: null };
        if (c.kind === 'visiting') {
          const place = placeFor(raw) || 'Theatre';
          return { date: d.date, rawShift: raw, resolvedShift: { segments: [{ location: place, activity: VISITING_ACTIVITY, ...MAREEBA_SHIFTS.smoDay }] } };
        }
        return { date: d.date, rawShift: raw, resolvedShift: resolveMareebaCell(raw, c.section) };
      }),
    };
    if (entry.days.some(d => d.resolvedShift?.segments)) extras.push(entry);
  }

  return [...people.values(), ...extras];
}

// Everyone named across the sheet, for Check for Missing Staff: [{ rawLabel,
// name, section, rank, fte }]. Locums and casuals are FTE 0. Rank is the
// header's role (Registrar, PHO, RMO, Intern) or NP, else SMO / PHO by
// half; the Import tab falls back to its own pick if the department has
// no such rank.
export function getMareebaStaffRoster(workbook, sheetName) {
  const { columns } = readLayout(workbook, sheetName || workbook.SheetNames[0]);
  return columns.filter(c => c.kind === 'person').map(c => {
    const { name, locum, casual, np, role } = cleanMareebaName(c.header);
    const n = parseFloat(c.fte);
    const fte = locum || casual || /casual/i.test(c.fte) ? 0 : Number.isFinite(n) ? n : 1;
    const rank = np ? 'Nurse Practitioner' : role || (c.section === 'rmo' ? 'PHO' : 'SMO');
    return { rawLabel: name, name, section: c.section, rank, fte };
  }).filter(p => p.name).sort((a, b) => a.name.localeCompare(b.name));
}
