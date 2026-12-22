import React, { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { setRankLeaveLimits, setRankLeaveGroup, saveLeaveGroupLimit } from './supabaseClient';
import { LEAVE_GROUPS, LEAVE_GROUP_LABEL, leaveGroupForRank, parseLimitPair } from './leavePlanning';

// Settings > Leave Requests > Leave limits (officer): how many can be away
// on leave on any one day, for all senior staff, all junior staff, and
// each rank (migrations/2026-12-13_leave_hard_soft_limits.sql).
//   Soft limit: a warning. Over it, the person gives a reason and you see
//               it flagged; it can still be asked for and approved.
//   Hard limit: a block. Once that many are on approved leave, nobody else
//               can ask for those days, and approving or adding more needs
//               a reason, which is logged.
// Every limit that's set applies; the strictest wins. Blank = no limit.
export default function LeaveLimitsSettings({ departmentId, staffRanks = [], groupLimits = [], onRanksChanged, onGroupLimitsChanged }) {
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const ranks = [...staffRanks].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const groupLimit = (g) => groupLimits.find(l => l.leave_group === g) || {};

  const run = async (fn, after) => {
    setSaving(true);
    const { error: saveError } = await fn();
    setSaving(false);
    if (saveError) { setError(`Couldn't save: ${saveError.message}`); return false; }
    setError(null);
    await after?.();
    return true;
  };

  const saveGroup = async (group, softRaw, hardRaw) => {
    const parsed = parseLimitPair(softRaw, hardRaw);
    if (parsed.error) { setError(`${LEAVE_GROUP_LABEL[group]} staff: ${parsed.error}`); return; }
    const cur = groupLimit(group);
    if (parsed.soft === (cur.soft_max ?? null) && parsed.hard === (cur.hard_max ?? null)) { setError(null); return; }
    await run(() => saveLeaveGroupLimit(departmentId, group, parsed.soft, parsed.hard), onGroupLimitsChanged);
  };

  const saveRank = async (rank, softRaw, hardRaw) => {
    const parsed = parseLimitPair(softRaw, hardRaw);
    if (parsed.error) { setError(`${rank.rank}: ${parsed.error}`); return; }
    if (parsed.soft === (rank.max_on_leave ?? null) && parsed.hard === (rank.hard_max_on_leave ?? null)) { setError(null); return; }
    await run(() => setRankLeaveLimits(rank.rule_id, parsed.soft, parsed.hard), onRanksChanged);
  };

  const saveRankGroup = (rank, value) => run(() => setRankLeaveGroup(rank.rule_id, value || null), onRanksChanged);

  return (
    <div className="text-sm">
      <p className="text-xs text-gray-600 mb-3">
        The most who can be away on leave on any one day. <span className="font-semibold">Soft</span> warns: going over it, the person gives a reason and you see it flagged.
        {' '}<span className="font-semibold">Hard</span> blocks: once that many are on approved leave, nobody else can ask for those days, and you need to give a reason to approve or add more.
        Every limit you set applies; the strictest wins. Leave blank for no limit. Only leave types ticked to count (in Leave Types) are counted.
      </p>

      {error && (
        <div className="mb-3 p-2 bg-red-50 border border-red-300 rounded-lg flex gap-2 items-start">
          <AlertCircle size={16} className="text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-xs text-red-700">{error}</p>
        </div>
      )}

      <table className="w-full text-xs border-collapse">
        <thead>
          <tr className="text-left text-gray-500 border-b border-gray-200">
            <th className="py-1 pr-2 font-semibold">Who</th>
            <th className="py-1 pr-2 font-semibold">Counts as</th>
            <th className="py-1 pr-2 font-semibold">Soft limit</th>
            <th className="py-1 font-semibold">Hard limit</th>
          </tr>
        </thead>
        <tbody>
          {LEAVE_GROUPS.map(g => {
            const cur = groupLimit(g);
            const members = ranks.filter(r => leaveGroupForRank(r) === g).map(r => r.rank);
            return (
              <LimitRow
                key={`${g}-${cur.soft_max ?? ''}-${cur.hard_max ?? ''}`}
                label={`All ${LEAVE_GROUP_LABEL[g].toLowerCase()} staff`}
                sub={members.length ? members.join(', ') : 'no ranks'}
                soft={cur.soft_max}
                hard={cur.hard_max}
                disabled={saving}
                onSave={(s, h) => saveGroup(g, s, h)}
                bold
              />
            );
          })}
          {ranks.map(r => (
            <LimitRow
              key={`${r.rule_id}-${r.max_on_leave ?? ''}-${r.hard_max_on_leave ?? ''}`}
              label={r.rank}
              soft={r.max_on_leave}
              hard={r.hard_max_on_leave}
              disabled={saving}
              onSave={(s, h) => saveRank(r, s, h)}
              groupCell={(
                <select
                  value={r.leave_group || ''}
                  disabled={saving}
                  onChange={e => saveRankGroup(r, e.target.value)}
                  className="px-1 py-0.5 border border-gray-300 rounded"
                  title="Which seniority group this rank counts in. Automatic: a rank that needs no supervision is senior, the rest junior."
                >
                  <option value="">Auto ({LEAVE_GROUP_LABEL[r.requires_supervision === false ? 'senior' : 'junior']})</option>
                  <option value="senior">Senior</option>
                  <option value="junior">Junior</option>
                </select>
              )}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LimitRow({ label, sub, soft, hard, groupCell, disabled, onSave, bold }) {
  const [s, setS] = useState(soft ?? '');
  const [h, setH] = useState(hard ?? '');
  const commit = () => onSave(String(s), String(h));
  const input = (value, set, placeholder, aria) => (
    <input
      type="number"
      min="0"
      value={value}
      placeholder={placeholder}
      aria-label={aria}
      disabled={disabled}
      onChange={e => set(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      className="w-16 px-2 py-0.5 border border-gray-300 rounded"
    />
  );
  return (
    <tr className="border-b border-gray-100">
      <td className={`py-1 pr-2 ${bold ? 'font-bold text-gray-900' : 'text-gray-800'}`}>
        {label}
        {sub && <span className="block font-normal text-[11px] text-gray-500">{sub}</span>}
      </td>
      <td className="py-1 pr-2">{groupCell || <span className="text-gray-400">–</span>}</td>
      <td className="py-1 pr-2">{input(s, setS, 'none', `${label} soft limit`)}</td>
      <td className="py-1">{input(h, setH, 'none', `${label} hard limit`)}</td>
    </tr>
  );
}
