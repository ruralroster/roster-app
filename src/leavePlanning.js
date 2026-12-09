// Leave planning (migrations/2026-12-08_leave_requests.sql): each rank has a
// maximum number who can be away on any one day (max_on_leave, blank = no
// limit). Pure helpers shared by the staff request form and the officer's
// Leave Requests screen. Counts come from the leave_counts RPC:
// [{ day, approved, pending, max_on_leave }], never counting the requester.

export const LEAVE_CALENDAR_DAYS_EITHER_SIDE = 21;

const toStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return toStr(d);
}

export function daysBetween(startStr, endStr) {
  return Math.round((new Date(`${endStr}T00:00:00`) - new Date(`${startStr}T00:00:00`)) / 86400000) + 1;
}

// The calendar shown to a requester: three weeks either side of the
// request, widened to whole Monday-to-Sunday weeks so it lays out in rows.
export function leaveCalendarWindow(startStr, endStr) {
  let from = addDays(startStr, -LEAVE_CALENDAR_DAYS_EITHER_SIDE);
  let to = addDays(endStr, LEAVE_CALENDAR_DAYS_EITHER_SIDE);
  const fromDow = (new Date(`${from}T00:00:00`).getDay() + 6) % 7; // Mon = 0
  from = addDays(from, -fromDow);
  const toDow = (new Date(`${to}T00:00:00`).getDay() + 6) % 7;
  to = addDays(to, 6 - toDow);
  return { from, to };
}

// One day's state for someone of this rank thinking of taking it off:
//   none  - no limit, or nobody away
//   some  - people away, still room after this person
//   last  - max - 1 away: this person would take the last place
//   full  - already at (or over) the maximum: this person would go over
export function dayLeaveState(count) {
  const away = (count?.approved || 0) + (count?.pending || 0);
  const max = count?.max_on_leave;
  if (max == null) return away > 0 ? 'some' : 'none';
  if (away >= max) return 'full';
  if (away === max - 1) return 'last';
  return away > 0 ? 'some' : 'none';
}

// For a request from startStr to endStr, given counts covering at least
// those days: whether to show the calendar (some day at max - 1 or more),
// whether it goes over the limit (needs a reason), and the busiest day.
export function assessLeaveRequest(counts, startStr, endStr) {
  const inRange = (counts || []).filter(c => c.day >= startStr && c.day <= endStr);
  const states = inRange.map(c => ({ ...c, state: dayLeaveState(c), away: (c.approved || 0) + (c.pending || 0) }));
  const fullDays = states.filter(s => s.state === 'full').map(s => s.day);
  const lastDays = states.filter(s => s.state === 'last').map(s => s.day);
  const busiest = states.reduce((best, s) => (!best || s.away > best.away ? s : best), null);
  const max = inRange.find(c => c.max_on_leave != null)?.max_on_leave ?? null;
  return {
    hasLimit: max != null,
    max,
    showCalendar: fullDays.length > 0 || lastDays.length > 0,
    overLimit: fullDays.length > 0,
    fullDays,
    lastDays,
    busiest: busiest ? { day: busiest.day, away: busiest.away } : null,
  };
}

export const LEAVE_DAY_STYLES = {
  none: { classes: 'bg-white border-gray-200 text-gray-700', label: 'Nobody away' },
  some: { classes: 'bg-green-50 border-green-300 text-green-900', label: 'Some away, room left' },
  last: { classes: 'bg-amber-100 border-amber-400 text-amber-900', label: 'One place left' },
  full: { classes: 'bg-red-100 border-red-400 text-red-900', label: 'Full: at the maximum' },
};

export const LEAVE_STATUS_STYLES = {
  pending: { classes: 'bg-amber-100 text-amber-900', label: 'Waiting for approval' },
  approved: { classes: 'bg-violet-100 text-violet-900', label: 'Approved' },
  declined: { classes: 'bg-red-100 text-red-900', label: 'Declined' },
  withdrawn: { classes: 'bg-gray-100 text-gray-600', label: 'Withdrawn' },
};

export function formatLeaveRange(startStr, endStr) {
  const fmt = (s, withYear) => new Date(`${s}T00:00:00`).toLocaleDateString('en-AU', {
    weekday: 'short', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}),
  });
  return startStr === endStr ? fmt(startStr, true) : `${fmt(startStr, false)} – ${fmt(endStr, true)}`;
}

// ------------------------------------------------------------------
// Officer leave calendar (Settings > Leave Requests: Grid and Month views).
// ------------------------------------------------------------------

export function dateRange(fromStr, toStr) {
  const days = [];
  for (let d = fromStr; d <= toStr; d = addDays(d, 1)) days.push(d);
  return days;
}

