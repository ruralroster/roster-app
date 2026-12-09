import { addDays, daysBetween, leaveCalendarWindow, dayLeaveState, assessLeaveRequest, formatLeaveRange } from './leavePlanning';

const c = (day, approved, pending, max) => ({ day, approved, pending, max_on_leave: max });

describe('dayLeaveState', () => {
  it('no limit: none or some', () => {
    expect(dayLeaveState(c('2027-01-01', 0, 0, null))).toBe('none');
    expect(dayLeaveState(c('2027-01-01', 5, 0, null))).toBe('some');
  });
  it('counts approved and pending together against the max', () => {
    expect(dayLeaveState(c('2027-01-01', 0, 0, 3))).toBe('none');
    expect(dayLeaveState(c('2027-01-01', 1, 0, 3))).toBe('some');
    expect(dayLeaveState(c('2027-01-01', 1, 1, 3))).toBe('last');
    expect(dayLeaveState(c('2027-01-01', 2, 1, 3))).toBe('full');
    expect(dayLeaveState(c('2027-01-01', 4, 0, 3))).toBe('full');
  });
  it('a max of 1 with nobody away is the last place', () => {
    expect(dayLeaveState(c('2027-01-01', 0, 0, 1))).toBe('last');
  });
  it('a max of 0 is always full', () => {
    expect(dayLeaveState(c('2027-01-01', 0, 0, 0))).toBe('full');
  });
});

describe('assessLeaveRequest', () => {
  const counts = [
    c('2027-03-01', 0, 0, 3),
    c('2027-03-02', 2, 0, 3),
    c('2027-03-03', 2, 1, 3),
    c('2027-03-04', 1, 0, 3),
  ];
  it('only looks at the requested days', () => {
    const a = assessLeaveRequest(counts, '2027-03-01', '2027-03-01');
    expect(a).toMatchObject({ showCalendar: false, overLimit: false, hasLimit: true, max: 3 });
  });
  it('shows the calendar at max - 1 without needing a reason', () => {
    const a = assessLeaveRequest(counts, '2027-03-01', '2027-03-02');
    expect(a).toMatchObject({ showCalendar: true, overLimit: false, lastDays: ['2027-03-02'], fullDays: [] });
    expect(a.busiest).toEqual({ day: '2027-03-02', away: 2 });
  });
  it('is over the limit when any day is already full', () => {
    const a = assessLeaveRequest(counts, '2027-03-02', '2027-03-04');
    expect(a).toMatchObject({ showCalendar: true, overLimit: true, fullDays: ['2027-03-03'] });
    expect(a.busiest).toEqual({ day: '2027-03-03', away: 3 });
  });
  it('no limit never shows the calendar', () => {
    const a = assessLeaveRequest([c('2027-03-01', 9, 9, null)], '2027-03-01', '2027-03-01');
    expect(a).toMatchObject({ hasLimit: false, showCalendar: false, overLimit: false });
  });
  it('copes with no counts', () => {
    expect(assessLeaveRequest([], '2027-03-01', '2027-03-02')).toMatchObject({ showCalendar: false, busiest: null });
  });
});

