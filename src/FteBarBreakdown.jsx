import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { fteText, periodLabel, fteUnit } from './fteAllocation';
import { formatHours } from './fteFortnight';

// The pop-up a tap or click on one bar of the FTE allocation report's chart
// opens: that pay fortnight (or week) for that group, staff / locum / leave
// in FTE and hours, the total, and how it compares with FTE on staff.
// In the app only: it's rendered into document.body, outside the report, so
// the Word and PDF exports never pick it up. Closes on the X, a tap outside
// it, or Escape.

const ROWS = [
  { key: 'staff', label: 'Staff', color: '#257de0' },
  { key: 'locum', label: 'Locum', color: '#f47230' },
  { key: 'leave', label: 'Leave', color: '#00b894' },
];

export default function FteBarBreakdown({ period, group, label, includeLeave, onClose }) {
  const closeRef = useRef(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    closeRef.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!period) return null;
  const f = period.fte[group];
  const h = period.hours[group];
  const onStaff = period.onStaff?.[group] || 0;
  const diff = f.total - onStaff;
  const u = fteUnit(period.unit);

  return createPortal(
    <div className="fixed inset-0 bg-black bg-opacity-40 flex items-end sm:items-center justify-center p-3 z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${label} FTE breakdown, ${periodLabel(period)}`}
        className="bg-white rounded-lg shadow-lg p-4 w-full max-w-sm text-sm"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h3 className="font-bold text-gray-900">{label} FTE</h3>
            <p className="text-xs text-gray-600">
              {periodLabel(period, { year: true })}
              {period.partial ? <span className="text-amber-700"> · part {u.key === 'week' ? 'week' : 'fortnight'}, {period.days} days</span> : ` · ${u.label}`}
            </p>
          </div>
          <button ref={closeRef} onClick={onClose} className="p-2 -m-2 text-gray-500 hover:text-gray-800" aria-label="Close">
            <X size={20} />
          </button>
        </div>
        <table className="w-full border-collapse">
          <thead>
            <tr className="text-xs text-gray-500">
              <th className="text-left font-normal pb-1" />
              <th className="text-right font-normal pb-1">FTE</th>
              <th className="text-right font-normal pb-1">Hours</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(r => {
              const out = r.key === 'leave' && !includeLeave;
              return (
                <tr key={r.key} className={out ? 'text-gray-400' : 'text-gray-800'}>
                  <td className="py-1">
                    <span className="inline-block w-2.5 h-2.5 rounded-sm mr-2 align-middle" style={{ background: r.color, opacity: out ? 0.35 : 1 }} />
                    {r.label}{out ? ' (not in total)' : ''}
                  </td>
                  <td className="py-1 text-right">{fteText(f[r.key])}</td>
                  <td className="py-1 text-right">{formatHours(h[r.key])}</td>
                </tr>
              );
            })}
            <tr className="border-t border-gray-200 font-semibold text-gray-900">
              <td className="pt-1.5">Total rostered</td>
              <td className="pt-1.5 text-right">{fteText(f.total)}</td>
              <td className="pt-1.5 text-right">{formatHours(h.total)}</td>
            </tr>
            <tr className="text-gray-700">
              <td className="py-1">On staff</td>
              <td className="py-1 text-right">{fteText(onStaff)}</td>
              <td />
            </tr>
          </tbody>
        </table>
        {onStaff > 0 && (
          <p className="mt-2 text-xs text-gray-600">
            {Math.abs(diff) < 0.05
              ? `Rostered matches the ${fteText(onStaff)} FTE on staff.`
              : diff > 0
                ? `${fteText(diff)} FTE more rostered than on staff.`
                : `${fteText(-diff)} FTE fewer rostered than on staff.`}
            {!includeLeave && f.leave >= 0.05 && ` Leave (${fteText(f.leave)} FTE) isn't in the total.`}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}
