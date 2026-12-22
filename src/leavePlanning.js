// Leave planning (migrations/2026-12-08_leave_requests.sql and
// 2026-12-13_leave_hard_soft_limits.sql). How many can be away on leave on
// any one day is limited per rank and per seniority group (all senior, all
// junior staff), each with a soft limit (warn: over it the person gives a
// reason) and a hard limit (block: once that many are on approved leave,
// nobody else can ask, and an officer has to give a reason to approve or
// add more). Pure helpers shared by the staff request form and the
// officer's Leave Requests screen.
//
// Counts come from the leave_limit_counts RPC, one row per day per scope:
//   [{ day, scope: 'rank'|'group', label, approved, pending, soft_max, hard_max }]
// never counting the requester. mergeLimitCounts turns those into one
// count per day, the tightest limit's, in the older leave_counts shape
// ({ day, approved, pending, max_on_leave }) plus hard_max and who.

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

// A rank's seniority group for leave limits, the same as rank_leave_group()
// in SQL: set on the rank, or automatic (a rank that needs no supervision
// is senior, every other rank junior).
export const LEAVE_GROUPS = ['senior', 'junior'];
export const LEAVE_GROUP_LABEL = { senior: 'Senior', junior: 'Junior' };

export function leaveGroupForRank(rankRow) {
  if (!rankRow) return null;
  if (rankRow.leave_group === 'senior' || rankRow.leave_group === 'junior') return rankRow.leave_group;
  return rankRow.requires_supervision === false ? 'senior' : 'junior';
}

// "Registrars" or "senior staff", for messages.
export function limitWho(scope, label) {
  if (scope === 'group') return `${label} staff`;
  return label ? `${label}s` : 'staff';
}

// One day's state for someone thinking of taking it off:
//   none     - no limit, or nobody away
//   some     - people away, still room after this person
//   last     - soft limit - 1 away: this person would take the last place
//   full     - at (or over) the soft limit: this person would go over it
//   blocked  - the hard limit is already on approved leave: they can't
// The soft limit counts approved + waiting; the hard limit counts approved
// only. With no soft limit, the hard limit does the warning too.
export function dayLeaveState(count) {
  const approved = count?.approved || 0;
  const away = approved + (count?.pending || 0);
  const hard = count?.hard_max ?? null;
  if (hard != null && approved >= hard) return 'blocked';
  const max = count?.max_on_leave ?? hard;
  if (max == null) return away > 0 ? 'some' : 'none';
  if (away >= max) return 'full';
  if (away === max - 1) return 'last';
  return away > 0 ? 'some' : 'none';
}

const STATE_SEVERITY = { none: 0, some: 1, last: 2, full: 3, blocked: 4 };

// leave_limit_counts rows -> one count per day: the scope (rank or
// seniority group) that's tightest that day, with every scope kept in
// `limits` for messages.
export function mergeLimitCounts(rows) {
  const byDay = new Map();
  for (const r of rows || []) {
    const c = {
      day: r.day,
      approved: r.approved || 0,
      pending: r.pending || 0,
      max_on_leave: r.soft_max ?? null,
      hard_max: r.hard_max ?? null,
      scope: r.scope,
      label: r.label,
      who: limitWho(r.scope, r.label),
    };
    c.state = dayLeaveState(c);
    if (!byDay.has(r.day)) byDay.set(r.day, []);
    byDay.get(r.day).push(c);
  }
  const room = (c) => {
    const lim = c.max_on_leave ?? c.hard_max;
    return lim == null ? Infinity : lim - (c.approved + c.pending);
  };
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, limits]) => {
    const tightest = limits.reduce((best, c) => {
      const d = STATE_SEVERITY[c.state] - STATE_SEVERITY[best.state];
      if (d !== 0) return d > 0 ? c : best;
      return room(c) < room(best) ? c : best;
    });
    return { ...tightest, limits };
  });
}

