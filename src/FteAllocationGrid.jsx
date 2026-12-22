import React from 'react';
import { FTE_ROWS, FTE_GROUPS, fteText, periodLabel, fteUnit } from './fteAllocation';

// One period's FTE (fteAllocation.js) as a small grid: Staff / Locum /
// Leave down the side, SMO / Non-SMO / All across, totals at the foot.
// Leave is greyed when it isn't in the totals.
export default function FteAllocationGrid({ period, includeLeave, title }) {
  const { fte, onStaff } = period;
  const cols = [...FTE_GROUPS, { key: 'all', label: 'All' }];
  return (
    <div className="text-xs">
      <p className="text-gray-500 mb-0.5">
        {title || periodLabel(period)}
        {period.partial && <span className="text-amber-700"> (part {fteUnit(period.unit).key === 'week' ? 'week' : 'fortnight'})</span>}
      </p>
      <table className="border-collapse">
        <thead>
          <tr>
            <th />
            {cols.map(c => <th key={c.key} className="px-2 text-right font-semibold text-gray-700">{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {FTE_ROWS.map(r => {
            const out = r.key === 'leave' && !includeLeave;
            return (
              <tr key={r.key} className={out ? 'text-gray-400' : ''} title={out ? 'Not in the totals: tick "Include leave in rostered totals"' : undefined}>
                <td className={`pr-2 ${out ? '' : 'text-gray-600'}`}>{r.label}</td>
                {cols.map(c => <td key={c.key} className="px-2 text-right">{fteText(fte[c.key][r.key])}</td>)}
              </tr>
            );
          })}
          <tr className="border-t border-gray-300">
            <td className="pr-2 font-semibold text-gray-800">Total</td>
            {cols.map(c => <td key={c.key} className="px-2 text-right text-sm font-bold text-gray-900">{fteText(fte[c.key].total)}</td>)}
          </tr>
          <tr>
            <td className="pr-2 text-[11px] text-gray-500">On staff</td>
            {cols.map(c => <td key={c.key} className="px-2 text-right text-[11px] text-gray-500">{fteText(onStaff[c.key])}</td>)}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
