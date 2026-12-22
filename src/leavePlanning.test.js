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
    expect(rankDays.Registrar['2027-03-01']).toEqual({ away: 2, approved: 1, pending: 1, max: 2, hardMax: null, status: 'full' });
    // 2 Mar: Ann's pending only
    expect(rankDays.Registrar['2027-03-02']).toEqual({ away: 1, approved: 0, pending: 1, max: 2, hardMax: null, status: 'ok' });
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

describe('hard and soft limits (2026-12-13)', () => {
  const {
    leaveGroupForRank, mergeLimitCounts, isHardLimitError, rankDayStatus, buildLeaveCalendar, parseLimitPair, limitSummary, worstRankDayStatus,
  } = require('./leavePlanning');
  const row = (day, scope, label, approved, pending, soft, hard) => ({ day, scope, label, approved, pending, soft_max: soft, hard_max: hard });
  const h = (day, approved, pending, soft, hard) => ({ day, approved, pending, max_on_leave: soft, hard_max: hard });

  it('seniority group: set on the rank, or automatic from supervision', () => {
    expect(leaveGroupForRank({ requires_supervision: false })).toBe('senior');
    expect(leaveGroupForRank({ requires_supervision: true })).toBe('junior');
    expect(leaveGroupForRank({ requires_supervision: true, leave_group: 'senior' })).toBe('senior');
    expect(leaveGroupForRank({ requires_supervision: false, leave_group: 'junior' })).toBe('junior');
    expect(leaveGroupForRank(null)).toBeNull();
  });

  it('a hard limit blocks on approved leave only; waiting requests never block', () => {
    expect(dayLeaveState(h('d', 2, 0, null, 2))).toBe('blocked');
    expect(dayLeaveState(h('d', 1, 5, null, 2))).toBe('full'); // waiting ones warn, don't block
    expect(dayLeaveState(h('d', 1, 0, null, 2))).toBe('last');
    expect(dayLeaveState(h('d', 0, 0, 0, 0))).toBe('blocked');
  });

  it('soft below hard: warn first, then block', () => {
    expect(dayLeaveState(h('d', 0, 1, 2, 3))).toBe('last');
    expect(dayLeaveState(h('d', 2, 0, 2, 3))).toBe('full');
    expect(dayLeaveState(h('d', 3, 0, 2, 3))).toBe('blocked');
  });

  it('mergeLimitCounts keeps the tightest of rank and seniority group each day', () => {
    const merged = mergeLimitCounts([
      row('2027-01-04', 'rank', 'Registrar', 1, 0, 3, null),
      row('2027-01-04', 'group', 'junior', 4, 0, null, 4),
      row('2027-01-05', 'rank', 'Registrar', 1, 0, 2, null),
      row('2027-01-05', 'group', 'junior', 1, 0, 5, null),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ day: '2027-01-04', state: 'blocked', who: 'junior staff', hard_max: 4 });
    expect(merged[0].limits).toHaveLength(2);
    expect(merged[1]).toMatchObject({ day: '2027-01-05', state: 'last', who: 'Registrars', max_on_leave: 2 });
  });

  it('assessLeaveRequest: blocked days make it blocked and over the limit', () => {
    const merged = mergeLimitCounts([
      row('2027-01-04', 'rank', 'SMO', 0, 0, 1, null),
      row('2027-01-04', 'group', 'senior', 2, 0, 1, 2),
      row('2027-01-05', 'rank', 'SMO', 0, 0, 1, null),
      row('2027-01-05', 'group', 'senior', 0, 0, 1, 2),
    ]);
    const a = assessLeaveRequest(merged, '2027-01-04', '2027-01-05');
    expect(a).toMatchObject({ blocked: true, overLimit: true, blockedDays: ['2027-01-04'], showCalendar: true, hasLimit: true });
    expect(a.worst).toMatchObject({ who: 'senior staff', hard_max: 2 });
    const b = assessLeaveRequest(merged, '2027-01-05', '2027-01-05');
    expect(b).toMatchObject({ blocked: false, lastDays: ['2027-01-05'] });
  });

  it('old leave_counts rows still assess the same (no hard limit)', () => {
    const a = assessLeaveRequest([{ day: '2027-03-01', approved: 3, pending: 0, max_on_leave: 3 }], '2027-03-01', '2027-03-01');
    expect(a).toMatchObject({ blocked: false, overLimit: true, fullDays: ['2027-03-01'], hardMax: null });
  });

  it('isHardLimitError', () => {
    expect(isHardLimitError({ hint: 'leave_hard_limit', message: 'x' })).toBe(true);
    expect(isHardLimitError({ message: 'Over the hard limit: senior staff' })).toBe(true);
    expect(isHardLimitError({ message: 'permission denied' })).toBe(false);
    expect(isHardLimitError(null)).toBe(false);
  });

  it('rankDayStatus with a hard limit counts approved only for it', () => {
    expect(rankDayStatus(3, 1, 1, 2)).toBe('over'); // 1 approved + 2 waiting, soft 1
    expect(rankDayStatus(2, 1, 2, 2)).toBe('hard');
    expect(rankDayStatus(3, 1, 3, 2)).toBe('breach');
    expect(rankDayStatus(2, null, 1, 2)).toBe('full'); // hard stands in for soft
    expect(rankDayStatus(2, 2)).toBe('full'); // old two-argument use unchanged
    expect(worstRankDayStatus(['ok', 'hard', 'full'])).toBe('hard');
  });

  it('officer calendar adds senior and junior rows with their limits', () => {
    const leaveTypes = [{ leave_type_id: 'al', code: 'AL', counts_towards_cap: true }];
    const ranks = [
      { rank: 'SMO', requires_supervision: false, max_on_leave: null, hard_max_on_leave: 2, sort_order: 0 },
      { rank: 'AT', requires_supervision: true, leave_group: 'senior', sort_order: 1 },
      { rank: 'Registrar', requires_supervision: true, max_on_leave: 2, sort_order: 2 },
    ];
    const staff = [
      { staff_id: 's1', name: 'S1', rank: 'SMO' }, { staff_id: 's2', name: 'S2', rank: 'SMO' },
      { staff_id: 'a1', name: 'A1', rank: 'AT' }, { staff_id: 'r1', name: 'R1', rank: 'Registrar' },
    ];
    const leaveDays = [
      { staff_id: 's1', date: '2027-01-04', leave_type_id: 'al' },
      { staff_id: 'a1', date: '2027-01-04', leave_type_id: 'al' },
    ];
    const requests = [{ leave_request_id: 'q', staff_id: 's2', start_date: '2027-01-04', end_date: '2027-01-04', leave_type_id: 'al', status: 'pending' }];
    const groupLimits = [{ leave_group: 'senior', soft_max: 1, hard_max: 2 }];
    const cal = buildLeaveCalendar({ staff, ranks, leaveTypes, leaveDays, requests, groupLimits, days: ['2027-01-04'] });
    expect(cal.seniority.map(s => [s.group, s.staffCount, s.max, s.hardMax])).toEqual([['senior', 3, 1, 2], ['junior', 1, null, null]]);
    expect(cal.groupDays.senior['2027-01-04']).toMatchObject({ approved: 2, pending: 1, away: 3, status: 'hard' });
    expect(cal.rankDays.SMO['2027-01-04']).toMatchObject({ approved: 1, pending: 1, hardMax: 2, status: 'full' });
    expect(cal.groups.find(g => g.rank === 'AT').leaveGroup).toBe('senior');
  });

  it('parseLimitPair', () => {
    expect(parseLimitPair('', '')).toEqual({ soft: null, hard: null });
    expect(parseLimitPair('2', '3')).toEqual({ soft: 2, hard: 3 });
    expect(parseLimitPair(' 0 ', '')).toEqual({ soft: 0, hard: null });
    expect(parseLimitPair('3', '2').error).toMatch(/below/);
    expect(parseLimitPair('1.5', '').error).toMatch(/whole number/);
    expect(parseLimitPair('-1', '').error).toMatch(/whole number/);
  });

  it('limitSummary', () => {
    expect(limitSummary(null, null)).toBe('no limit');
    expect(limitSummary(2, null)).toBe('soft limit 2');
    expect(limitSummary(null, 3)).toBe('hard limit 3');
    expect(limitSummary(2, 3)).toBe('soft 2, hard 3');
  });
});