// For a request from startStr to endStr, given counts covering at least
// those days (leave_counts rows or mergeLimitCounts output): whether to
// show the calendar (some day at the soft limit - 1 or worse), whether it
// goes over the soft limit (needs a reason), whether a hard limit blocks
// it, and the busiest day. `worst` is the tightest day's count (its who,
// max_on_leave and hard_max), for messages.
export function assessLeaveRequest(counts, startStr, endStr) {
  const inRange = (counts || []).filter(c => c.day >= startStr && c.day <= endStr);
  const states = inRange.map(c => ({ ...c, state: dayLeaveState(c), away: (c.approved || 0) + (c.pending || 0) }));
  const blockedDays = states.filter(s => s.state === 'blocked').map(s => s.day);
  const fullDays = states.filter(s => s.state === 'full').map(s => s.day);
  const lastDays = states.filter(s => s.state === 'last').map(s => s.day);
  const busiest = states.reduce((best, s) => (!best || s.away > best.away ? s : best), null);
  const worst = states.reduce((best, s) => (!best || STATE_SEVERITY[s.state] > STATE_SEVERITY[best.state] ? s : best), null);
  const max = inRange.find(c => c.max_on_leave != null)?.max_on_leave ?? null;
  const hardMax = inRange.find(c => c.hard_max != null)?.hard_max ?? null;
  return {
    hasLimit: max != null || hardMax != null,
    max,
    hardMax,
    showCalendar: blockedDays.length > 0 || fullDays.length > 0 || lastDays.length > 0,
    overLimit: blockedDays.length > 0 || fullDays.length > 0,
    blocked: blockedDays.length > 0,
    blockedDays,
    fullDays,
    lastDays,
    busiest: busiest ? { day: busiest.day, away: busiest.away } : null,
    worst: worst ? { day: worst.day, state: worst.state, who: worst.who, max_on_leave: worst.max_on_leave ?? null, hard_max: worst.hard_max ?? null } : null,
  };
}

// The database refuses leave over a hard limit with this hint
// (leave_hard_limit); the app checks first, but two people can race.
export function isHardLimitError(error) {
  return !!error && (error.hint === 'leave_hard_limit' || /hard limit/i.test(error.message || ''));
}

