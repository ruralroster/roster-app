// FTE allocation, split SMO / non-SMO, per pay fortnight or per week (the
// user picks; pay fortnights by default). One function
// feeds both the Planner's "FTE rostered" box (Fill step) and the FTE
// allocation report (Settings > Reports & Compliance), so the two always
// agree. Pure, so it can be unit tested.
//
// The shape (Ben, 22 Dec 2026): two columns, SMO and non-SMO. Each column's
// total is everything rostered to that group: regular staff + locums, plus
// leave when "Include leave in rostered totals" is ticked (off by default).
// The Staff / Locum / Leave rows are the breakdown inside each column, not
// extra on top, so a locum SMO counts once, in the SMO column, on the Locum
// row.
//
// Who is an SMO: a rank set up as not needing supervision
// (rank_supervision_rules.requires_supervision = false), the same test as
// the Planner's Senior box and on-call rule. Everyone else with a rank is
// non-SMO. A locum or casual (FTE 0) whose rank isn't set up counts as SMO;
// a regular staff member whose rank isn't set up counts as non-SMO, as the
// Planner already treats them. Visitors on cards (no staff record) count as
// locums: SMO unless they were booked into a registrar place.
//
// FTE = hours ÷ a full-time load for the days counted (44 h a week by
// default, the department's full_time_hours_per_week if set). On call isn't
// counted. A leave day counts its own hours if it has them (a leave block),
// else the average shift for the person's rank in that pay fortnight.

import { DEFAULT_FTE } from './availabilityUtils';
import { addDays } from './plannerUtils';
import { isCasual } from './fairness';
import { payFortnightRange, hoursBooked, leaveDayHours, shiftHours, FULL_TIME_HOURS_PER_WEEK } from './fteFortnight';

export const FTE_ROWS = [
  { key: 'staff', label: 'Staff' },
  { key: 'locum', label: 'Locum' },
  { key: 'leave', label: 'Leave' },
];
export const FTE_GROUPS = [
  { key: 'smo', label: 'SMO' },
  { key: 'nonSmo', label: 'Non-SMO' },
];

const emptyCells = () => ({
  smo: { staff: 0, locum: 0, leave: 0 },
  nonSmo: { staff: 0, locum: 0, leave: 0 },
});

// 'smo' or 'nonSmo' for a staff member.
export function fteGroupFor(staff, rankRows) {
  const row = (rankRows || []).find(r => r.rank === staff?.rank);
  if (!row) return isCasual(staff) ? 'smo' : 'nonSmo';
  return row.requires_supervision === false ? 'smo' : 'nonSmo';
}

// A visitor: { role } — 'registrar' is a junior place, anything else senior.
export const fteGroupForVisitor = (visitor) => (visitor?.role === 'registrar' ? 'nonSmo' : 'smo');

// How the totals are split. Weeks run Monday to Sunday, the same weekday
// as the pay fortnight anchor (and the Planner's weeks), so two weeks make
// one pay fortnight and the week figures add up to the fortnight's.
export const FTE_UNITS = {
  fortnight: { key: 'fortnight', days: 14, label: 'pay fortnight', plural: 'pay fortnights', title: 'Pay fortnight', whole: 'Whole pay fortnights' },
  week: { key: 'week', days: 7, label: 'week', plural: 'weeks', title: 'Week', whole: 'Whole weeks' },
};
export const fteUnit = (unit) => FTE_UNITS[unit] || FTE_UNITS.fortnight;

// { from, to } of the pay fortnight or week dateStr falls in.
export function unitRange(dateStr, unit = 'fortnight') {
  const fortnight = payFortnightRange(dateStr);
  if (fteUnit(unit).key === 'fortnight') return fortnight;
  const second = addDays(fortnight.from, 7);
  return dateStr >= second ? { from: second, to: fortnight.to } : { from: fortnight.from, to: addDays(fortnight.from, 6) };
}

