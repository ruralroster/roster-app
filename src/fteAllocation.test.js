import { fteAllocation, fteGroupFor, payFortnightsBetween, periodsBetween, unitRange, fteSummary } from './fteAllocation';

const ranks = [
  { rank: 'SMO', requires_supervision: false },
  { rank: 'Registrar', requires_supervision: true },
];
const staff = [
  { staff_id: 'smo1', rank: 'SMO', fte: 1 },
  { staff_id: 'reg1', rank: 'Registrar', fte: 1 },
  { staff_id: 'locSmo', rank: 'SMO', fte: 0 },
  { staff_id: 'locReg', rank: 'Registrar', fte: 0 },
  { staff_id: 'locNoRank', rank: 'Visiting', fte: 0 },
];
const day = (staff_id, date, start = '08:00', end = '19:00', extra = {}) => ({ staff_id, date, shift_id: `${start}-${end}`, on_call: false, leave_code: null, shifts: { start_time: start, end_time: end }, ...extra });
const leave = (staff_id, date, hours) => ({ staff_id, date, shift_id: null, on_call: false, leave_code: 'AL', shifts: null, leave_hours: hours });

// Pay fortnight 7 Dec - 20 Dec 2026 (anchor 8 Jun 2026, every 14 days).
const FROM = '2026-12-07';
const TO = '2026-12-20';

describe('fteGroupFor', () => {
  it('puts unsupervised ranks in SMO, locums with no rank set up too', () => {
    expect(fteGroupFor(staff[0], ranks)).toBe('smo');
    expect(fteGroupFor(staff[1], ranks)).toBe('nonSmo');
    expect(fteGroupFor(staff[3], ranks)).toBe('nonSmo');
    expect(fteGroupFor(staff[4], ranks)).toBe('smo');
    expect(fteGroupFor({ staff_id: 'x', rank: 'Unknown', fte: 1 }, ranks)).toBe('nonSmo');
  });
});

describe('payFortnightsBetween', () => {
  it('splits a period into pay fortnights, clipping the ends', () => {
    const p = payFortnightsBetween('2026-12-10', '2027-01-05');
    expect(p.map(x => [x.from, x.to, x.days, x.partial])).toEqual([
      ['2026-12-10', '2026-12-20', 11, true],
      ['2026-12-21', '2027-01-03', 14, false],
      ['2027-01-04', '2027-01-05', 2, true],
    ]);
  });
});