export const LEAVE_DAY_STYLES = {
  none: { classes: 'bg-white border-gray-200 text-gray-700', label: 'Nobody away' },
  some: { classes: 'bg-green-50 border-green-300 text-green-900', label: 'Some away, room left' },
  last: { classes: 'bg-amber-100 border-amber-400 text-amber-900', label: 'One place left' },
  full: { classes: 'bg-red-100 border-red-400 text-red-900', label: 'Full: at the soft limit' },
  blocked: { classes: 'bg-red-600 border-red-700 text-white', label: 'Hard limit reached' },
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

// A rank's (or seniority group's) day as the officer sees it (unlike
// dayLeaveState, which asks "could one more go?"):
//   breach - more on approved leave than the hard limit (an override, or
//            leave entered elsewhere)
//   hard   - approved leave is at the hard limit: no more can be approved
//            without a reason
//   over   - approved + waiting beyond the soft limit
//   full   - approved + waiting at the soft limit
// With no soft limit, the hard limit stands in for it in over / full.
export function rankDayStatus(away, max, approved = null, hardMax = null) {
  if (hardMax != null && approved != null) {
    if (approved > hardMax) return 'breach';
    if (approved === hardMax) return 'hard';
  }
  const soft = max ?? hardMax;
  if (soft == null) return 'ok';
  if (away > soft) return 'over';
  if (away === soft) return 'full';
  return 'ok';
}

export const RANK_DAY_STYLES = {
  ok: { classes: '', label: 'Room left' },
  full: { classes: 'bg-amber-100 text-amber-900', label: 'At the soft limit' },
  over: { classes: 'bg-red-200 text-red-900', label: 'Over the soft limit' },
  hard: { classes: 'bg-red-400 text-white', label: 'At the hard limit: no more can be approved' },
  breach: { classes: 'bg-red-700 text-white', label: 'Over the hard limit' },
};
const STATUS_SEVERITY = { ok: 0, full: 1, over: 2, hard: 3, breach: 4 };
export const worstRankDayStatus = (statuses) => statuses.reduce((w, s) => (STATUS_SEVERITY[s] > STATUS_SEVERITY[w] ? s : w), 'ok');

// "max 2 away" / "soft 2, hard 3" / "no limit", for headings.
export function limitSummary(soft, hard) {
  if (soft == null && hard == null) return 'no limit';
  if (hard == null) return `soft limit ${soft}`;
  if (soft == null) return `hard limit ${hard}`;
  return `soft ${soft}, hard ${hard}`;
}

// Everything the Grid and Month views draw, for the days given:
//   staff:       the department's staff rows (active, clinical ones are shown)
//   leaveDays:   staff_availability leave rows ({ staff_id, date, leave_type_id })
//   requests:    leave_requests rows; only pending ones are used
//   leaveTypes:  [{ leave_type_id, code, counts_towards_cap }]
//   ranks:       rank_supervision_rules rows ({ rank, max_on_leave,
//                hard_max_on_leave, leave_group, requires_supervision, sort_order })
//   groupLimits: leave_group_limits rows ({ leave_group, soft_max, hard_max })
// Returns
//   groups: [{ rank, max, hardMax, leaveGroup, staff: [staff rows] }] in
//           rank order (ranks with nobody in them left out; unknown ranks last)
//   cells:  { staffId: { date: { approved?: {leaveTypeId, code}, pending?: {requestId, leaveTypeId, code} } } }
//   rankDays: { rank: { date: { away, approved, pending, max, hardMax, status } } }
//           counted like leave_limit_counts: only types that count towards
//           the limit, and a waiting day for someone already on leave isn't
//           counted twice.
//   seniority: [{ group, label, max, hardMax, staffCount }] for the groups
//           that have anyone in them
//   groupDays: { senior|junior: { date: { away, approved, pending, max, hardMax, status } } }
export function buildLeaveCalendar({ staff = [], leaveDays = [], requests = [], leaveTypes = [], ranks = [], groupLimits = [], days = [] }) {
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
    ...rankOrder.map(r => ({ rank: r.rank, max: r.max_on_leave ?? null, hardMax: r.hard_max_on_leave ?? null, leaveGroup: leaveGroupForRank(r) })),
    // A rank with no row counts as junior, like rank_leave_group(NULL, NULL) in SQL.
    ...[...new Set(shown.map(s => s.rank).filter(rk => !known.has(rk)))].map(rk => ({ rank: rk, max: null, hardMax: null, leaveGroup: 'junior' })),
  ];
  const groups = groupList
    .map(g => ({ ...g, staff: shown.filter(s => s.rank === g.rank).sort((a, b) => a.name.localeCompare(b.name)) }))
    .filter(g => g.staff.length > 0);

  const counts = (leaveTypeId) => !!typeById[leaveTypeId]?.counts_towards_cap;
  const tally = (people, date) => {
    let approved = 0;
    let pending = 0;
    for (const s of people) {
      const c = cells[s.staff_id]?.[date];
      if (c?.approved && counts(c.approved.leaveTypeId)) approved += 1;
      else if (c?.pending && counts(c.pending.leaveTypeId)) pending += 1;
    }
    return { approved, pending, away: approved + pending };
  };

  const rankDays = {};
  for (const g of groups) {
    rankDays[g.rank] = {};
    for (const date of days) {
      const t = tally(g.staff, date);
      rankDays[g.rank][date] = { ...t, max: g.max, hardMax: g.hardMax, status: rankDayStatus(t.away, g.max, t.approved, g.hardMax) };
    }
  }

  const limitFor = (grp) => groupLimits.find(l => l.leave_group === grp) || {};
  const seniority = LEAVE_GROUPS
    .map(grp => {
      const people = groups.filter(g => g.leaveGroup === grp).flatMap(g => g.staff);
      return { group: grp, label: LEAVE_GROUP_LABEL[grp], max: limitFor(grp).soft_max ?? null, hardMax: limitFor(grp).hard_max ?? null, staff: people, staffCount: people.length };
    })
    .filter(sg => sg.staffCount > 0);
  const groupDays = {};
  for (const sg of seniority) {
    groupDays[sg.group] = {};
    for (const date of days) {
      const t = tally(sg.staff, date);
      groupDays[sg.group][date] = { ...t, max: sg.max, hardMax: sg.hardMax, status: rankDayStatus(t.away, sg.max, t.approved, sg.hardMax) };
    }
  }

  return { groups, cells, rankDays, seniority: seniority.map(({ staff: _s, ...rest }) => rest), groupDays };
}

// Checks a soft / hard pair typed into Settings: whole numbers 0 or more
// (blank = none), hard not below soft. Returns { soft, hard } or { error }.
export function parseLimitPair(softRaw, hardRaw) {
  const parse = (raw) => {
    const t = String(raw ?? '').trim();
    if (t === '') return null;
    if (!/^\d+$/.test(t)) return NaN;
    return parseInt(t, 10);
  };
  const soft = parse(softRaw);
  const hard = parse(hardRaw);
  if (Number.isNaN(soft) || Number.isNaN(hard)) return { error: 'Use a whole number, or leave it blank for no limit.' };
  if (soft != null && hard != null && hard < soft) return { error: 'The hard limit can\'t be below the soft limit.' };
  return { soft, hard };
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
