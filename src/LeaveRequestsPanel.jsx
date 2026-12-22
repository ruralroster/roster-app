import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ChevronLeft, ChevronRight, Loader, Plus, X } from 'lucide-react';
import {
  getDepartmentLeaveRequests,
  getDepartmentLeaveDays,
  getLeaveLimitCounts,
  getLeaveGroupLimits,
  getLeaveLimitOverrides,
  addApprovedLeave,
  decideLeaveRequest,
  getStaffBookingsInRange,
  deleteStaffAssignment,
  getLeaveRequestsEmail,
  saveLeaveRequestsEmail,
  getStaffLeaveDays,
} from './supabaseClient';
import LeaveCalendar from './LeaveCalendar';
import LeaveLimitsSettings from './LeaveLimitsSettings';
import {
  assessLeaveRequest,
  leaveCalendarWindow,
  daysBetween,
  formatLeaveRange,
  LEAVE_STATUS_STYLES,
  addDays,
  dateRange,
  mondayOf,
  monthGridRange,
  buildLeaveCalendar,
  RANK_DAY_STYLES,
  mergeLimitCounts,
  isHardLimitError,
  limitSummary,
  worstRankDayStatus,
} from './leavePlanning';
import { leaveBlockHoursPerDay } from './fteFortnight';

const fmtDay = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const isWeekend = (s) => { const dow = new Date(`${s}T00:00:00`).getDay(); return dow === 0 || dow === 6; };

const GRID_DAYS = 42; // six weeks
const VIEWS = [
  { key: 'grid', label: 'Staff × days' },
  { key: 'month', label: 'Month' },
  { key: 'list', label: 'List' },
];
const VIEW_STORAGE_KEY = 'rstar.leaveView';

