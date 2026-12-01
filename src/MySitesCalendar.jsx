import React, { useEffect, useState } from 'react';
import { AlertCircle, ChevronLeft, ChevronRight, Loader, List, CalendarDays, X } from 'lucide-react';
import { supabase } from './supabaseClient';
import { toLocalDateStr } from './dateUtils';
import { getMondayOfWeek } from './payrollExport';
import { crossSiteProblems, siteHue } from './mySites';

// The staff app's "All my sites" (Week tab): a fortnight of someone's
// shifts, leave and on call at every Rstar site they're staff at, each in
// its site's colour, with a warning for under 10 hours' rest between
// sites. Export button is rendered by the parent below the starred section.
const hhmm = (t) => (t || '').slice(0, 5);
const addDays = (dateStr, n) => {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return toLocalDateStr(d);
};
const dayLabel = (dateStr) => new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });

const pillStyle = (name) => {
  const h = siteHue(name);
  return { background: `hsl(${h} 70% 94%)`, borderColor: `hsl(${h} 55% 60%)`, color: `hsl(${h} 60% 22%)` };
};

const shiftCode = (r) => {
  const l = (r.location_name || '').toLowerCase();
  if (l.includes('night aircraft')) return 'NA';
  if (l.includes('day 1') || l.includes('day1')) return 'D1';
  if (l.includes('day 2') || l.includes('day2')) return 'D2';
  if (l.includes('telehealth night')) return 'TN';
  if (l.includes('telehealth')) return 'TH';
  const h = r.start_time ? parseInt(r.start_time) : -1;
  if (h >= 18 || (h >= 0 && h < 6)) return 'N';
  if (h >= 12) return 'PM';
  if (h >= 6) return 'AM';
  return (r.location_name || r.department_name || '?').split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 3);
};

