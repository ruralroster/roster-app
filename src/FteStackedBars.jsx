import React, { useState } from 'react';
import FteBarBreakdown from './FteBarBreakdown';
import { fteText, periodLabel, fteUnit } from './fteAllocation';

// One group's FTE (SMO or non-SMO) per pay fortnight (or week) as stacked bars: staff
// at the bottom, locum above, leave on top. Leave is drawn faint and dashed
// when it isn't in the totals. A dashed line marks the group's FTE on
// staff. Plain SVG (the app has no chart library). Tapping or clicking a
// bar opens a pop-up with its breakdown (FteBarBreakdown); in the app only.

const SEGMENTS = [
  { key: 'staff', label: 'Staff', color: '#257de0' },
  { key: 'locum', label: 'Locum', color: '#f47230' },
  { key: 'leave', label: 'Leave', color: '#00b894' },
];

export default function FteStackedBars({ periods, group, label, includeLeave }) {
  const per = fteUnit(periods[0]?.unit).label;
  const [openFrom, setOpenFrom] = useState(null);
  const openPeriod = periods.find(p => p.from === openFrom) || null;
  const width = Math.max(400, periods.length * 56 + 60);
  const height = 244;
  const pad = { top: 40, right: 12, bottom: 40, left: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const onStaff = periods[0]?.onStaff?.[group] || 0;
  const maxValue = Math.max(
    onStaff,
    ...periods.map(p => p.fte[group].staff + p.fte[group].locum + p.fte[group].leave),
    1,
  );
  // A round top for the axis: whole FTE, a few ticks.
  const step = maxValue <= 5 ? 1 : maxValue <= 12 ? 2 : maxValue <= 30 ? 5 : 10;
  const top = Math.ceil(maxValue / step) * step;
  const y = (v) => pad.top + plotH - (v / top) * plotH;
  const slot = plotW / periods.length;
  const barW = Math.min(36, slot * 0.6);
  const ticks = [];
  for (let t = 0; t <= top + 1e-9; t += step) ticks.push(t);

  return (
    <figure className="text-xs">
      <figcaption className="font-semibold text-gray-800 mb-1">{label} FTE by {per}</figcaption>
      <div className="overflow-x-auto">
        <svg xmlns="http://www.w3.org/2000/svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} fontFamily="Arial, Helvetica, sans-serif" role="img" aria-label={`${label} FTE by ${per}`} data-fte-chart={label} data-fte-per={per}>
          <rect x="0" y="0" width={width} height={height} fill="#ffffff" />
          {/* Legend, inside the picture so it travels with an exported chart. */}
          {(() => {
            let lx = pad.left;
            const items = [
              ...SEGMENTS.map(seg => ({ ...seg, text: seg.key === 'leave' && !includeLeave ? 'Leave (not in total)' : seg.label, faint: seg.key === 'leave' && !includeLeave })),
              { key: 'onstaff', text: 'On staff', line: true },
            ];
            return items.map(it => {
              const x0 = lx;
              lx += 22 + it.text.length * 6;
              return (
                <g key={it.key}>
                  {it.line
                    ? <line x1={x0} x2={x0 + 14} y1={14} y2={14} stroke="#6b7280" strokeWidth="1.5" strokeDasharray="5 4" />
                    : <rect x={x0} y={8} width="12" height="12" rx="2" fill={it.color} fillOpacity={it.faint ? 0.35 : 1} />}
                  <text x={x0 + 17} y={18} fontSize="11" fill="#374151">{it.text}</text>
                </g>
              );
            });
          })()}
          {ticks.map(t => (
            <g key={t}>
              <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth="1" />
              <text x={pad.left - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#6b7280">{t}</text>
            </g>
          ))}
          {periods.map((p, i) => {
            const f = p.fte[group];
            const x = pad.left + slot * i + (slot - barW) / 2;
            let base = 0;
            const tip = `${periodLabel(p)}${p.partial ? ` (part, ${p.days} days)` : ''}\nStaff ${fteText(f.staff)} · Locum ${fteText(f.locum)} · Leave ${fteText(f.leave)}${includeLeave ? '' : ' (not in total)'}\nTotal ${fteText(f.total)}`;
            const shownTop = f.staff + f.locum + f.leave;
            return (
              <g
                key={p.from}
                onClick={() => setOpenFrom(p.from)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenFrom(p.from); } }}
                role="button"
                tabIndex={0}
                aria-label={`${periodLabel(p)}: ${label} ${fteText(f.total)} FTE. Show breakdown`}
                style={{ cursor: 'pointer', outline: 'none' }}
              >
                <title>{tip}</title>
                {/* A hit area the full height of the plot and the width of the
                    slot, for the tooltip and so a tap anywhere above or on
                    the bar opens it. */}
                <rect x={pad.left + slot * i} y={pad.top} width={slot} height={plotH} fill={openFrom === p.from ? '#eff6ff' : 'transparent'} />
                {SEGMENTS.map(s => {
                  const v = f[s.key];
                  if (!(v > 0)) return null;
                  const y0 = y(base);
                  base += v;
                  const y1 = y(base);
                  const faint = s.key === 'leave' && !includeLeave;
                  // A 2px gap between segments.
                  const h = Math.max(0, y0 - y1 - (base < shownTop - 1e-9 ? 2 : 0));
                  return (
                    <rect key={s.key} x={x} y={y1} width={barW} height={h} rx="2" fill={s.color}
                      fillOpacity={faint ? 0.35 : 1} stroke={faint ? s.color : 'none'} strokeDasharray={faint ? '3 2' : undefined} />
                  );
                })}
                <text x={x + barW / 2} y={y(shownTop) - 4} textAnchor="middle" fontSize="10" fill="#111827" fontWeight="600">{fteText(f.total)}</text>
                <text x={x + barW / 2} y={height - pad.bottom + 14} textAnchor="middle" fontSize="10" fill="#374151">
                  {new Date(`${p.from}T00:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}
                </text>
                {p.partial && <text x={x + barW / 2} y={height - pad.bottom + 26} textAnchor="middle" fontSize="9" fill="#b45309">part</text>}
              </g>
            );
          })}
          {onStaff > 0 && (
            <line x1={pad.left} x2={width - pad.right} y1={y(onStaff)} y2={y(onStaff)} stroke="#6b7280" strokeWidth="1.5" strokeDasharray="5 4" />
          )}
          <line x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} stroke="#9ca3af" strokeWidth="1" />
        </svg>
      </div>
      {openPeriod && (
        <FteBarBreakdown period={openPeriod} group={group} label={label} includeLeave={includeLeave} onClose={() => setOpenFrom(null)} />
      )}
    </figure>
  );
}