// Settings > Staff & Contacts > Leave Requests (officer), three ways:
//   Staff × days - a row per person grouped by rank, six weeks across, with
//                  an "Away" row per rank, and one for all senior and all
//                  junior staff, shaded at / over their soft and hard limits.
//   Month        - a month calendar listing who's away each day.
//   List         - the requests waiting, one card each.
// Approved leave is solid purple, requests waiting are dashed; tapping a
// request opens its card (who else is away, shifts they're booked on,
// Approve / Decline). Approving writes the days as leave
// (decide_leave_request), so they can't be rostered, and offers to take the
// person off shifts they're already on. The person is emailed either way.
// Leave limits (soft and hard, per rank and for senior / junior staff) are
// set here too; see LeaveLimitsSettings. Approving or adding leave over a
// hard limit needs a reason, which the database checks and logs.
export default function LeaveRequestsPanel({ departmentId, staff = [], staffRanks = [], leaveTypes = [], onChanged, onRanksChanged }) {
  const [view, setView] = useState(() => localStorage.getItem(VIEW_STORAGE_KEY) || 'grid');
  const [requests, setRequests] = useState([]);
  const [leaveDays, setLeaveDays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [email, setEmail] = useState('');
  const [emailState, setEmailState] = useState(null);
  const [showEmail, setShowEmail] = useState(false);
  const [showLimits, setShowLimits] = useState(false);
  const [groupLimits, setGroupLimits] = useState([]);
  const [overrides, setOverrides] = useState([]);
  const [showDecided, setShowDecided] = useState(false);
  const [gridStart, setGridStart] = useState(() => mondayOf(todayStr()));
  const [monthCursor, setMonthCursor] = useState(() => todayStr());
  const [openRequestId, setOpenRequestId] = useState(null);
  const [openLeave, setOpenLeave] = useState(null); // { staff, date }
  const [addLeave, setAddLeave] = useState(null); // { staffId, date } for the Add leave form

  const range = useMemo(() => {
    if (view === 'month') { const m = monthGridRange(monthCursor); return { from: m.from, to: m.to }; }
    return { from: gridStart, to: addDays(gridStart, GRID_DAYS - 1) };
  }, [view, gridStart, monthCursor]);

  const chooseView = (v) => { setView(v); localStorage.setItem(VIEW_STORAGE_KEY, v); };

  const loadGroupLimits = useCallback(async () => {
    const { data, error: limitsError } = await getLeaveGroupLimits(departmentId);
    if (limitsError) { setError(`Couldn't load the leave limits: ${limitsError.message}`); return; }
    setGroupLimits(data);
  }, [departmentId]);

  const loadRequests = useCallback(async () => {
    const [reqRes, emailRes, overRes] = await Promise.all([
      getDepartmentLeaveRequests(departmentId),
      getLeaveRequestsEmail(departmentId),
      getLeaveLimitOverrides(departmentId),
    ]);
    if (reqRes.error) { setError(`Couldn't load leave requests: ${reqRes.error.message}`); return; }
    setRequests(reqRes.data);
    setEmail(emailRes.data || '');
    setOverrides(overRes.error ? [] : overRes.data);
  }, [departmentId]);

  const loadLeaveDays = useCallback(async () => {
    if (view === 'list') return;
    const { data, error: daysError } = await getDepartmentLeaveDays(departmentId, range.from, range.to);
    if (daysError) { setError(`Couldn't load leave: ${daysError.message}`); return; }
    setLeaveDays(data);
  }, [departmentId, view, range.from, range.to]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([loadRequests(), loadLeaveDays(), loadGroupLimits()]).then(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [loadRequests, loadLeaveDays, loadGroupLimits]);

  const afterDecision = async () => {
    setOpenRequestId(null);
    await Promise.all([loadRequests(), loadLeaveDays()]);
    onChanged?.();
  };

  const saveEmail = async () => {
    setEmailState('saving');
    const { error: saveError } = await saveLeaveRequestsEmail(departmentId, email);
    setEmailState(saveError ? saveError.message : 'saved');
  };

  const pending = requests.filter(r => r.status === 'pending');
  const decided = requests.filter(r => r.status !== 'pending').sort((a, b) => (b.decided_at || b.created_at).localeCompare(a.decided_at || a.created_at));
  const days = useMemo(() => dateRange(range.from, range.to), [range.from, range.to]);
  const calendar = useMemo(
    () => buildLeaveCalendar({ staff, leaveDays, requests, leaveTypes, ranks: staffRanks, groupLimits, days }),
    [staff, leaveDays, requests, leaveTypes, staffRanks, groupLimits, days],
  );
  const openRequest = requests.find(r => r.leave_request_id === openRequestId);
  const typeName = (id) => leaveTypes.find(t => t.leave_type_id === id)?.name || 'Leave';

  const onCellClick = (person, date) => {
    const c = calendar.cells[person.staff_id]?.[date];
    if (c?.pending) setOpenRequestId(c.pending.requestId);
    else if (c?.approved) setOpenLeave({ person, date });
    else setAddLeave({ staffId: person.staff_id, date });
  };
  const onAddLeave = (date) => setAddLeave({ staffId: '', date: date || todayStr() });

  const afterAddLeave = async () => {
    setAddLeave(null);
    await Promise.all([loadLeaveDays(), loadRequests()]);
    onChanged?.();
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
          {VIEWS.map(v => (
            <button
              key={v.key}
              onClick={() => chooseView(v.key)}
              className={`px-3 py-1.5 text-sm font-semibold ${view === v.key ? 'bg-violet-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <button onClick={() => onAddLeave()} className="inline-flex items-center gap-1 px-3 py-1.5 bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold rounded-lg">
            <Plus size={14} /> Add leave
          </button>
          <button onClick={() => setShowLimits(v => !v)} className="text-xs font-semibold text-blue-700 hover:underline">
            {showLimits ? 'Hide leave limits' : 'Leave limits'}
          </button>
          <button onClick={() => setShowEmail(v => !v)} className="text-xs font-semibold text-blue-700 hover:underline">
            {showEmail ? 'Hide' : 'Where requests are emailed'}
          </button>
        </div>
      </div>

      {showLimits && (
        <div className="mb-4 p-3 bg-violet-50 border border-violet-200 rounded-lg">
          <LeaveLimitsSettings
            departmentId={departmentId}
            staffRanks={staffRanks}
            groupLimits={groupLimits}
            onRanksChanged={onRanksChanged}
            onGroupLimitsChanged={loadGroupLimits}
          />
        </div>
      )}

      {showEmail && (
        <div className="mb-4 p-3 bg-violet-50 border border-violet-200 rounded-lg text-sm">
          <label className="block text-xs font-semibold text-violet-900 uppercase mb-1">Leave requests go to</label>
          <div className="flex gap-2">
            <input type="email" value={email} onChange={e => { setEmail(e.target.value); setEmailState(null); }} placeholder="rostering@health.qld.gov.au" className="flex-1 px-3 py-2 border border-gray-300 rounded-lg" />
            <button onClick={saveEmail} disabled={emailState === 'saving'} className="px-3 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white rounded-lg font-medium">Save</button>
          </div>
          <p className="text-xs text-gray-600 mt-1">
            {emailState === 'saved' ? 'Saved. ' : emailState && emailState !== 'saving' ? `Couldn't save: ${emailState}. ` : ''}
            Each new request is emailed here, with a link back to this screen. Left blank, every officer in the department gets it. Set how many can be away at once in Leave limits, and which leave types count in Leave Types.
          </p>
        </div>
      )}

      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-300 rounded-lg flex gap-2 items-start">
          <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}

      {pending.length > 0 && view !== 'list' && (
        <div className="mb-3 p-2 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 flex flex-wrap gap-x-3 gap-y-1 items-center">
          <span className="font-semibold">{pending.length} waiting:</span>
          {pending.map(r => (
            <button key={r.leave_request_id} onClick={() => setOpenRequestId(r.leave_request_id)} className="underline hover:no-underline">
              {r.staff?.name} {fmtDay(r.start_date)}{r.end_date !== r.start_date ? `–${fmtDay(r.end_date)}` : ''}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-gray-500 flex items-center gap-2"><Loader size={14} className="animate-spin" /> Loading…</p>
      ) : view === 'grid' ? (
        <LeaveGrid
          days={days}
          calendar={calendar}
          onCellClick={onCellClick}
          onPrev={() => setGridStart(addDays(gridStart, -28))}
          onNext={() => setGridStart(addDays(gridStart, 28))}
          onToday={() => setGridStart(mondayOf(todayStr()))}
        />
      ) : view === 'month' ? (
        <LeaveMonth
          month={monthGridRange(monthCursor).month}
          days={days}
          calendar={calendar}
          onCellClick={onCellClick}
          onAddLeave={onAddLeave}
          onPrev={() => setMonthCursor(addDays(`${monthGridRange(monthCursor).month}-01`, -1))}
          onNext={() => setMonthCursor(addDays(`${monthGridRange(monthCursor).month}-01`, 32))}
          onToday={() => setMonthCursor(todayStr())}
        />
      ) : (
        <>
          <h3 className="text-sm font-bold text-gray-900 mb-2">Waiting for a decision ({pending.length})</h3>
          {pending.length === 0 && <p className="text-sm text-gray-500 mb-4">Nothing waiting.</p>}
          <div className="space-y-3 mb-6">
            {pending.map(r => (
              <PendingRequest key={r.leave_request_id} request={r} departmentId={departmentId} onDone={afterDecision} />
            ))}
          </div>

          <button onClick={() => setShowDecided(v => !v)} className="text-sm font-semibold text-blue-700 hover:underline">
            {showDecided ? 'Hide' : 'Show'} recent decisions ({decided.length})
          </button>
          {showDecided && (
            <div className="space-y-2 mt-2">
              {decided.map(r => {
                const st = LEAVE_STATUS_STYLES[r.status];
                return (
                  <div key={r.leave_request_id} className="p-2 border border-gray-200 rounded-lg flex items-center justify-between gap-2 text-sm">
                    <span>{r.staff?.name} · {r.leave_types?.code || 'Leave'} · {formatLeaveRange(r.start_date, r.end_date)}</span>
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${st.classes}`}>{st.label}</span>
                  </div>
                );
              })}
              <p className="text-xs text-gray-500">To change approved leave, use Staff and Availability → Review leave.</p>
            </div>
          )}

          {overrides.length > 0 && (
            <div className="mt-6">
              <h3 className="text-sm font-bold text-gray-900 mb-2">Approved over a hard limit (last 60 days)</h3>
              <div className="space-y-2">
                {overrides.map(o => (
                  <div key={o.override_id} className="p-2 border border-red-200 bg-red-50/40 rounded-lg text-sm">
                    <p className="text-gray-900">{o.staff?.name} · {formatLeaveRange(o.start_date, o.end_date)}</p>
                    <p className="text-xs text-gray-700"><span className="font-semibold">Reason:</span> {o.reason}</p>
                    <p className="text-xs text-gray-500">By {o.by?.name || 'an officer'}, {new Date(o.created_at).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {view !== 'list' && !loading && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-gray-600">
          <span className="flex items-center gap-1"><span className="inline-block w-4 h-3 rounded-sm bg-violet-500" /> Approved leave</span>
          <span className="flex items-center gap-1"><span className="inline-block w-4 h-3 rounded-sm bg-violet-100 border border-dashed border-violet-500" /> Waiting: tap to approve or decline</span>
          {['full', 'over', 'hard', 'breach'].map(k => (
            <span key={k} className="flex items-center gap-1"><span className={`inline-block w-4 h-3 rounded-sm ${RANK_DAY_STYLES[k].classes}`} /> {RANK_DAY_STYLES[k].label}</span>
          ))}
          <span>Soft limits count approved and waiting leave; hard limits count approved leave only. Only leave types that count towards the limits are counted. Tap an empty day to add leave that's already been approved.</span>
        </div>
      )}

      {openRequest && (
        <Modal onClose={() => setOpenRequestId(null)}>
          {openRequest.status === 'pending'
            ? <PendingRequest request={openRequest} departmentId={departmentId} onDone={afterDecision} />
            : <p className="text-sm">This request is {openRequest.status}.</p>}
        </Modal>
      )}

      {addLeave && (
        <Modal onClose={() => setAddLeave(null)}>
          <AddLeaveForm
            departmentId={departmentId}
            groups={calendar.groups}
            leaveTypes={leaveTypes}
            initialStaffId={addLeave.staffId}
            initialDate={addLeave.date}
            onDone={afterAddLeave}
            onCancel={() => setAddLeave(null)}
          />
        </Modal>
      )}

      {openLeave && (() => {
        const { person, date } = openLeave;
        const runs = calendar.cells[person.staff_id] || {};
        const typeId = runs[date]?.approved?.leaveTypeId;
        let start = date;
        while (runs[addDays(start, -1)]?.approved?.leaveTypeId === typeId) start = addDays(start, -1);
        let end = date;
        while (runs[addDays(end, 1)]?.approved?.leaveTypeId === typeId) end = addDays(end, 1);
        const atEdge = start === range.from || end === range.to;
        return (
          <Modal onClose={() => setOpenLeave(null)}>
            <p className="font-semibold text-gray-900">{person.name} <span className="text-sm font-normal text-gray-500">{person.rank}</span></p>
            <p className="text-sm text-gray-800 mt-1">{typeName(typeId)} · {formatLeaveRange(start, end)}{atEdge ? ' (may run on beyond what\'s shown)' : ''}</p>
            <p className="text-xs text-gray-500 mt-3">Approved leave. To change or remove it, use Staff and Availability → Review leave.</p>
          </Modal>
        );
      })()}
    </div>
  );
}

function Modal({ children, onClose }) {
  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-lg w-full max-w-xl max-h-[90vh] overflow-y-auto p-4 relative" onClick={e => e.stopPropagation()}>
        <button onClick={onClose} className="absolute top-2 right-2 p-1 text-gray-500 hover:text-gray-800" aria-label="Close"><X size={18} /></button>
        <div className="pr-6">{children}</div>
      </div>
    </div>
  );
}

function NavBar({ label, onPrev, onNext, onToday }) {
  return (
    <div className="flex items-center justify-between mb-2">
      <button onClick={onPrev} className="p-1.5 hover:bg-gray-100 rounded-lg" aria-label="Earlier"><ChevronLeft size={18} /></button>
      <div className="flex items-center gap-3">
        <p className="text-sm font-semibold text-gray-800">{label}</p>
        <button onClick={onToday} className="text-xs font-semibold text-blue-700 hover:underline">Today</button>
      </div>
      <button onClick={onNext} className="p-1.5 hover:bg-gray-100 rounded-lg" aria-label="Later"><ChevronRight size={18} /></button>
    </div>
  );
}

// One cell's look: approved solid purple, waiting dashed (approved wins if
// both, with a dot for the request). The code shows on the first day of a run.
// "3 Registrars away (1 waiting); soft limit 2, hard limit 3: At the soft limit"
function dayTitle(rd, who) {
  const limits = rd.max == null && rd.hardMax == null ? 'no limit' : limitSummary(rd.max, rd.hardMax);
  return `${rd.away} ${who} away${rd.pending ? ` (${rd.pending} waiting)` : ''}; ${limits}${rd.status !== 'ok' ? `: ${RANK_DAY_STYLES[rd.status].label}` : ''}`;
}

function leaveCellLook(c, prev) {
  if (c?.approved) {
    const first = prev?.approved?.leaveTypeId !== c.approved.leaveTypeId;
    return { classes: 'bg-violet-500 text-white', text: first ? c.approved.code : '', dot: !!c.pending };
  }
  if (c?.pending) {
    const first = prev?.pending?.requestId !== c.pending.requestId;
    return { classes: 'bg-violet-100 text-violet-900 border border-dashed border-violet-500', text: first ? c.pending.code : '', dot: false };
  }
  return null;
}

function LeaveGrid({ days, calendar, onCellClick, onPrev, onNext, onToday }) {
  const today = todayStr();
  const { groups, cells, rankDays, seniority = [], groupDays = {} } = calendar;
  if (groups.length === 0) return <p className="text-sm text-gray-500">No staff to show.</p>;
  const hasGroupLimit = seniority.some(sg => sg.max != null || sg.hardMax != null);
  return (
    <div>
      <NavBar label={formatLeaveRange(days[0], days[days.length - 1])} onPrev={onPrev} onNext={onNext} onToday={onToday} />
      <div className="overflow-x-auto border border-gray-200 rounded-lg">
        <table className="border-collapse text-[11px]">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-white min-w-[8rem]" />
              {days.map((d, i) => (
                <th key={d} className={`px-0 pt-1 font-semibold text-gray-500 text-left ${isWeekend(d) ? 'bg-gray-50' : ''}`}>
                  {(i === 0 || d.endsWith('-01')) ? new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { month: 'short' }) : ''}
                </th>
              ))}
            </tr>
            <tr className="border-b border-gray-200">
              <th className="sticky left-0 z-10 bg-white" />
              {days.map(d => {
                const date = new Date(`${d}T00:00:00`);
                return (
                  <th key={d} className={`w-7 min-w-[1.75rem] px-0 pb-1 text-center font-normal ${isWeekend(d) ? 'bg-gray-50' : ''} ${d === today ? 'text-blue-700 font-bold' : 'text-gray-600'}`}>
                    <div>{'MTWTFSS'[(date.getDay() + 6) % 7]}</div>
                    <div>{date.getDate()}</div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {hasGroupLimit && seniority.map(sg => (
              <tr key={`group-${sg.group}`} className="bg-violet-50 border-b border-violet-100">
                <td className="sticky left-0 z-10 bg-violet-50 px-2 py-1 font-bold text-violet-900 whitespace-nowrap">
                  All {sg.label.toLowerCase()} <span className="font-normal text-gray-500">({limitSummary(sg.max, sg.hardMax)})</span>
                </td>
                {days.map(d => {
                  const gd = groupDays[sg.group][d];
                  return (
                    <td key={d} title={dayTitle(gd, `${sg.label.toLowerCase()} staff`)}
                      className={`text-center font-semibold ${RANK_DAY_STYLES[gd.status].classes} ${gd.away === 0 ? 'text-gray-300' : ''}`}>
                      {gd.away}
                    </td>
                  );
                })}
              </tr>
            ))}
            {groups.map(g => (
              <React.Fragment key={g.rank}>
                <tr className="bg-gray-100">
                  <td className="sticky left-0 z-10 bg-gray-100 px-2 py-1 font-bold text-gray-800 whitespace-nowrap">
                    {g.rank} <span className="font-normal text-gray-500">({limitSummary(g.max, g.hardMax)})</span>
                  </td>
                  {days.map(d => {
                    const rd = rankDays[g.rank][d];
                    return (
                      <td key={d} title={dayTitle(rd, `${g.rank}s`)}
                        className={`text-center font-semibold ${RANK_DAY_STYLES[rd.status].classes} ${rd.away === 0 ? 'text-gray-300' : ''}`}>
                        {rd.away}
                      </td>
                    );
                  })}
                </tr>
                {g.staff.map(person => (
                  <tr key={person.staff_id} className="border-b border-gray-100">
                    <td className="sticky left-0 z-10 bg-white px-2 py-0.5 whitespace-nowrap text-gray-800 max-w-[10rem] truncate" title={person.name}>{person.name}</td>
                    {days.map((d, i) => {
                      const c = cells[person.staff_id]?.[d];
                      const look = leaveCellLook(c, i > 0 ? cells[person.staff_id]?.[days[i - 1]] : null);
                      return (
                        <td key={d} className={`p-0 h-6 ${isWeekend(d) ? 'bg-gray-50' : ''}`}>
                          {!look && (
                            <button
                              onClick={() => onCellClick(person, d)}
                              title={`Add leave for ${person.name} from ${fmtDay(d)}`}
                              aria-label={`Add leave for ${person.name} from ${fmtDay(d)}`}
                              className="w-full h-5 hover:bg-violet-100"
                            />
                          )}
                          {look && (
                            <button
                              onClick={() => onCellClick(person, d)}
                              title={`${person.name}: ${c.approved ? `${c.approved.code} (approved)` : `${c.pending.code} (waiting)`} ${fmtDay(d)}`}
                              className={`relative w-full h-5 text-[10px] font-bold leading-5 overflow-visible whitespace-nowrap text-left pl-0.5 ${look.classes}`}
                            >
                              {look.text}
                              {look.dot && <span className="absolute top-0 right-0 w-1.5 h-1.5 rounded-full bg-amber-400" />}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LeaveMonth({ month, days, calendar, onCellClick, onAddLeave, onPrev, onNext, onToday }) {
  const today = todayStr();
  const { groups, cells, rankDays, seniority = [], groupDays = {} } = calendar;
  const label = new Date(`${month}-01T00:00:00`).toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  return (
    <div>
      <NavBar label={label} onPrev={onPrev} onNext={onNext} onToday={onToday} />
      <div className="grid grid-cols-7 gap-1">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(l => (
          <div key={l} className="text-center text-xs font-bold text-gray-500 py-1">{l}</div>
        ))}
        {days.map(d => {
          const inMonth = d.startsWith(month);
          const flagged = [
            ...seniority.map(sg => ({ key: `group-${sg.group}`, name: `All ${sg.label.toLowerCase()}`, rd: groupDays[sg.group][d] })),
            ...groups.map(g => ({ key: g.rank, name: g.rank, rd: rankDays[g.rank][d] })),
          ].filter(({ rd }) => rd.status !== 'ok');
          const worst = worstRankDayStatus(flagged.map(f => f.rd.status));
          const away = groups.flatMap(g => g.staff
            .map(person => ({ person, c: cells[person.staff_id]?.[d] }))
            .filter(({ c }) => c?.approved || c?.pending));
          return (
            <div key={d} className={`min-h-[5.5rem] p-1 rounded-md border text-xs ${inMonth ? 'border-gray-200' : 'border-gray-100 opacity-50'} ${worst !== 'ok' ? RANK_DAY_STYLES[worst].classes : isWeekend(d) ? 'bg-gray-50' : 'bg-white'}`}>
              <div className="flex items-center justify-between">
                <span className={`font-bold ${d === today ? 'text-blue-700' : 'text-gray-700'}`}>{Number(d.slice(8))}</span>
                <button onClick={() => onAddLeave(d)} title={`Add leave from ${fmtDay(d)}`} aria-label={`Add leave from ${fmtDay(d)}`} className="p-0.5 rounded text-gray-400 hover:text-violet-700 hover:bg-violet-100">
                  <Plus size={12} />
                </button>
              </div>
              {flagged.map(({ key, name, rd }) => (
                <div key={key} title={dayTitle(rd, name)} className="text-[10px] font-semibold leading-tight">{name} {rd.away}/{rd.max ?? rd.hardMax}{rd.status === 'hard' || rd.status === 'breach' ? ' (hard)' : ''}</div>
              ))}
              <div className="mt-0.5 space-y-0.5">
                {away.map(({ person, c }) => (
                  <button
                    key={person.staff_id}
                    onClick={() => onCellClick(person, d)}
                    title={`${person.name} (${person.rank}): ${c.approved ? `${c.approved.code} approved` : `${c.pending.code} waiting`}`}
                    className={`block w-full text-left truncate px-1 rounded text-[10px] leading-4 ${c.approved ? 'bg-violet-500 text-white' : 'bg-violet-100 text-violet-900 border border-dashed border-violet-500'}`}
                  >
                    {person.name.split(' ').slice(-1)[0]} {c.approved ? c.approved.code : c.pending.code}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// "the soft limit of 2" / "the hard limit of 3", for a mergeLimitCounts day.
function limitText(w, hard = false) {
  if (!w) return 'the limit';
  if (hard || w.max_on_leave == null) return `the hard limit of ${w.hard_max}`;
  return `the soft limit of ${w.max_on_leave}`;
}
const dayList = (days) => `${days.slice(0, 5).map(fmtDay).join(', ')}${days.length > 5 ? '…' : ''}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Add leave straight from the calendar, for leave already approved (e.g.
// before Rstar): saved by add_approved_leave like Staff and Availability >
// Add leave (every day unavailable with the type, the person's FTE share of
// hours each day). Before saving it shows whether it takes their rank or
// seniority group to or over a limit, any leave it replaces, and shifts
// they're booked on (taken off if ticked). Over a hard limit it needs a
// reason, which is logged.
function AddLeaveForm({ departmentId, groups, leaveTypes, initialStaffId, initialDate, onDone, onCancel }) {
  const people = groups.flatMap(g => g.staff);
  const [staffId, setStaffId] = useState(initialStaffId || '');
  const [leaveTypeId, setLeaveTypeId] = useState('');
  const [start, setStart] = useState(initialDate || '');
  const [end, setEnd] = useState(initialDate || '');
  const [check, setCheck] = useState(null); // { counts, bookings, existing }
  const [checking, setChecking] = useState(false);
  const [removeBookings, setRemoveBookings] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [raceBlocked, setRaceBlocked] = useState(false);

  const person = people.find(p => p.staff_id === staffId);
  const type = leaveTypes.find(t => t.leave_type_id === leaveTypeId);
  const datesValid = start && end && end >= start && daysBetween(start, end) <= 366;

  useEffect(() => {
    if (!person || !datesValid) { setCheck(null); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      setChecking(true);
      const [countsRes, bookRes, leaveRes] = await Promise.all([
        getLeaveLimitCounts(departmentId, person.staff_id, start, end),
        getStaffBookingsInRange(person.staff_id, start, end),
        getStaffLeaveDays(person.staff_id, start),
      ]);
      if (cancelled) return;
      setChecking(false);
      const failed = countsRes.error || bookRes.error || leaveRes.error;
      if (failed) { setError(`Couldn't check this leave: ${failed.message}`); return; }
      setError(null);
      setCheck({ counts: mergeLimitCounts(countsRes.data), bookings: bookRes.data, existing: leaveRes.data.filter(r => r.date <= end) });
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [departmentId, person, start, end, datesValid]);

  const assessment = check && type?.counts_towards_cap ? assessLeaveRequest(check.counts, start, end) : null;
  // Adding (not asking): a hard limit already reached on approved leave is
  // broken; otherwise the soft limit goes over on a day already at it, and
  // is reached on a day one short.
  const blockedDays = assessment?.blockedDays || [];
  const overDays = assessment?.fullDays || [];
  const fillDays = assessment?.lastDays || [];
  const needsOverride = blockedDays.length > 0 || raceBlocked;
  const worstOf = (state) => check?.counts.find(c => c.day >= start && c.day <= end && c.state === state);

  const save = async () => {
    setSaving(true);
    setError(null);
    const { error: saveError } = await addApprovedLeave({
      staffId: person.staff_id,
      leaveTypeId,
      startDate: start,
      endDate: end,
      hoursPerDay: leaveBlockHoursPerDay(person.fte),
      overrideReason: needsOverride ? overrideReason : null,
    });
    if (saveError) {
      setSaving(false);
      if (isHardLimitError(saveError)) {
        setRaceBlocked(true);
        setError(`${saveError.message} Give a reason below to add it anyway.`);
      } else {
        setError(`Couldn't add the leave: ${saveError.message}`);
      }
      return;
    }
    if (removeBookings) {
      for (const b of check?.bookings || []) {
        const { error: delError } = await deleteStaffAssignment(b.assignment_id);
        if (delError) { setSaving(false); setError(`Leave added, but couldn't take them off ${fmtDay(b.date)}: ${delError.message}`); return; }
      }
    }
    setSaving(false);
    onDone();
  };

  return (
    <div>
      <h3 className="text-lg font-bold text-gray-900">Add leave</h3>
      <p className="text-xs text-gray-600 mb-3">For leave that's already approved. It goes straight on: they can't be rostered on these days, and it counts towards their FTE.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
        <label>
          <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">Person</span>
          <select value={staffId} onChange={e => setStaffId(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg">
            <option value="">Choose…</option>
            {groups.map(g => (
              <optgroup key={g.rank} label={g.rank}>
                {g.staff.map(p => <option key={p.staff_id} value={p.staff_id}>{p.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">Leave type</span>
          <select value={leaveTypeId} onChange={e => setLeaveTypeId(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg">
            <option value="">Choose…</option>
            {leaveTypes.map(t => <option key={t.leave_type_id} value={t.leave_type_id}>{t.code} · {t.name}</option>)}
          </select>
        </label>
        <label>
          <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">First day</span>
          <input type="date" value={start} onChange={e => { setStart(e.target.value); if (!end || end < e.target.value) setEnd(e.target.value); }} className="w-full px-3 py-2 border border-gray-300 rounded-lg" />
        </label>
        <label>
          <span className="block text-xs font-semibold text-gray-600 uppercase mb-1">Last day</span>
          <input type="date" min={start} value={end} onChange={e => setEnd(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg" />
        </label>
      </div>

      {start && end && end < start && <p className="text-sm text-red-700 mt-2">The last day is before the first day.</p>}
      {datesValid && person && (
        <p className="text-sm text-gray-700 mt-2">
          {daysBetween(start, end)} day{daysBetween(start, end) === 1 ? '' : 's'}: {formatLeaveRange(start, end)}
          {` · counts ${Math.round(leaveBlockHoursPerDay(person.fte) * daysBetween(start, end) * 10) / 10} hours towards FTE`}
        </p>
      )}
      {checking && <p className="text-sm text-gray-500 mt-2 flex items-center gap-2"><Loader size={14} className="animate-spin" /> Checking…</p>}

      {check && !checking && (
        <div className="mt-2 space-y-1 text-sm">
          {blockedDays.length > 0 && (
            <p className="text-red-800 font-semibold">{worstOf('blocked')?.who || 'Staff'} are already at {limitText(worstOf('blocked'), true)} on {plural(blockedDays.length, 'day')} ({dayList(blockedDays)}). Adding this goes over it.</p>
          )}
          {overDays.length > 0 && (
            <p className="text-red-800">Takes {worstOf('full')?.who || 'staff'} over {limitText(worstOf('full'))} on {plural(overDays.length, 'day')} ({dayList(overDays)}).</p>
          )}
          {fillDays.length > 0 && (
            <p className="text-amber-800">Takes {worstOf('last')?.who || 'staff'} to {limitText(worstOf('last'))} on {plural(fillDays.length, 'day')}.</p>
          )}
          {type && !type.counts_towards_cap && <p className="text-xs text-gray-500">{type.name} doesn't count towards the leave limits.</p>}
          {check.existing.length > 0 && (
            <p className="text-amber-800">Already on leave on {check.existing.length} of these days; saving changes them to {type?.code || 'this type'}.</p>
          )}
          {check.bookings.length > 0 && (
            <label className="flex items-start gap-2 text-amber-900">
              <input type="checkbox" className="mt-1" checked={removeBookings} onChange={e => setRemoveBookings(e.target.checked)} />
              <span>
                Take them off the {check.bookings.length} shift{check.bookings.length === 1 ? '' : 's'} they're booked on
                ({check.bookings.slice(0, 6).map(b => `${fmtDay(b.date)}${b.locations?.name ? ` ${b.locations.name}` : ''}`).join('; ')}{check.bookings.length > 6 ? '…' : ''}). The places are left empty to fill or offer.
              </span>
            </label>
          )}
        </div>
      )}

      {needsOverride && (
        <label className="block mt-3 text-sm">
          <span className="block text-xs font-semibold text-red-800 uppercase mb-1">Reason for going over the hard limit</span>
          <input value={overrideReason} onChange={e => setOverrideReason(e.target.value)} placeholder="e.g. compassionate leave, cover arranged" className="w-full px-3 py-2 border border-red-300 rounded-lg" />
          <span className="block text-xs text-gray-500 mt-1">Saved with your name, and shown in the List view.</span>
        </label>
      )}

      {error && <p className="text-sm text-red-700 mt-2">{error}</p>}

      <div className="flex gap-2 mt-4">
        <button onClick={save} disabled={!person || !type || !datesValid || checking || !check || saving || (needsOverride && !overrideReason.trim())} className="flex-1 px-4 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white font-semibold rounded-lg">
          {saving ? 'Saving…' : needsOverride ? 'Add leave anyway' : 'Add leave'}
        </button>
        <button onClick={onCancel} className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 font-semibold rounded-lg">Cancel</button>
      </div>
    </div>
  );
}

function PendingRequest({ request: r, departmentId, onDone }) {
  const [counts, setCounts] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [showCalendar, setShowCalendar] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [raceBlocked, setRaceBlocked] = useState(false);

  const rank = r.staff?.rank;
  const countsTowardsCap = !!r.leave_types?.counts_towards_cap;
  const win = leaveCalendarWindow(r.start_date, r.end_date);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [countsRes, bookRes] = await Promise.all([
        getLeaveLimitCounts(departmentId, r.staff_id, win.from, win.to),
        getStaffBookingsInRange(r.staff_id, r.start_date, r.end_date),
      ]);
      if (cancelled) return;
      if (countsRes.error) setError(`Couldn't load who else is away: ${countsRes.error.message}`);
      setCounts(mergeLimitCounts(countsRes.data || []));
      setBookings(bookRes.data || []);
    })();
    return () => { cancelled = true; };
  }, [departmentId, r.staff_id, r.start_date, r.end_date, win.from, win.to]);

  const assessment = counts ? assessLeaveRequest(counts, r.start_date, r.end_date) : null;
  const needsOverride = countsTowardsCap && (!!assessment?.blocked || raceBlocked);
  const busiestCount = assessment?.busiest && counts?.find(c => c.day === assessment.busiest.day);
  const blockedCount = assessment?.blocked && counts?.find(c => c.day === assessment.blockedDays[0]);

  const decide = async (approve) => {
    let removeBookings = false;
    if (approve && bookings.length) {
      removeBookings = window.confirm(
        `${r.staff?.name} is booked on ${bookings.length} shift${bookings.length === 1 ? '' : 's'} during this leave:\n\n${bookings.map(b => `${fmtDay(b.date)}: ${[b.locations?.name, b.shifts?.name].filter(Boolean).join(' · ') || 'a shift'}`).join('\n')}\n\nOK takes them off those shifts (the places are left empty to fill or offer). Cancel approves the leave and leaves the bookings for you to sort out.`,
      );
    } else if (!approve && !window.confirm(`Decline ${r.staff?.name}'s ${r.leave_types?.name || 'leave'} request for ${formatLeaveRange(r.start_date, r.end_date)}? They'll be emailed${note.trim() ? ' with your note' : ''}.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    const { error: decideError } = await decideLeaveRequest(
      r.leave_request_id, approve, note, approve ? leaveBlockHoursPerDay(r.staff?.fte) : null,
      approve && needsOverride ? overrideReason : null,
    );
    if (decideError) {
      setBusy(false);
      if (approve && isHardLimitError(decideError)) {
        setRaceBlocked(true);
        setError(`${decideError.message} Give a reason below to approve it anyway.`);
      } else {
        setError(`Couldn't ${approve ? 'approve' : 'decline'}: ${decideError.message}`);
      }
      return;
    }
    if (removeBookings) {
      for (const b of bookings) {
        const { error: delError } = await deleteStaffAssignment(b.assignment_id);
        if (delError) { setBusy(false); setError(`Approved, but couldn't take them off ${fmtDay(b.date)}: ${delError.message}`); return; }
      }
    }
    setBusy(false);
    onDone();
  };

  return (
    <div className={`p-4 border rounded-lg ${countsTowardsCap && assessment?.overLimit ? 'border-red-300 bg-red-50/40' : 'border-gray-200'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-gray-900">{r.staff?.name} <span className="text-sm font-normal text-gray-500">{rank}</span></p>
          <p className="text-sm text-gray-800">{r.leave_types?.name || 'Leave (type deleted)'} · {formatLeaveRange(r.start_date, r.end_date)} · {daysBetween(r.start_date, r.end_date)} day{daysBetween(r.start_date, r.end_date) === 1 ? '' : 's'}</p>
          <p className="text-xs text-gray-500">Asked {new Date(r.created_at).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}</p>
        </div>
        {assessment && countsTowardsCap && assessment.hasLimit && (
          <span className={`text-xs font-semibold px-2 py-1 rounded-full ${assessment.blocked ? 'bg-red-600 text-white' : assessment.overLimit ? 'bg-red-100 text-red-900' : assessment.showCalendar ? 'bg-amber-100 text-amber-900' : 'bg-green-100 text-green-900'}`}>
            {assessment.blocked ? 'Over the hard limit' : assessment.overLimit ? 'Over the soft limit' : assessment.showCalendar ? 'Takes the last place' : 'Within the limits'}
          </span>
        )}
      </div>

      {r.note && <p className="text-sm text-gray-700 mt-2"><span className="font-semibold">Note:</span> {r.note}</p>}
      {r.over_limit_reason && <p className="text-sm text-red-800 mt-1"><span className="font-semibold">Reason for going over:</span> {r.over_limit_reason}</p>}

      {counts === null ? (
        <p className="text-xs text-gray-500 mt-2">Checking who else is away…</p>
      ) : (
        <>
          {countsTowardsCap && blockedCount && (
            <p className="text-sm text-red-800 font-semibold mt-2">
              {blockedCount.who} are already at {limitText(blockedCount, true)} on approved leave on {plural(assessment.blockedDays.length, 'day')} ({dayList(assessment.blockedDays)}). Approving this goes over it.
            </p>
          )}
          {countsTowardsCap && busiestCount && !blockedCount && (
            <p className="text-sm text-gray-700 mt-2">
              Busiest day: {fmtDay(busiestCount.day)}, {assessment.busiest.away} other {busiestCount.who} away ({limitSummary(busiestCount.max_on_leave, busiestCount.hard_max)}).
            </p>
          )}
          {!countsTowardsCap && <p className="text-xs text-gray-500 mt-2">This leave type doesn't count towards the leave limits.</p>}
          {bookings.length > 0 && (
            <p className="text-sm text-amber-800 mt-1">Already booked on {bookings.length} shift{bookings.length === 1 ? '' : 's'} in this period: {bookings.map(b => fmtDay(b.date)).join(', ')}.</p>
          )}
          {counts.length > 0 && (
            <button onClick={() => setShowCalendar(v => !v)} className="mt-2 text-xs font-semibold text-blue-700 hover:underline">
              {showCalendar ? 'Hide' : 'Show'} the 3 weeks either side
            </button>
          )}
          {showCalendar && (
            <div className="mt-2">
              <LeaveCalendar from={win.from} to={win.to} counts={counts} requestStart={r.start_date} requestEnd={r.end_date} requestLabel="This request" />
            </div>
          )}
        </>
      )}

      {error && <p className="text-sm text-red-700 mt-2">{error}</p>}

      {needsOverride && (
        <input
          value={overrideReason}
          onChange={e => setOverrideReason(e.target.value)}
          placeholder="Reason to approve over the hard limit (needed to approve; saved with your name)"
          aria-label="Reason to approve over the hard limit"
          className="mt-3 w-full px-3 py-2 border border-red-300 rounded-lg text-sm"
        />
      )}

      <div className="mt-3 flex flex-col sm:flex-row gap-2">
        <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note to them (optional)" className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm" />
        <div className="flex gap-2">
          <button onClick={() => decide(true)} disabled={busy || counts === null || !r.leave_type_id || (needsOverride && !overrideReason.trim())} className="px-4 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white font-semibold rounded-lg text-sm">{needsOverride ? 'Approve anyway' : 'Approve'}</button>
          <button onClick={() => decide(false)} disabled={busy} className="px-4 py-2 bg-red-100 hover:bg-red-200 disabled:opacity-50 text-red-900 font-semibold rounded-lg text-sm">Decline</button>
        </div>
      </div>
    </div>
  );
}
