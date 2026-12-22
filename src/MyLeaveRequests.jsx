import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle, Loader } from 'lucide-react';
import {
  getLeaveTypes,
  getLeaveLimitCounts,
  getMyLeaveRequests,
  createLeaveRequest,
  withdrawMyLeaveRequest,
} from './supabaseClient';
import LeaveCalendar from './LeaveCalendar';
import {
  assessLeaveRequest,
  leaveCalendarWindow,
  daysBetween,
  formatLeaveRange,
  LEAVE_STATUS_STYLES,
  mergeLimitCounts,
  isHardLimitError,
} from './leavePlanning';

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Settings > Leave (staff app): ask for leave, and see your requests.
// Limits are per rank and for all senior / all junior staff, each with a
// soft and a hard limit (migrations/2026-12-13_leave_hard_soft_limits.sql);
// the tightest one each day is used. If any requested day already has the
// soft limit - 1 away (approved leave + other people's pending requests),
// the calendar of 3 weeks either side appears so they can move their
// dates; over the soft limit, they can still send it, with a reason. On a
// day where the hard limit is already on approved leave they can't send it
// (the database refuses it too) and are told to pick other dates or ask the
// rostering officer, who can approve it with a reason.
// `rank` is no longer needed (the counts go by the person); kept so old
// callers still work.
export default function MyLeaveRequests({ departmentId, staffId, rank }) {
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null);

  const [leaveTypeId, setLeaveTypeId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [picking, setPicking] = useState('start'); // calendar taps: next tap sets start or end

  const [counts, setCounts] = useState([]);
  const [countsWindow, setCountsWindow] = useState(null);
  const [loadingCounts, setLoadingCounts] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const today = todayStr();

  const load = useCallback(async () => {
    if (!departmentId || !staffId) return;
    setLoading(true);
    const [typesRes, reqRes] = await Promise.all([getLeaveTypes(departmentId), getMyLeaveRequests(staffId)]);
    setLoading(false);
    if (typesRes.error || reqRes.error) {
      setError(`Couldn't load your leave: ${(typesRes.error || reqRes.error).message}`);
      return;
    }
    setLeaveTypes(typesRes.data);
    setRequests(reqRes.data);
  }, [departmentId, staffId]);

  useEffect(() => { load(); }, [load]);

  const leaveType = leaveTypes.find(lt => lt.leave_type_id === leaveTypeId);
  const datesValid = start && end && end >= start && start >= today;
  const countsTowardsCap = !!leaveType?.counts_towards_cap;

  // The counts for the 3-weeks-either-side window, refetched as the dates
  // change (a short pause first, so typing a date doesn't fire each key).
  useEffect(() => {
    if (!datesValid || !countsTowardsCap || !staffId) { setCounts([]); setCountsWindow(null); return; }
    const win = leaveCalendarWindow(start, end);
    let cancelled = false;
    const t = setTimeout(async () => {
      setLoadingCounts(true);
      const { data, error: countsError } = await getLeaveLimitCounts(departmentId, staffId, win.from, win.to);
      if (cancelled) return;
      setLoadingCounts(false);
      if (countsError) { setError(`Couldn't check who else is away: ${countsError.message}`); return; }
      setCounts(mergeLimitCounts(data));
      setCountsWindow(win);
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [departmentId, staffId, start, end, datesValid, countsTowardsCap]);

  const assessment = useMemo(
    () => (countsWindow ? assessLeaveRequest(counts, start, end) : null),
    [counts, countsWindow, start, end],
  );

  // Their own pending or approved requests that overlap these dates.
  const overlapping = datesValid
    ? requests.filter(r => (r.status === 'pending' || r.status === 'approved') && r.start_date <= end && r.end_date >= start)
    : [];

  const blocked = !!assessment?.blocked;
  const needsReason = !!assessment?.overLimit && !blocked;
  const worst = assessment?.worst;
  const who = worst?.who || 'staff';
  const softMax = worst?.max_on_leave ?? worst?.hard_max;
  const canSubmit = leaveTypeId && datesValid && !loadingCounts && overlapping.length === 0
    && !blocked
    && (!needsReason || reason.trim().length > 0) && !submitting
    && (!countsTowardsCap || countsWindow);

  const handleCalendarDay = (day) => {
    setSent(null);
    if (picking === 'start' || day < start) {
      setStart(day);
      setEnd(day);
      setPicking('end');
    } else {
      setEnd(day);
      setPicking('start');
    }
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    const { error: createError } = await createLeaveRequest({
      departmentId, staffId, leaveTypeId, startDate: start, endDate: end, note,
      overLimitReason: needsReason ? reason : null,
    });
    setSubmitting(false);
    if (createError) {
      setError(isHardLimitError(createError)
        ? `${createError.message.replace(/^Over the hard limit: /, 'Too many are already on approved leave: ')}`
        : `Couldn't send your request: ${createError.message}`);
      return;
    }
    setSent({ start, end, type: leaveType?.name });
    setStart(''); setEnd(''); setNote(''); setReason(''); setLeaveTypeId(''); setPicking('start');
    load();
  };

  const withdraw = async (r) => {
    if (!window.confirm(`Withdraw your ${r.leave_types?.name || 'leave'} request for ${formatLeaveRange(r.start_date, r.end_date)}?`)) return;
    const { data, error: wError } = await withdrawMyLeaveRequest(r.leave_request_id);
    if (wError || !data) { setError(`Couldn't withdraw it: ${wError?.message || 'it has already been decided'}`); }
    load();
  };

  if (loading) {
    return (
      <div className="bg-white rounded-lg shadow-sm p-6 text-center">
        <Loader size={24} className="text-blue-600 animate-spin mx-auto mb-2" />
        <p className="text-gray-600 text-sm">Loading leave...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg shadow-sm p-6">
        <h2 className="text-lg font-bold text-gray-900">Request leave</h2>
        <p className="text-sm text-gray-600 mt-1 mb-4">Your request goes to the rostering officer to approve. Once approved it shows on your availability in purple, and you won't be rostered on those days.</p>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-300 rounded-lg flex gap-2 items-start">
            <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-red-700">{error}</p>
          </div>
        )}
        {sent && (
          <div className="mb-4 p-3 bg-green-50 border border-green-300 rounded-lg flex gap-2 items-start">
            <CheckCircle size={18} className="text-green-600 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-green-800">Sent: {sent.type} {formatLeaveRange(sent.start, sent.end)}. You'll get an email when it's approved or declined.</p>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="text-sm">
            <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">Leave type</span>
            <select value={leaveTypeId} onChange={e => { setLeaveTypeId(e.target.value); setSent(null); }} className="w-full px-3 py-2 border border-gray-300 rounded-lg">
              <option value="">Choose…</option>
              {leaveTypes.map(lt => <option key={lt.leave_type_id} value={lt.leave_type_id}>{lt.name}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">First day</span>
            <input type="date" min={today} value={start} onChange={e => { setStart(e.target.value); if (!end || end < e.target.value) setEnd(e.target.value); setSent(null); }} className="w-full px-3 py-2 border border-gray-300 rounded-lg" />
          </label>
          <label className="text-sm">
            <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">Last day</span>
            <input type="date" min={start || today} value={end} onChange={e => { setEnd(e.target.value); setSent(null); }} className="w-full px-3 py-2 border border-gray-300 rounded-lg" />
          </label>
        </div>

        {start && end && end < start && <p className="text-sm text-red-700 mt-2">The last day is before the first day.</p>}
        {start && start < today && <p className="text-sm text-red-700 mt-2">Leave can't start in the past.</p>}
        {datesValid && <p className="text-sm text-gray-600 mt-2">{daysBetween(start, end)} day{daysBetween(start, end) === 1 ? '' : 's'}: {formatLeaveRange(start, end)}</p>}

        {overlapping.length > 0 && (
          <p className="text-sm text-red-700 mt-2">
            You already have a request for some of these days ({overlapping.map(r => formatLeaveRange(r.start_date, r.end_date)).join(', ')}). Withdraw it below first if you want to change it.
          </p>
        )}

        {loadingCounts && <p className="text-sm text-gray-500 mt-3 flex items-center gap-2"><Loader size={14} className="animate-spin" /> Checking who else is away…</p>}

        {assessment && !loadingCounts && assessment.hasLimit && !assessment.showCalendar && (
          <p className="text-sm text-green-800 mt-3">There's room on all of these days.</p>
        )}

        {assessment?.showCalendar && !loadingCounts && countsWindow && (
          <div className={`mt-4 p-4 rounded-lg border ${assessment.overLimit ? 'bg-red-50 border-red-300' : 'bg-amber-50 border-amber-300'}`}>
            <p className={`text-sm font-semibold ${assessment.overLimit ? 'text-red-800' : 'text-amber-900'}`}>
              {blocked
                ? `On ${assessment.blockedDays.length === 1 ? 'one of these days' : `${assessment.blockedDays.length} of these days`}, the most ${who} who can be on leave at once (${worst.hard_max}) are already on approved leave, so this can't be sent. Choose other dates, or ask the rostering officer.`
                : assessment.overLimit
                  ? `Some of these days already have ${softMax} ${who} away, the most normally allowed. Moving your dates gives it the best chance of approval.`
                  : `You'd take the last place on some of these days (${softMax} ${who} can be away at once).`}
            </p>
            <p className="text-xs text-gray-700 mt-1 mb-3">
              Here's 3 weeks either side. Tap a day to start your request there, then tap its last day.{blocked ? '' : ' You can still send it as it is.'}
            </p>
            <LeaveCalendar
              from={countsWindow.from}
              to={countsWindow.to}
              counts={counts}
              requestStart={start}
              requestEnd={end}
              onDayClick={handleCalendarDay}
              today={today}
            />
            <p className="text-xs text-gray-600 mt-2">{picking === 'end' ? 'Now tap the last day of your leave.' : 'Tap a day to move the start of your request.'}</p>
          </div>
        )}

        {needsReason && !loadingCounts && (
          <label className="block mt-4 text-sm">
            <span className="block text-xs font-semibold text-red-800 uppercase mb-1">Reason (needed when over the limit)</span>
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} placeholder="e.g. my wedding; travel booked last year" className="w-full px-3 py-2 border border-red-300 rounded-lg" />
          </label>
        )}

        <label className="block mt-4 text-sm">
          <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">Note for the rostering officer (optional)</span>
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} className="w-full px-3 py-2 border border-gray-300 rounded-lg" />
        </label>

        <button
          onClick={submit}
          disabled={!canSubmit}
          className="mt-4 w-full px-4 py-2.5 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white font-semibold rounded-lg transition"
        >
          {submitting ? 'Sending…' : 'Send request'}
        </button>
        {leaveType && !countsTowardsCap && datesValid && (
          <p className="text-xs text-gray-500 mt-2">{leaveType.name} doesn't count towards the limit on how many can be away.</p>
        )}
      </div>

      <div className="bg-white rounded-lg shadow-sm p-6">
        <h2 className="text-lg font-bold text-gray-900 mb-3">Your requests</h2>
        {requests.length === 0 && <p className="text-sm text-gray-500">No leave requests yet.</p>}
        <div className="space-y-2">
          {requests.map(r => {
            const st = LEAVE_STATUS_STYLES[r.status] || LEAVE_STATUS_STYLES.pending;
            return (
              <div key={r.leave_request_id} className="p-3 border border-gray-200 rounded-lg">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-gray-900">{r.leave_types?.name || 'Leave'} · {formatLeaveRange(r.start_date, r.end_date)}</p>
                    <p className="text-xs text-gray-500">{daysBetween(r.start_date, r.end_date)} day{daysBetween(r.start_date, r.end_date) === 1 ? '' : 's'}</p>
                  </div>
                  <span className={`text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${st.classes}`}>{st.label}</span>
                </div>
                {r.decision_note && <p className="text-sm text-gray-700 mt-2">Officer's note: {r.decision_note}</p>}
                {r.status === 'pending' && (
                  <button onClick={() => withdraw(r)} className="mt-2 text-xs font-semibold text-red-700 hover:underline">Withdraw</button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