describe('weeks', () => {
  it('runs Monday to Sunday, two to each pay fortnight', () => {
    expect(unitRange('2026-12-07', 'week')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(unitRange('2026-12-20', 'week')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(unitRange('2026-12-20')).toEqual({ from: '2026-12-07', to: '2026-12-20' });
  });
  it('splits a period into weeks, clipping the ends', () => {
    const p = periodsBetween('2026-12-10', '2026-12-29', 'week');
    expect(p.map(x => [x.from, x.to, x.days, x.partial, x.fortnightFrom])).toEqual([
      ['2026-12-10', '2026-12-13', 4, true, '2026-12-07'],
      ['2026-12-14', '2026-12-20', 7, false, '2026-12-07'],
      ['2026-12-21', '2026-12-27', 7, false, '2026-12-21'],
      ['2026-12-28', '2026-12-29', 2, true, '2026-12-21'],
    ]);
  });
});

describe('fteAllocation', () => {
  const bookings = [
    // 8 x 11 h = 88 h = 1.0 FTE for the SMO
    ...['07', '08', '09', '10', '11', '14', '15', '16'].map(d => day('smo1', `2026-12-${d}`)),
    // 44 h for the registrar, plus 44 h of leave
    ...['07', '08', '09', '10'].map(d => day('reg1', `2026-12-${d}`)),
    ...['14', '15', '16', '17'].map(d => leave('reg1', `2026-12-${d}`, 11)),
    // a locum SMO: 22 h; a locum registrar: 11 h; on call never counts
    day('locSmo', '2026-12-12'), day('locSmo', '2026-12-13'),
    day('locReg', '2026-12-12'),
    day('smo1', '2026-12-12', '17:00', '08:00', { on_call: true }),
  ];
  const visitors = [
    { date: '2026-12-18', role: null, start_time: '08:00', end_time: '19:00' },
    { date: '2026-12-18', role: 'registrar', start_time: '08:00', end_time: '19:00' },
    { date: '2026-12-25', role: null, start_time: '08:00', end_time: '19:00' }, // next fortnight
  ];

  it('splits staff, locum and leave into SMO and non-SMO, leave out of the totals by default', () => {
    const { periods } = fteAllocation({ staff, rankRows: ranks, bookings, visitors, fromStr: FROM, toStr: TO, fullTimeHoursPerWeek: 44 });
    expect(periods).toHaveLength(1);
    const f = periods[0].fte;
    expect(f.smo.staff).toBeCloseTo(1);
    expect(f.smo.locum).toBeCloseTo(33 / 88); // locum SMO 22 h + visitor 11 h
    expect(f.smo.leave).toBeCloseTo(0);
    expect(f.nonSmo.staff).toBeCloseTo(0.5);
    expect(f.nonSmo.locum).toBeCloseTo(22 / 88); // locum registrar + registrar visitor
    expect(f.nonSmo.leave).toBeCloseTo(0.5);
    expect(f.smo.total).toBeCloseTo(1 + 33 / 88);
    expect(f.nonSmo.total).toBeCloseTo(0.5 + 22 / 88);
    expect(f.all.total).toBeCloseTo(f.smo.total + f.nonSmo.total);
    expect(periods[0].onStaff).toEqual({ smo: 1, nonSmo: 1, all: 2 });
  });

  it('adds leave into the totals when asked', () => {
    const { periods } = fteAllocation({ staff, rankRows: ranks, bookings, visitors, fromStr: FROM, toStr: TO, includeLeave: true, fullTimeHoursPerWeek: 44 });
    expect(periods[0].fte.nonSmo.total).toBeCloseTo(1 + 22 / 88);
  });

  it('works a part fortnight out over its own days, and averages the whole period', () => {
    const { periods, total } = fteAllocation({ staff, rankRows: ranks, bookings, visitors, fromStr: '2026-12-14', toStr: '2026-12-27', fullTimeHoursPerWeek: 44 });
    expect(periods.map(p => p.days)).toEqual([7, 7]);
    // SMO staff: 3 x 11 h in 14-20 Dec = 33 h over a 44 h week
    expect(periods[0].fte.smo.staff).toBeCloseTo(33 / 44);
    expect(periods[1].fte.smo.locum).toBeCloseTo(11 / 44);
    expect(total.days).toBe(14);
    expect(total.fte.smo.staff).toBeCloseTo(33 / 88);
  });

  it('splits by week when asked, and the two weeks average to the fortnight', () => {
    const args = { staff, rankRows: ranks, bookings, visitors, fromStr: FROM, toStr: TO, includeLeave: true, fullTimeHoursPerWeek: 44 };
    const fortnight = fteAllocation(args);
    const weekly = fteAllocation({ ...args, unit: 'week' });
    expect(weekly.periods.map(p => [p.from, p.to, p.partial])).toEqual([['2026-12-07', '2026-12-13', false], ['2026-12-14', '2026-12-20', false]]);
    // SMO staff: 5 x 11 h in week 1 of a 44 h week; 3 x 11 h in week 2
    expect(weekly.periods[0].fte.smo.staff).toBeCloseTo(55 / 44);
    expect(weekly.periods[1].fte.smo.staff).toBeCloseTo(33 / 44);
    for (const g of ['smo', 'nonSmo']) {
      const avg = (weekly.periods[0].fte[g].total + weekly.periods[1].fte[g].total) / 2;
      expect(avg).toBeCloseTo(fortnight.periods[0].fte[g].total);
    }
    expect(weekly.total.fte.all.total).toBeCloseTo(fortnight.total.fte.all.total);
    expect(fteSummary(weekly)[0].text).toContain('(2 weeks)');
    expect(fteSummary(weekly)[0].text).toContain('Lowest week:');
  });

  it('writes a summary per group', () => {
    const result = fteAllocation({ staff, rankRows: ranks, bookings, visitors, fromStr: FROM, toStr: TO, fullTimeHoursPerWeek: 44 });
    const s = fteSummary(result);
    expect(s.map(x => x.key)).toEqual(['smo', 'nonSmo']);
    expect(s[1].text).toContain('0.8 FTE rostered');
    expect(s[1].text).toContain('0.5 on leave, not in the total');
  });
});