export default function MySitesCalendar({ sites, staffName, staffId }) {
  const [view, setView] = useState(() => { try { return localStorage.getItem('rstar-week-view') || 'list'; } catch { return 'list'; } });
  const setAndSaveView = (v) => { try { localStorage.setItem('rstar-week-view', v); } catch {} setView(v); };
  const [from, setFrom] = useState(() => toLocalDateStr(getMondayOfWeek(new Date())));
  const span = view === 'calendar' ? 28 : 14;
  const to = addDays(from, span - 1);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [hidden, setHidden] = useState(() => new Set());
  const [selectedDate, setSelectedDate] = useState(null);
  const [colleagues, setColleagues] = useState([]); // [{ shift: row, people: [{name, rank}] }]
  const [loadingColleagues, setLoadingColleagues] = useState(false);

  const toggleSite = (id) => setHidden(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const shownRows = (list) => list.filter(r => !hidden.has(r.department_id));

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    supabase.rpc('my_rostered_days', { p_from: addDays(from, -1), p_to: to, p_staff_id: staffId || null }).then(({ data, error: rpcError }) => {
      if (cancelled) return;
      setError(rpcError ? rpcError.message : null);
      setRows(data || []);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [from, to, staffId]);

  // Fetch colleagues for the selected date
  useEffect(() => {
    if (!selectedDate || !staffId) { setColleagues([]); return; }
    const dayShifts = shownRows(rows).filter(r => r.date === selectedDate && r.kind === 'shift');
    if (!dayShifts.length) { setColleagues([]); return; }
    setLoadingColleagues(true);
    Promise.all(dayShifts.map(shift =>
      supabase
        .from('staff_assignments')
        .select('staff_id, staff(name, rank), locations(name), shifts(start_time, end_time)')
        .eq('department_id', shift.department_id)
        .eq('date', selectedDate)
        .neq('staff_id', staffId)
    )).then(results => {
      setLoadingColleagues(false);
      setColleagues(dayShifts.map((shift, i) => ({
        shift,
        people: (results[i].data || []).filter(a => a.locations?.name === shift.location_name),
      })));
    });
  }, [selectedDate, rows, staffId]); // eslint-disable-line react-hooks/exhaustive-deps

  const problems = crossSiteProblems(rows).filter(p => p.second.date >= from);
  const days = Array.from({ length: span }, (_, i) => addDays(from, i));
  const todayStr = toLocalDateStr(new Date());

  const handleDayClick = (date) => {
    setSelectedDate(prev => prev === date ? null : date);
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-lg shadow-sm p-4 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-gray-900">{view === 'calendar' ? `${dayLabel(from)} – ${dayLabel(addDays(from, span - 1))}` : `${dayLabel(from)} – ${dayLabel(to)}`}</h2>
          <div className="flex flex-wrap gap-1 mt-1">
            {sites.map(s => {
              const off = hidden.has(s.department_id);
              return (
                <button
                  key={s.department_id}
                  onClick={() => toggleSite(s.department_id)}
                  aria-pressed={!off}
                  title={off ? `Show ${s.department_name}` : `Hide ${s.department_name}`}
                  className={`text-xs px-2 py-0.5 rounded-full border ${off ? 'bg-white text-gray-400 border-gray-300 line-through' : ''}`}
                  style={off ? undefined : pillStyle(s.department_name)}
                >
                  {s.department_name}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <div className="flex rounded-lg border border-gray-200 overflow-hidden mr-1">
            <button onClick={() => setAndSaveView('list')} aria-pressed={view === 'list'} title="List view" className={`p-1.5 ${view === 'list' ? 'bg-gray-100 text-gray-900' : 'text-gray-400 hover:text-gray-700'}`}><List size={16} /></button>
            <button onClick={() => setAndSaveView('calendar')} aria-pressed={view === 'calendar'} title="Calendar view" className={`p-1.5 ${view === 'calendar' ? 'bg-gray-100 text-gray-900' : 'text-gray-400 hover:text-gray-700'}`}><CalendarDays size={16} /></button>
          </div>
          <button onClick={() => { setFrom(addDays(from, -span)); setSelectedDate(null); }} className="p-2 hover:bg-gray-100 rounded-lg" aria-label="Previous"><ChevronLeft size={22} /></button>
          <button onClick={() => { setFrom(addDays(from, span)); setSelectedDate(null); }} className="p-2 hover:bg-gray-100 rounded-lg" aria-label="Next"><ChevronRight size={22} /></button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex gap-2 text-sm text-red-800"><AlertCircle size={16} className="flex-shrink-0 mt-0.5" />{error}</div>
      )}

      {problems.length > 0 && (
        <div className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-900 space-y-1">
          <p className="font-semibold flex items-center gap-1"><AlertCircle size={16} /> Under 10 hours' rest between sites</p>
          {problems.map((p, i) => (
            <p key={i} className="text-xs">
              {dayLabel(p.first.date)} {p.first.department_name} {hhmm(p.first.start_time)}–{hhmm(p.first.end_time)}, then {dayLabel(p.second.date)} {p.second.department_name} {hhmm(p.second.start_time)}–{hhmm(p.second.end_time)}{p.overlap ? ' (they overlap)' : ''}. Let both rostering officers know.
            </p>
          ))}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-8"><Loader className="animate-spin text-gray-400" /></div>
      ) : view === 'calendar' ? (
        <div className="bg-white rounded-lg shadow-sm p-4">
          <div className="grid grid-cols-7 gap-1 text-center">
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
              <div key={i} className="text-xs font-semibold text-gray-500 pb-1">{d}</div>
            ))}
            {days.map(date => {
              const items = shownRows(rows).filter(r => r.date === date);
              const isToday = date === todayStr;
              const isSelected = date === selectedDate;
              const dayNum = new Date(`${date}T00:00:00`).getDate();
              const shifts = items.filter(r => r.kind === 'shift');
              const hasLeave = items.some(r => r.kind === 'leave');
              return (
                <button
                  key={date}
                  onClick={() => handleDayClick(date)}
                  className={`flex flex-col items-center gap-0.5 pb-2 rounded-lg transition ${isSelected ? 'ring-2 ring-blue-400 bg-blue-50' : 'hover:bg-gray-50'}`}
                >
                  <div className={`w-7 h-7 flex items-center justify-center rounded-full text-xs font-semibold mb-0.5
                    ${isToday ? 'bg-blue-600 text-white' : 'text-gray-500'}`}>
                    {dayNum}
                  </div>
                  {shifts.map(r => (
                    <div key={r.ref_id} className="w-full text-[9px] font-bold leading-tight px-1 py-0.5 rounded" style={pillStyle(r.department_name)}>
                      {shiftCode(r)}
                    </div>
                  ))}
                  {hasLeave && <div className="w-full text-[9px] font-bold text-center px-1 py-0.5 rounded bg-orange-100 text-orange-700">LV</div>}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow-sm divide-y divide-gray-100">
          {days.map(date => {
            const items = shownRows(rows).filter(r => r.date === date);
            const isSelected = date === selectedDate;
            return (
              <button
                key={date}
                onClick={() => handleDayClick(date)}
                className={`w-full p-3 flex gap-3 text-left transition ${isSelected ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
              >
                <p className="w-24 flex-shrink-0 text-sm font-semibold text-gray-700">{dayLabel(date)}</p>
                <div className="flex-1 space-y-1">
                  {items.length === 0 && <p className="text-sm text-gray-400">—</p>}
                  {items.map(r => (
                    <div key={`${r.kind}-${r.ref_id}`} className="text-sm px-2 py-1 rounded border" style={pillStyle(r.department_name)}>
                      <span className="font-semibold">{r.department_name}</span>
                      {r.kind === 'leave' && <> · {r.leave_code}</>}
                      {r.kind === 'duty' && <> · {r.duty_label}{r.start_time && <> {hhmm(r.start_time)}–{hhmm(r.end_time)}</>}</>}
                      {r.kind === 'shift' && (
                        <> · {hhmm(r.start_time)}–{hhmm(r.end_time)}{r.location_name && <> · {r.location_name}</>}{r.activity_name && <> ({r.activity_name})</>}{r.on_call && ' · on call'}</>
                      )}
                    </div>
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Detail panel for selected day */}
      {selectedDate && (() => {
        const dayShifts = shownRows(rows).filter(r => r.date === selectedDate && r.kind === 'shift');
        const dayLeave = shownRows(rows).filter(r => r.date === selectedDate && r.kind === 'leave');
        return (
          <div className="bg-white rounded-lg shadow-sm p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-bold text-gray-900">
                {new Date(`${selectedDate}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}
              </p>
              <button onClick={() => setSelectedDate(null)} className="p-1 text-gray-400 hover:text-gray-700 rounded">
                <X size={16} />
              </button>
            </div>
            {dayLeave.map(r => (
              <p key={r.ref_id} className="text-sm text-orange-700 mb-2">Leave · {r.leave_code}</p>
            ))}
            {dayShifts.length === 0 && dayLeave.length === 0 && <p className="text-sm text-gray-500">Nothing rostered.</p>}
            {loadingColleagues && <div className="flex justify-center py-2"><Loader size={16} className="animate-spin text-gray-400" /></div>}
            {!loadingColleagues && colleagues.map(({ shift, people }) => (
              <div key={shift.ref_id} className="mb-4 last:mb-0">
                <div className="flex items-baseline gap-2 mb-1">
                  <span className="text-sm font-semibold text-gray-900">{shift.department_name}</span>
                  {shift.location_name && <span className="text-sm text-gray-600">· {shift.location_name}</span>}
                  {shift.start_time && <span className="text-xs text-gray-500">{hhmm(shift.start_time)}–{hhmm(shift.end_time)}</span>}
                </div>
                {people.length > 0 ? (
                  <div className="space-y-1 ml-2">
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide">With you</p>
                    {people.map(c => (
                      <p key={c.staff_id} className="text-sm text-gray-700">{c.staff?.name}{c.staff?.rank ? ` · ${c.staff.rank}` : ''}</p>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-gray-400 ml-2">Nobody else at this location.</p>
                )}
              </div>
            ))}
          </div>
        );
      })()}
    </div>
  );
}