// A rank's day as the officer sees it (unlike dayLeaveState, which asks
// "could one more go?"): at the maximum is full, beyond it is over.
export function rankDayStatus(away, max) {
  if (max == null) return 'ok';
  if (away > max) return 'over';
  if (away === max) return 'full';
  return 'ok';
}

export const RANK_DAY_STYLES = {
  ok: { classes: '', label: 'Room left' },
  full: { classes: 'bg-amber-100 text-amber-900', label: 'At the maximum' },
  over: { classes: 'bg-red-200 text-red-900', label: 'Over the maximum' },
};

// Everything the Grid and Month views draw, for the days given:
//   staff:      the department's staff rows (active, clinical ones are shown)
//   leaveDays:  staff_availability leave rows ({ staff_id, date, leave_type_id })
//   requests:   leave_requests rows; only pending ones are used
//   leaveTypes: [{ leave_type_id, code, counts_towards_cap }]
//   ranks:      rank_supervision_rules rows ({ rank, max_on_leave, sort_order })
// Returns
//   groups: [{ rank, max, staff: [staff rows] }] in rank order (ranks with
//           nobody in them left out; unknown ranks last)
//   cells:  { staffId: { date: { approved?: {leaveTypeId, code}, pending?: {requestId, leaveTypeId, code} } } }
//   rankDays: { rank: { date: { away, approved, pending, max, status } } }
//           counted like leave_counts: only types that count towards the
//           cap, and a pending day for someone already on leave isn't
//           counted twice.
export function buildLeaveCalendar({ staff = [], leaveDays = [], requests = [], leaveTypes = [], ranks = [], days = [] }) {
  const typeById = Object.fromEntries(leaveTypes.map(t => [t.leave_type_id, t]));
  const shown = staff.filter(s => s.active !== false && !s.non_clinical);
  const shownIds = new Set(shown.map(s => s.staff_id));
  const daySet = new Set(days);

  const cells = {};
  const cell = (staffId, date) => {
    cells[staffId] ??= {};
    cells[staffId][date] ??= {};
    return cells[staffId][date];
  };
  for (const d of leaveDays) {
    if (!shownIds.has(d.staff_id) || !daySet.has(d.date) || !d.leave_type_id) continue;
    cell(d.staff_id, d.date).approved = { leaveTypeId: d.leave_type_id, code: typeById[d.leave_type_id]?.code || 'Leave' };
  }
  for (const r of requests) {
    if (r.status !== 'pending' || !shownIds.has(r.staff_id)) continue;
    for (const date of dateRange(r.start_date, r.end_date)) {
      if (!daySet.has(date)) continue;
      cell(r.staff_id, date).pending = { requestId: r.leave_request_id, leaveTypeId: r.leave_type_id, code: typeById[r.leave_type_id]?.code || 'Leave' };
    }
  }

  const rankOrder = [...ranks].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const known = new Set(rankOrder.map(r => r.rank));
  const groupList = [
    ...rankOrder.map(r => ({ rank: r.rank, max: r.max_on_leave ?? null })),
    ...[...new Set(shown.map(s => s.rank).filter(rk => !known.has(rk)))].map(rk => ({ rank: rk, max: null })),
  ];
  const groups = groupList
    .map(g => ({ ...g, staff: shown.filter(s => s.rank === g.rank).sort((a, b) => a.name.localeCompare(b.name)) }))
    .filter(g => g.staff.length > 0);

  const counts = (leaveTypeId) => !!typeById[leaveTypeId]?.counts_towards_cap;
  const rankDays = {};
  for (const g of groups) {
    rankDays[g.rank] = {};
    for (const date of days) {
      let approved = 0;
      let pending = 0;
      for (const s of g.staff) {
        const c = cells[s.staff_id]?.[date];
        if (c?.approved && counts(c.approved.leaveTypeId)) approved += 1;
        else if (c?.pending && counts(c.pending.leaveTypeId)) pending += 1;
      }
      const away = approved + pending;
      rankDays[g.rank][date] = { away, approved, pending, max: g.max, status: rankDayStatus(away, g.max) };
    }
  }

  return { groups, cells, rankDays };
}

// Monday of the week containing dateStr.
export function mondayOf(dateStr) {
  const dow = (new Date(`${dateStr}T00:00:00`).getDay() + 6) % 7;
  return addDays(dateStr, -dow);
}

// The whole weeks (Mon–Sun) covering the month that contains dateStr.
export function monthGridRange(dateStr) {
  const first = `${dateStr.slice(0, 7)}-01`;
  const d = new Date(`${first}T00:00:00`);
  const last = toStr(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  return { from: mondayOf(first), to: addDays(mondayOf(last), 6), month: dateStr.slice(0, 7) };
}