// The pay fortnights (or weeks) from fromStr to toStr, each clipped to that
// range: [{ from, to, unitFrom, unitTo, fortnightFrom, fortnightTo, days,
// partial, unit }]. fortnightFrom / fortnightTo is always the whole pay
// fortnight the period sits in, which leave days average over.
export function periodsBetween(fromStr, toStr, unit = 'fortnight') {
  const u = fteUnit(unit);
  const out = [];
  if (!fromStr || !toStr || fromStr > toStr) return out;
  let { from: unitFrom, to: unitTo } = unitRange(fromStr, u.key);
  while (unitFrom <= toStr) {
    const from = fromStr > unitFrom ? fromStr : unitFrom;
    const to = toStr < unitTo ? toStr : unitTo;
    const days = Math.round((new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86400000) + 1;
    const { from: fortnightFrom, to: fortnightTo } = payFortnightRange(unitFrom);
    out.push({ from, to, unitFrom, unitTo, fortnightFrom, fortnightTo, days, partial: days < u.days, unit: u.key });
    unitFrom = addDays(unitFrom, u.days);
    unitTo = addDays(unitTo, u.days);
  }
  return out;
}

export const payFortnightsBetween = (fromStr, toStr) => periodsBetween(fromStr, toStr, 'fortnight');

const sumGroup = (g, includeLeave) => g.staff + g.locum + (includeLeave ? g.leave : 0);

// Turn a cells-of-hours object into FTE for `days` days.
function toFte(hours, days, fullTimeHoursPerWeek) {
  const fullTime = fullTimeHoursPerWeek * (days / 7);
  const div = (h) => (fullTime > 0 ? h / fullTime : 0);
  const fte = emptyCells();
  for (const g of ['smo', 'nonSmo']) for (const r of ['staff', 'locum', 'leave']) fte[g][r] = div(hours[g][r]);
  return fte;
}

// staff: staff rows ({ staff_id, rank, fte, active }); rankRows:
// rank_supervision_rules rows; bookings: getDaysBooked rows with leave
// (staff_assignments + leave days), covering whole pay fortnights so leave
// days average correctly; visitors: [{ date, role, start_time, end_time }];
// fromStr / toStr: the period (inclusive); includeLeave: whether leave
// adds into the totals; unit: 'fortnight' (default) or 'week'.
//
// Returns { periods: [{ from, to, fortnightFrom, fortnightTo, days,
// partial, hours, fte, onStaff }], total: { from, to, days, hours, fte,
// onStaff } }. hours and fte are { smo: { staff, locum, leave, total },
// nonSmo: {…}, all: { staff, locum, leave, total } }; total is staff +
// locum (+ leave when includeLeave). onStaff is FTE on
// staff now (active, not casual): { smo, nonSmo, all }.
export function fteAllocation({ staff = [], rankRows = [], bookings = [], visitors = [], fromStr, toStr, includeLeave = false, fullTimeHoursPerWeek = FULL_TIME_HOURS_PER_WEEK, unit = 'fortnight' }) {
  const groupOf = new Map(staff.map(st => [st.staff_id, fteGroupFor(st, rankRows)]));
  const casual = new Set(staff.filter(isCasual).map(st => st.staff_id));

  const onStaff = { smo: 0, nonSmo: 0 };
  for (const st of staff) {
    if (st.active === false || isCasual(st)) continue;
    onStaff[groupOf.get(st.staff_id)] += st.fte ?? DEFAULT_FTE;
  }
  onStaff.all = onStaff.smo + onStaff.nonSmo;

  const worked = bookings.filter(b => !b.leave_code);
  const leave = bookings.filter(b => b.leave_code);
  const staffIds = [...new Set(bookings.map(b => b.staff_id))].filter(id => groupOf.has(id));

  const periods = periodsBetween(fromStr, toStr, unit).map(p => {
    // A leave day's hours: the average shift for the rank in the whole pay
    // fortnight (not just the clipped part or the week), so a part period
    // in the report matches the Planner and two weeks add up to their
    // fortnight.
    const inFortnight = bookings.filter(b => b.date >= p.fortnightFrom && b.date <= p.fortnightTo);
    const leaveHours = leaveDayHours(staff, inFortnight);
    const hours = emptyCells();
    for (const id of staffIds) {
      const g = groupOf.get(id);
      hours[g][casual.has(id) ? 'locum' : 'staff'] += hoursBooked(id, p.from, p.to, worked, leaveHours);
      hours[g].leave += hoursBooked(id, p.from, p.to, leave, leaveHours);
    }
    for (const v of visitors) {
      if (!v.date || v.date < p.from || v.date > p.to) continue;
      hours[fteGroupForVisitor(v)].locum += shiftHours(v.date, v.start_time, v.end_time);
    }
    return { ...p, hours: withTotals(hours, includeLeave), fte: withTotals(toFte(hours, p.days, fullTimeHoursPerWeek), includeLeave), onStaff };
  });

  const totalHours = emptyCells();
  for (const p of periods) for (const g of ['smo', 'nonSmo']) for (const r of ['staff', 'locum', 'leave']) totalHours[g][r] += p.hours[g][r];
  const days = periods.reduce((t, p) => t + p.days, 0);
  return {
    periods,
    total: { from: fromStr, to: toStr, days, hours: withTotals(totalHours, includeLeave), fte: withTotals(toFte(totalHours, days, fullTimeHoursPerWeek), includeLeave), onStaff, includeLeave, unit: fteUnit(unit).key },
  };
}

function withTotals(cells, includeLeave) {
  const smo = { ...cells.smo, total: sumGroup(cells.smo, includeLeave) };
  const nonSmo = { ...cells.nonSmo, total: sumGroup(cells.nonSmo, includeLeave) };
  const all = {
    staff: smo.staff + nonSmo.staff,
    locum: smo.locum + nonSmo.locum,
    leave: smo.leave + nonSmo.leave,
    total: smo.total + nonSmo.total,
  };
  return { smo, nonSmo, all };
}

export const fteText = (n) => (Math.round(n * 10) / 10).toFixed(1);

// "8 Dec – 21 Dec" for a period.
export function periodLabel(p, { year = false } = {}) {
  const fmt = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-AU', year ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
  return `${fmt(p.from)} – ${fmt(p.to)}`;
}

// A short written summary of fteAllocation()'s result, one paragraph per
// group: [{ key, label, text }]. Averages over the whole period; with more
// than one pay fortnight (or week), the lowest and highest one too.
export function fteSummary(result) {
  const { total, periods } = result;
  if (!periods.length) return [];
  const u = fteUnit(total.unit);
  const span = periods.length === 1
    ? (periods[0].partial ? `part of one ${u.label} (${total.days} days)` : `one ${u.label}`)
    : `${periods.length} ${u.plural}${periods.some(p => p.partial) ? `, counting the part ${u.plural} at the ends over their own days` : ''}`;
  return FTE_GROUPS.map(g => {
    const f = total.fte[g.key];
    const leavePart = total.includeLeave
      ? `${fteText(f.leave)} on leave, all in the total`
      : `with a further ${fteText(f.leave)} on leave, not in the total`;
    let text = `${g.label}: ${fteText(f.total)} FTE rostered on average over ${periodLabel(total, { year: true })} (${span}). That is ${fteText(f.staff)} staff and ${fteText(f.locum)} locum, ${leavePart}. Current staff hold ${fteText(total.onStaff[g.key])} ${g.label} FTE.`;
    if (periods.length > 1) {
      const sorted = [...periods].sort((a, b) => a.fte[g.key].total - b.fte[g.key].total);
      const low = sorted[0];
      const high = sorted[sorted.length - 1];
      text += ` Lowest ${u.label}: ${fteText(low.fte[g.key].total)} (${periodLabel(low)}${low.partial ? ', part' : ''}). Highest: ${fteText(high.fte[g.key].total)} (${periodLabel(high)}${high.partial ? ', part' : ''}).`;
    }
    return { key: g.key, label: g.label, text };
  });
}
