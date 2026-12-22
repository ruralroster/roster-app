import React, { useState, useEffect, useMemo, useRef } from 'react';
import { AlertCircle, Loader, FileText } from 'lucide-react';
import { getDaysBooked, getVisitorHours } from './supabaseClient';
import { payFortnightRange, FULL_TIME_HOURS_PER_WEEK } from './fteFortnight';
import { addDays } from './plannerUtils';
import { toLocalDateStr } from './dateUtils';
import { fteAllocation, fteSummary, fteText, periodLabel, unitRange, fteUnit, FTE_UNITS } from './fteAllocation';
import useFteUnit from './useFteUnit';
import FteAllocationGrid from './FteAllocationGrid';
import FteStackedBars from './FteStackedBars';
import ExportCsvButton from './ExportCsvButton';
import { buildWordDocument, svgToPngBase64, downloadFile, printReportDocument } from './fteReportExport';

// Settings > Reports & Compliance > FTE allocation: SMO and non-SMO FTE
// rostered (staff, locum, leave) for each pay fortnight (or each week, if
// the user picks whole weeks) in a chosen period,
// with the period's average: a short written summary, stacked bar charts
// when the period covers more than one pay fortnight (or week), a table and a CSV. Same sums as the Planner's FTE rostered box
// (fteAllocation.js), so the two agree.

