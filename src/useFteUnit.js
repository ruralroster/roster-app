import { useState, useCallback } from 'react';
import { FTE_UNITS } from './fteAllocation';

// The user's choice of how FTE totals split (whole pay fortnights or whole
// weeks), shared by the Planner's FTE box and the FTE allocation report and
// kept on this device. Pay fortnights unless they've picked weeks.
const KEY = 'fteSplitUnit';

function readUnit() {
  try {
    const v = window.localStorage.getItem(KEY);
    return FTE_UNITS[v] ? v : 'fortnight';
  } catch {
    return 'fortnight';
  }
}

export default function useFteUnit() {
  const [unit, setUnitState] = useState(readUnit);
  const setUnit = useCallback((v) => {
    const next = FTE_UNITS[v] ? v : 'fortnight';
    setUnitState(next);
    try { window.localStorage.setItem(KEY, next); } catch { /* private mode: keep it for this visit */ }
  }, []);
  return [unit, setUnit];
}
