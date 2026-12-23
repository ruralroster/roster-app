import * as XLSX from 'xlsx';
import { parseMareebaRange, getMareebaSheets, getMareebaWeekRanges, getMareebaStaffRoster, resolveMareebaCell, cleanMareebaName, resolveBackupName, backupCellNames, BACKUP_LABELS } from './mareebaRosterExcelImport';

// A made-up Mareeba-style roster (invented names): days down, people across.
const W = 24;
const row = (cells) => { const r = Array(W).fill(''); Object.entries(cells).forEach(([c, v]) => { r[XLSX.utils.decode_col(c)] = v; }); return r; };
function workbook() {
  const rows = [
    row({ N: 'Leave Planner' }),
    row({ A: 'ED SMO AM', N: 'Nov 26 - Dec 26', P: 'Ann Nurse - NP', Q: 'SMO Ann Example', R: 'Dr Bob Locumson (Locum)', S: 'Shifts to be filled', T: 'ED Back up', U: 'Visiting Surgeon', V: 'Second PHO', W: 'Dr Cath Junior', X: 'Dr Ann Other' }),
    row({ N: 'MON', O: '30', P: 'ED:07:00 - 17:30', Q: 'Emergency 12:30-2200', R: 'Ward/Ward 0745-1715', S: 'LG/LG 0745-1715', T: 'Ann E', U: 'Endo', W: 'L: 1230-2100', X: 'Rec Leave' }),
    row({ N: 'TUE', O: '1', Q: 'CST 4hrs 0745-1145', R: 'Not Available', T: 'Bypass 1700', V: 'ED:0745-1615', W: 'N:2100-0830', X: 'Travel' }),
    row({ N: 'Term 5.2 Commences' }),
    row({ N: 'WED', O: '2', Q: 'East:07:45-16:15', W: 'East:07:45-16:15' }),
    row({ P: '1', Q: '0.75', R: '', W: '0.5', X: 'Casual' }),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Nov-Dec');
  return wb;
}

describe('Mareeba roster import', () => {
  it('dates the days from the months above, across the month end', () => {
    const r = getMareebaWeekRanges(workbook(), 'Nov-Dec');
    expect([r[0].start, r[0].end]).toEqual(['30/11/2026', '02/12/2026']);
  });

  it('reads people, standard shifts and leave', () => {
    const people = parseMareebaRange(workbook(), 'Nov-Dec', 0);
    const ann = people.find(p => p.rawLabel === 'Ann Example');
    expect(ann.days[0].resolvedShift.segments[0]).toMatchObject({ location: 'Emergency', activity: 'SMO Cover', start: '12:30', end: '22:00' });
    expect(ann.days[1].resolvedShift.segments[0]).toMatchObject({ location: 'Non-clinical', start: '07:45', end: '11:45' });
    expect(ann.days[2].resolvedShift.segments[0]).toMatchObject({ location: 'East Ward', start: '07:45', end: '17:15' });
    expect(ann.days[0].onCallDuties).toEqual([BACKUP_LABELS.ed]);
    const cath = people.find(p => p.rawLabel === 'Cath Junior');
    expect(cath.days[0].resolvedShift.segments[0]).toMatchObject({ activity: 'PHO Cover', start: '12:30', end: '21:30' });
    expect(cath.days[1].resolvedShift.segments[0]).toMatchObject({ start: '21:00', end: '08:30' });
    expect(cath.days[2].resolvedShift.segments[0]).toMatchObject({ location: 'East Ward', start: '07:45', end: '16:45' });
    const np = people.find(p => p.rawLabel === 'Ann Nurse');
    expect(np.days[0].resolvedShift.segments[0]).toMatchObject({ start: '07:00', end: '17:30' }); // the NP keeps her hours
    expect(people.find(p => p.rawLabel === 'Ann Other').days[0].resolvedShift).toEqual({ leaveCode: 'AL' });
    expect(people.find(p => p.rawLabel === 'Bob Locumson').days[1].resolvedShift).toEqual({ availability: false });
  });

  it('makes gaps and visiting sessions unnamed', () => {
    const extras = parseMareebaRange(workbook(), 'Nov-Dec', 0).filter(p => p.unnamed);
    expect(extras.map(e => [e.rawLabel, e.section])).toEqual([['Shifts to be filled', 'consultant'], ['Visiting Surgeon', 'visiting'], ['Second PHO', 'rmo']]);
  });

  it('lists staff with rank and FTE', () => {
    expect(getMareebaStaffRoster(workbook(), 'Nov-Dec').map(p => [p.name, p.rank, p.fte])).toEqual([
      ['Ann Example', 'SMO', 0.75], ['Ann Nurse', 'Nurse Practitioner', 1], ['Ann Other', 'PHO', 0], ['Bob Locumson', 'SMO', 0], ['Cath Junior', 'PHO', 0.5],
    ]);
  });

  it('matches back-up names', () => {
    const people = ['Andrew Mason', 'Rachel Boland', 'Rachel Copson', 'Marian Morrissey'];
    expect(resolveBackupName('Andy', people)).toBe('Andrew Mason');
    expect(resolveBackupName('Rachel B', people)).toBe('Rachel Boland');
    expect(resolveBackupName('Rachel', people)).toBeNull();
    expect(resolveBackupName('Marian from 1700', people)).toBe('Marian Morrissey');
    expect(cleanMareebaName('SMO  Cassandra McKay').name).toBe('Cassandra McKay');
    expect(resolveMareebaCell('Travel', 'consultant')).toEqual({ unmapped: 'Travel' });
  });

  it('reads CST hours with no times, OFF and OT', () => {
    expect(resolveMareebaCell('CST 4 hrs', 'consultant').segments[0]).toMatchObject({ location: 'Non-clinical', activity: 'Admin Time', start: '07:45', end: '11:45' });
    expect(resolveMareebaCell('CST 6hrs', 'consultant').segments[0]).toMatchObject({ start: '07:45', end: '14:15' });
    expect(resolveMareebaCell('OFF', 'consultant')).toBeNull();
    expect(resolveMareebaCell('OT ED\n 1700-2200', 'consultant').segments[0]).toMatchObject({ location: 'Emergency', start: '17:00', end: '22:00' });
    expect(resolveMareebaCell('Pub Hol Stand Down 0745-1615', 'consultant')).toEqual({ unmapped: 'Pub Hol Stand Down' });
  });

  it('keeps written hours for starts more than an hour from the standard shift', () => {
    expect(resolveMareebaCell('ED 10:30-20:00', 'consultant').segments[0]).toMatchObject({ start: '10:30', end: '20:00' });
    expect(resolveMareebaCell('L 1030-2030', 'rmo').segments[0]).toMatchObject({ start: '10:30', end: '20:30' });
    expect(resolveMareebaCell('L 1230-2100', 'rmo').segments[0]).toMatchObject({ start: '12:30', end: '21:30' });
    expect(resolveMareebaCell('GP 0700-17.30', 'consultant').segments[0]).toMatchObject({ start: '07:45', end: '17:15' });
  });

  it('reads back-up cells with times and handovers', () => {
    expect(backupCellNames('0745 Cass (Prox, extra OC)')).toEqual(['Cass']);
    expect(backupCellNames('Cass  (1715-0745)')).toEqual(['Cass']);
    expect(backupCellNames('Cass oncall until 1800 then\nSalome')).toEqual(['Cass', 'Salome']);
    expect(backupCellNames('bypass ')).toEqual([]);
    expect(backupCellNames('Bypass 1700')).toEqual([]);
  });
});

// December 2026's layout (invented names): days in A and B, gaps first,
// role on the header's first line, back-ups, junior gaps, then a block of
// daily counts on the right; no months above the days (the tab name says).
function decemberWorkbook(sheetName = 'Dec-Jan 27') {
  const rows = [
    row({ C: 'Critical Shifts to be filled', D: '2nd SMO Shifts', E: 'NP (ED)\nAnn Nurse', F: 'SMO \nAnn Example', G: 'Locum SMO\nBob Locumson (FACEM)', H: 'ED Back up', I: 'Obs Back-up', J: 'Critical Shifts', K: 'Registrar\nCath Junior', L: 'PHO \nDan Other\n(Casual)', M: 'ED Intern\nEve Intern', O: 'ED SMO AM', P: 'PHO Night' }),
    row({ A: 'MON', B: 21, C: 'ED 0745-1715', D: 'ED 1230-2200', E: '0700-1730', F: 'CST 1.6 hrs', G: 'OT ED\n 1700-2200', H: 'Ann E', I: 'bypass ', K: 'L 1230-2130', L: 'N 2100-0830', M: 'ED 0745-1615', O: 2, P: 1 }),
    row({ A: 'TUE', B: 22, F: 'Rec Leave 0745-1815', G: 'Not Available', H: 'Bob', I: 'Ann E until 1800 then\nBob', J: 'ED 0745-1645', K: 'Sick Leave', O: 1, P: 1 }),
    row({ A: 'WED', B: 23, F: 'LG 0745-1615', O: 1, P: 1 }),
    row({ A: 'FTE', E: 'Green', F: 0.75, K: 1, M: 1 }),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return wb;
}

describe('Mareeba roster import, December 2026 layout', () => {
  it('finds the days in A and B and dates them from the tab name and weekday', () => {
    expect(getMareebaSheets(decemberWorkbook())).toEqual(['Dec-Jan 27']);
    const r = getMareebaWeekRanges(decemberWorkbook(), 'Dec-Jan 27');
    expect([r[0].start, r[0].end]).toEqual(['21/12/2026', '23/12/2026']);
  });

  it('reads people, the NP column place, back-ups and leaves the counts out', () => {
    const people = parseMareebaRange(decemberWorkbook(), 'Dec-Jan 27', 0);
    expect(people.map(p => p.rawLabel)).not.toContain('ED SMO AM');
    const np = people.find(p => p.rawLabel === 'Ann Nurse');
    expect(np.days[0].resolvedShift.segments[0]).toMatchObject({ location: 'Emergency', start: '07:00', end: '17:30' });
    const ann = people.find(p => p.rawLabel === 'Ann Example');
    expect(ann.days[0].resolvedShift.segments[0]).toMatchObject({ location: 'Non-clinical', start: '07:45', end: '09:21' });
    expect(ann.days[1].resolvedShift).toEqual({ leaveCode: 'AL' });
    expect(ann.days[0].onCallDuties).toEqual([BACKUP_LABELS.ed]);
    expect(ann.days[1].onCallDuties).toEqual([BACKUP_LABELS.obs]);
    const bob = people.find(p => p.rawLabel === 'Bob Locumson');
    expect(bob.days[0].resolvedShift.segments[0]).toMatchObject({ location: 'Emergency', start: '17:00', end: '22:00' });
    expect(bob.days[1].onCallDuties).toEqual([BACKUP_LABELS.ed, BACKUP_LABELS.obs]);
    expect(people.find(p => p.rawLabel === 'Cath Junior').days[0].resolvedShift.segments[0]).toMatchObject({ activity: 'PHO Cover' });
    expect(people.find(p => p.rawLabel === 'Cath Junior').days[1].resolvedShift).toEqual({ unmapped: 'Sick Leave' });
    expect(people.some(p => /bypass/i.test(p.rawLabel))).toBe(false);
  });

  it('puts the gap columns in the right half', () => {
    const extras = parseMareebaRange(decemberWorkbook(), 'Dec-Jan 27', 0).filter(p => p.unnamed);
    expect(extras.map(e => [e.rawLabel, e.section])).toEqual([['Critical Shifts to be filled', 'consultant'], ['2nd SMO Shifts', 'consultant'], ['Critical Shifts', 'rmo']]);
  });

  it('lists staff with rank from the header and FTE', () => {
    expect(getMareebaStaffRoster(decemberWorkbook(), 'Dec-Jan 27').map(p => [p.name, p.section, p.rank, p.fte])).toEqual([
      ['Ann Example', 'consultant', 'SMO', 0.75], ['Ann Nurse', 'consultant', 'Nurse Practitioner', 1], ['Bob Locumson', 'consultant', 'SMO', 0],
      ['Cath Junior', 'rmo', 'Registrar', 1], ['Dan Other', 'rmo', 'PHO', 0], ['Eve Intern', 'rmo', 'Intern', 1],
    ]);
  });

  it('checks the tab name\'s year against the weekday', () => {
    // Monday the 21st of December is 2026, whichever year the tab names.
    expect(getMareebaWeekRanges(decemberWorkbook('Dec 2027'), 'Dec 2027')[0].start).toBe('21/12/2026');
  });
});