const GROUP_COLS = [
  { key: 'smo', label: 'SMO' },
  { key: 'nonSmo', label: 'Non-SMO' },
];
const PARTS = [
  { key: 'staff', label: 'Staff' },
  { key: 'locum', label: 'Locum' },
  { key: 'leave', label: 'Leave' },
  { key: 'total', label: 'Total' },
];
const round1 = (n) => Math.round(n * 10) / 10;
export default function FteAllocationReport({ departmentId, departmentName, staff, rankRows, refreshKey }) {
  const docRef = useRef(null);
  // Default: this pay fortnight and the five after it (12 weeks).
  const [fromDate, setFromDate] = useState(() => payFortnightRange(toLocalDateStr(new Date())).from);
  const [toDate, setToDate] = useState(() => addDays(payFortnightRange(toLocalDateStr(new Date())).from, 6 * 14 - 1));
  const [includeLeave, setIncludeLeave] = useState(false);
  const [unit, setUnit] = useFteUnit();
  const u = fteUnit(unit);
  const [exportFormat, setExportFormat] = useState('word'); // 'word' | 'pdf'
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState({ bookings: [], visitors: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!departmentId || !fromDate || !toDate || fromDate > toDate) return;
    let cancelled = false;
    // Whole pay fortnights, so a leave day averages over its fortnight as
    // in the Planner, even when the period starts or ends mid-fortnight.
    const loadFrom = payFortnightRange(fromDate).from;
    const loadTo = payFortnightRange(toDate).to;
    setLoading(true);
    Promise.all([
      getDaysBooked(departmentId, loadFrom, loadTo, { includeLeave: true }),
      getVisitorHours(departmentId, loadFrom, loadTo),
    ]).then(([bookedRes, visitorRes]) => {
      if (cancelled) return;
      const err = bookedRes.error || visitorRes.error;
      setError(err ? `Failed to load the FTE allocation: ${err.message}` : null);
      setData({ bookings: bookedRes.data || [], visitors: visitorRes.data || [] });
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [departmentId, fromDate, toDate, refreshKey]);

  const result = useMemo(() => fteAllocation({
    staff: staff || [],
    rankRows: rankRows || [],
    bookings: data.bookings,
    visitors: data.visitors,
    fromStr: fromDate,
    toStr: toDate,
    includeLeave,
    fullTimeHoursPerWeek: FULL_TIME_HOURS_PER_WEEK,
    unit,
  }), [staff, rankRows, data, fromDate, toDate, includeLeave, unit]);

  const summary = useMemo(() => fteSummary(result), [result]);
  const rows = [...result.periods, { ...result.total, isTotal: true }];
  const csvColumns = [
    { header: `${u.title} from`, value: p => (p.isTotal ? `Whole period from ${p.from}` : p.from) },
    { header: 'To', value: p => p.to },
    { header: 'Days', value: p => p.days },
    ...GROUP_COLS.flatMap(g => PARTS.map(part => ({ header: `${g.label} ${part.label} FTE`, value: p => round1(p.fte[g.key][part.key]) }))),
    { header: 'All Total FTE', value: p => round1(p.fte.all.total) },
    { header: 'Leave in totals', value: () => (includeLeave ? 'Yes' : 'No') },
    { header: 'SMO FTE on staff', value: p => round1(p.onStaff.smo) },
    { header: 'Non-SMO FTE on staff', value: p => round1(p.onStaff.nonSmo) },
  ];

  const badRange = fromDate && toDate && fromDate > toDate;
  const docTitle = `FTE allocation${departmentName ? ` · ${departmentName}` : ''}`;
  const docSubtitle = `${periodLabel({ from: fromDate, to: toDate }, { year: true })} · by ${u.label} · leave ${includeLeave ? 'included in' : 'not included in'} the rostered totals · made ${new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const fullTimeHours = FULL_TIME_HOURS_PER_WEEK * (u.days / 7);
  const docNote = `FTE = hours booked ÷ a full-time ${u.key === 'week' ? 'week' : 'fortnight'} (${fullTimeHours} h). SMO: a rank that doesn't need supervision. Locum: anyone with no FTE, and visitors on cards, in the column for their grade. On call isn't counted. On staff: FTE held by current staff.`;
  const fileBase = `fte_allocation_${u.key === 'week' ? 'weekly_' : ''}${fromDate}_${toDate}`;
  const widenToWhole = (nextUnit) => {
    setFromDate(unitRange(fromDate, nextUnit).from);
    setToDate(unitRange(toDate, nextUnit).to);
  };
  const endsArePart = result.periods.some(p => p.partial);

  const exportReport = async () => {
    if (exportFormat === 'pdf') { printReportDocument(docRef.current, `${docTitle} ${fromDate} to ${toDate}`); return; }
    setExporting(true);
    try {
      const svgs = [...(docRef.current?.querySelectorAll('svg[data-fte-chart]') || [])];
      const charts = [];
      for (const svg of svgs) {
        const png = await svgToPngBase64(svg);
        charts.push({ caption: `${svg.getAttribute('data-fte-chart')} FTE by ${u.label}`, ...png });
      }
      const headTop = [{ text: u.title, rowSpan: 2 }, ...GROUP_COLS.map(g => ({ text: g.label, colSpan: PARTS.length })), { text: 'All total', rowSpan: 2 }];
      const headSub = GROUP_COLS.flatMap(() => PARTS.map(part => ({ text: part.key === 'leave' && !includeLeave ? 'Leave (not in total)' : part.label })));
      const body = rows.map(p => [
        p.isTotal ? 'Whole period (average)' : `${periodLabel(p)}${p.partial ? ` (part, ${p.days} days)` : ''}`,
        ...GROUP_COLS.flatMap(g => PARTS.map(part => fteText(p.fte[g.key][part.key]))),
        fteText(p.fte.all.total),
      ]);
      const doc = buildWordDocument({
        title: docTitle,
        subtitle: docSubtitle,
        summary: summary.map(x => x.text),
        charts,
        table: { head: [headTop, headSub], body, boldRows: new Set([rows.length - 1]) },
        note: docNote,
      });
      downloadFile(`${fileBase}.doc`, 'application/msword', doc);
    } catch (err) {
      setError(`Couldn't make the Word file: ${err.message}`);
    } finally {
      setExporting(false);
    }
  };
  const cell = 'px-2 py-1.5 border border-gray-300 text-right';

  return (
    <>
      <p className="text-xs text-gray-600 mb-4">
        SMO and non-SMO FTE rostered for each {u.label}: hours booked ÷ a full-time {u.key === 'week' ? 'week' : 'fortnight'} ({fullTimeHours} h = 1.0). SMO means a rank that doesn't need supervision. Locums (anyone with no FTE, and visitors on cards) sit in the column for their grade. On call isn't counted. A part {u.key === 'week' ? 'week' : 'fortnight'} at either end is worked out over its own days. Weeks run Monday to Sunday, two to each pay fortnight.
      </p>
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <label className="text-xs text-gray-600">
          From
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="block mt-1 px-2 py-1 border border-gray-300 rounded" />
        </label>
        <label className="text-xs text-gray-600">
          To
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="block mt-1 px-2 py-1 border border-gray-300 rounded" />
        </label>
        <label className="text-xs text-gray-600">
          Split by
          <select
            value={unit}
            onChange={e => { setUnit(e.target.value); if (!badRange) widenToWhole(e.target.value); }}
            className="block mt-1 px-2 py-1 border border-gray-300 rounded"
            title="Totals, charts, summary and exports per pay fortnight or per week; the dates widen to whole ones"
          >
            {Object.values(FTE_UNITS).map(x => <option key={x.key} value={x.key}>{x.whole}</option>)}
          </select>
        </label>
        {endsArePart && !badRange && (
          <button
            onClick={() => widenToWhole(unit)}
            className="px-2 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50"
            title={`Widen the dates to ${u.whole.toLowerCase()}`}
          >
            Widen to {u.whole.toLowerCase()}
          </button>
        )}
        <label className="text-xs text-gray-700 flex items-center gap-1.5 pb-1">
          <input type="checkbox" checked={includeLeave} onChange={e => setIncludeLeave(e.target.checked)} className="w-3.5 h-3.5 accent-blue-600" />
          Include leave in rostered totals
        </label>
        <div className="ml-auto flex gap-2">
          <select value={exportFormat} onChange={e => setExportFormat(e.target.value)} className="px-2 py-1 text-xs border border-gray-300 rounded" aria-label="Export format">
            <option value="word">Word (editable)</option>
            <option value="pdf">PDF</option>
          </select>
          <button
            onClick={exportReport}
            disabled={loading || badRange || exporting}
            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-medium rounded-lg transition flex items-center gap-1.5"
            title={exportFormat === 'pdf' ? 'Opens the report as a document; choose Save as PDF in the print dialog' : 'Downloads the report as a Word file you can edit'}
          >
            <FileText size={14} />
            {exporting ? 'Exporting…' : 'Export report'}
          </button>
          <ExportCsvButton filename={`${fileBase}.csv`} columns={csvColumns} rows={loading || badRange ? [] : rows} />
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-300 rounded-lg flex gap-2 items-start">
          <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}

      {badRange ? (
        <p className="text-sm text-gray-500">The From date is after the To date.</p>
      ) : loading ? (
        <div className="text-center py-4"><Loader size={20} className="animate-spin mx-auto" /></div>
      ) : (
        <div ref={docRef}>
          <div className="mb-3">
            <h3 className="text-base font-bold text-gray-900">{docTitle}</h3>
            <p className="text-xs text-gray-600">{docSubtitle}</p>
          </div>
          <div className="mb-4 space-y-1.5 text-sm text-gray-800">
            {summary.map(s => <p key={s.key}>{s.text}</p>)}
          </div>
          {result.periods.length > 1 && (
            <p data-no-export className="text-[11px] text-gray-500 mb-1">Tap or click a bar for its breakdown.</p>
          )}
          {result.periods.length > 1 && (
            <div className="mb-5 flex flex-wrap gap-6">
              <FteStackedBars periods={result.periods} group="smo" label="SMO" includeLeave={includeLeave} />
              <FteStackedBars periods={result.periods} group="nonSmo" label="Non-SMO" includeLeave={includeLeave} />
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-gray-100">
                  <th rowSpan={2} className="text-left px-2 py-1.5 border border-gray-300 font-semibold">{u.title}</th>
                  {GROUP_COLS.map(g => <th key={g.key} colSpan={PARTS.length} className="px-2 py-1.5 border border-gray-300 font-semibold">{g.label}</th>)}
                  <th rowSpan={2} className="px-2 py-1.5 border border-gray-300 font-semibold text-right">All total</th>
                </tr>
                <tr className="bg-gray-50">
                  {GROUP_COLS.flatMap(g => PARTS.map(part => (
                    <th key={`${g.key}-${part.key}`} className={`px-2 py-1 border border-gray-300 text-xs text-right ${part.key === 'total' ? 'font-semibold' : 'font-normal'} ${part.key === 'leave' && !includeLeave ? 'text-gray-400' : ''}`}>{part.label}</th>
                  )))}
                </tr>
              </thead>
              <tbody>
                {rows.map(p => (
                  <tr key={p.isTotal ? 'total' : p.from} className={p.isTotal ? 'bg-gray-50 font-semibold' : 'hover:bg-gray-50'}>
                    <td className="px-2 py-1.5 border border-gray-300 whitespace-nowrap">
                      {p.isTotal ? 'Whole period (average)' : periodLabel(p)}
                      {!p.isTotal && p.partial && <span className="text-amber-700 text-xs"> · {p.days} days</span>}
                    </td>
                    {GROUP_COLS.flatMap(g => PARTS.map(part => (
                      <td key={`${g.key}-${part.key}`} className={`${cell} ${part.key === 'total' ? 'font-semibold' : ''} ${part.key === 'leave' && !includeLeave ? 'text-gray-400' : ''}`}>{fteText(p.fte[g.key][part.key])}</td>
                    )))}
                    <td className={`${cell} font-semibold`}>{fteText(p.fte.all.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4">
            <FteAllocationGrid period={result.total} includeLeave={includeLeave} title="Whole period, average FTE" />
          </div>
          <p className="mt-3 text-[11px] text-gray-500">{docNote}</p>
        </div>
      )}
    </>
  );
}
