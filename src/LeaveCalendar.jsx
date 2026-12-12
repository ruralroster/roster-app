import React from 'react';
import { addDays, dayLeaveState, LEAVE_DAY_STYLES } from './leavePlanning';

// The leave calendar: every day from `from` to `to` (whole Mon–Sun weeks,
// see leaveCalendarWindow), shaded by how many are away against the
// tightest limit that day (counts only, never names). `counts` is
// mergeLimitCounts output, so each day carries its own soft limit
// (max_on_leave, approved + pending), hard limit (hard_max, approved only)
// and who it's for (e.g. "Registrars", "senior staff"). Old leave_counts
// rows (max_on_leave only) still work. The requested days are ringed.
// onDayClick, if given, lets the person move their request by tapping days.
export default function LeaveCalendar({ from, to, counts = [], requestStart, requestEnd, onDayClick, today, requestLabel = 'Your request' }) {
  const byDay = Object.fromEntries(counts.map(c => [c.day, c]));
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const anyHard = counts.some(c => c.hard_max != null);

  return (
    <div>
      <div className="grid grid-cols-7 gap-1">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(l => (
          <div key={l} className="text-center text-[11px] font-bold text-gray-500 py-1">{l}</div>
        ))}
        {days.map((day, i) => {
          const c = byDay[day];
          const state = dayLeaveState(c);
          const style = LEAVE_DAY_STYLES[state];
          const away = (c?.approved || 0) + (c?.pending || 0);
          const requested = requestStart && requestEnd && day >= requestStart && day <= requestEnd;
          const date = new Date(`${day}T00:00:00`);
          const showMonth = i === 0 || date.getDate() === 1;
          const past = today && day < today;
          const max = c?.max_on_leave ?? c?.hard_max ?? null;
          const title = [
            date.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' }),
            max != null ? `${away} of ${max} ${c?.who || ''} away`.replace(/\s+/g, ' ') : `${away} away`,
            c?.pending ? `(${c.pending} waiting for approval)` : '',
            c?.hard_max != null ? `· hard limit ${c.hard_max} on approved leave` : '',
            requested ? `· ${requestLabel.toLowerCase()}` : '',
          ].filter(Boolean).join(' ');
          return (
            <button
              key={day}
              type="button"
              title={title}
              disabled={!onDayClick || past}
              onClick={() => onDayClick?.(day)}
              className={`relative min-h-[3.25rem] p-1 rounded-md border text-left transition ${style.classes} ${
                requested ? 'ring-2 ring-violet-600 ring-offset-1' : ''
              } ${past ? 'opacity-40' : onDayClick ? 'hover:brightness-95' : ''}`}
            >
              <span className="block text-[10px] leading-none text-gray-500">
                {showMonth ? date.toLocaleDateString('en-AU', { month: 'short' }) : ' '}
              </span>
              <span className="block text-sm font-bold leading-tight">{date.getDate()}</span>
              {(away > 0 || max != null) && (
                <span className="block text-[10px] font-semibold leading-none">
                  {max != null ? `${away}/${max}` : away}
                  {c?.pending ? <span className="font-normal"> ({c.pending}?)</span> : null}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-gray-600">
        {['some', 'last', 'full', ...(anyHard ? ['blocked'] : [])].map(k => (
          <span key={k} className="flex items-center gap-1">
            <span className={`inline-block w-3 h-3 rounded border ${LEAVE_DAY_STYLES[k].classes}`} />
            {LEAVE_DAY_STYLES[k].label}
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded ring-2 ring-violet-600" />
          {requestLabel}
        </span>
        <span>“2/3” = 2 of the 3 allowed away; “(1?)” = 1 of them still waiting for approval{anyHard ? '; dark red = hard limit reached on approved leave' : ''}</span>
      </div>
    </div>
  );
}