describe('dates', () => {
  it('addDays crosses months and years', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
  it('daysBetween is inclusive', () => {
    expect(daysBetween('2027-03-01', '2027-03-01')).toBe(1);
    expect(daysBetween('2027-03-01', '2027-03-14')).toBe(14);
  });
  it('the calendar window is 3 weeks either side, in whole Mon-Sun weeks', () => {
    // Wed 3 Mar 2027 to Fri 5 Mar 2027
    const { from, to } = leaveCalendarWindow('2027-03-03', '2027-03-05');
    expect(from).toBe('2027-02-08'); // Wed 10 Feb -> Mon 8 Feb
    expect(to).toBe('2027-03-28'); // Fri 26 Mar -> Sun 28 Mar
    expect(new Date(`${from}T00:00:00`).getDay()).toBe(1);
    expect(new Date(`${to}T00:00:00`).getDay()).toBe(0);
  });
  it('formatLeaveRange', () => {
    expect(formatLeaveRange('2027-03-03', '2027-03-03')).toMatch(/3 Mar 2027/);
    expect(formatLeaveRange('2027-03-03', '2027-03-05')).toMatch(/3 Mar.*5 Mar 2027/);
  });
});

describe('officer leave calendar', () => {
  const { buildLeaveCalendar, rankDayStatus, monthGridRange, mondayOf, dateRange } = require('./leavePlanning');
  const leaveTypes = [
    { leave_type_id: 'al', code: 'AL', counts_towards_cap: true },
    { leave_type_id: 'pdl', code: 'PDL', counts_towards_cap: false },
  ];
  const ranks = [
    { rank: 'SMO', max_on_leave: 1, sort_order: 1 },
    { rank: 'Registrar', max_on_leave: 2, sort_order: 2 },
    { rank: 'Intern', max_on_leave: null, sort_order: 3 },
  ];
  const staff = [
    { staff_id: 'a', name: 'Ann', rank: 'Registrar', active: true },
    { staff_id: 'b', name: 'Ben', rank: 'Registrar', active: true },
    { staff_id: 'c', name: 'Cal', rank: 'Registrar', active: true },
    { staff_id: 'd', name: 'Dee', rank: 'SMO', active: true },
    { staff_id: 'x', name: 'Old', rank: 'Registrar', active: false },
    { staff_id: 'o', name: 'Officer', rank: 'Admin', active: true, non_clinical: true },
  ];
  const days = ['2027-03-01', '2027-03-02'];

  it('rankDayStatus: at the max is full, beyond it is over', () => {
    expect(rankDayStatus(1, 2)).toBe('ok');
    expect(rankDayStatus(2, 2)).toBe('full');
    expect(rankDayStatus(3, 2)).toBe('over');
    expect(rankDayStatus(9, null)).toBe('ok');
  });

  it('groups shown staff by rank order, leaving out inactive, non-clinical and empty ranks', () => {
    const { groups } = buildLeaveCalendar({ staff, ranks, leaveTypes, days });
    expect(groups.map(g => g.rank)).toEqual(['SMO', 'Registrar']);
    expect(groups[1].staff.map(s => s.name)).toEqual(['Ann', 'Ben', 'Cal']);
    expect(groups[1].max).toBe(2);
  });

  it('counts approved + pending, once per person, only types that count', () => {
    const leaveDays = [
      { staff_id: 'a', date: '2027-03-01', leave_type_id: 'al' },
      { staff_id: 'b', date: '2027-03-01', leave_type_id: 'pdl' },
      { staff_id: 'x', date: '2027-03-01', leave_type_id: 'al' }, // inactive: ignored
    ];
    const requests = [
      { leave_request_id: 'r1', staff_id: 'a', start_date: '2027-03-01', end_date: '2027-03-02', leave_type_id: 'al', status: 'pending' },
      { leave_request_id: 'r2', staff_id: 'c', start_date: '2027-02-27', end_date: '2027-03-01', leave_type_id: 'al', status: 'pending' },
      { leave_request_id: 'r3', staff_id: 'b', start_date: '2027-03-02', end_date: '2027-03-02', leave_type_id: 'al', status: 'declined' },
    ];
    const { cells, rankDays } = buildLeaveCalendar({ staff, ranks, leaveTypes, days, leaveDays, requests });
    expect(cells.a['2027-03-01']).toEqual({ approved: { leaveTypeId: 'al', code: 'AL' }, pending: { requestId: 'r1', leaveTypeId: 'al', code: 'AL' } });
    expect(cells.b['2027-03-01'].approved.code).toBe('PDL');
    expect(cells.b['2027-03-02']).toBeUndefined();
    expect(cells.x).toBeUndefined();
    // 1 Mar: Ann approved AL (her pending not counted again), Ben PDL doesn't count, Cal pending
    expect(rankDays.Registrar['2027-03-01']).toEqual({ away: 2, approved: 1, pending: 1, max: 2, status: 'full' });
    // 2 Mar: Ann's pending only
    expect(rankDays.Registrar['2027-03-02']).toEqual({ away: 1, approved: 0, pending: 1, max: 2, status: 'ok' });
    expect(rankDays.SMO['2027-03-01'].status).toBe('ok');
  });

  it('month grid covers whole weeks of the month', () => {
    // March 2027: Mon 1 Mar to Wed 31 Mar
    expect(monthGridRange('2027-03-15')).toEqual({ from: '2027-03-01', to: '2027-04-04', month: '2027-03' });
    // Feb 2027 starts on a Monday too, ends Sun 28
    expect(monthGridRange('2027-02-10')).toEqual({ from: '2027-02-01', to: '2027-02-28', month: '2027-02' });
    expect(mondayOf('2027-03-07')).toBe('2027-03-01');
    expect(dateRange('2027-02-27', '2027-03-01')).toEqual(['2027-02-27', '2027-02-28', '2027-03-01']);
  });
});
