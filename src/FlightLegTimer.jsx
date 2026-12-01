import { useState, useEffect, useRef, useCallback } from 'react';
import { insertFlightLeg, completeFlightLeg, getRecentFlightLegs } from './supabaseClient';

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function formatDurationLabel(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

const STORAGE_KEY = 'flightLegTimer';

export default function FlightLegTimer({ staffId, departmentId }) {
  const [legName, setLegName] = useState('');
  const [inFlight, setInFlight] = useState(null); // { legName, startedAt (ISO), flightLegId }
  const [elapsed, setElapsed] = useState(0);
  const [recentLegs, setRecentLegs] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const intervalRef = useRef(null);

  // Restore in-progress leg from localStorage on mount
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (stored?.staffId === staffId && stored?.flightLegId) {
        setInFlight(stored);
        setLegName(stored.legName);
      }
    } catch {}
  }, [staffId]);

  // Tick elapsed time while in flight
  useEffect(() => {
    if (!inFlight) { clearInterval(intervalRef.current); return; }
    const tick = () => {
      const secs = Math.floor((Date.now() - new Date(inFlight.startedAt).getTime()) / 1000);
      setElapsed(secs < 0 ? 0 : secs);
    };
    tick();
    intervalRef.current = setInterval(tick, 1000);
    return () => clearInterval(intervalRef.current);
  }, [inFlight]);

  const loadRecent = useCallback(async () => {
    const { data } = await getRecentFlightLegs(staffId);
    setRecentLegs(data);
  }, [staffId]);

  useEffect(() => { loadRecent(); }, [loadRecent]);

  const handleStart = async () => {
    const name = legName.trim();
    if (!name) return;
    setError(null);
    setSaving(true);
    const startedAt = new Date().toISOString();
    const { data, error: err } = await insertFlightLeg({ staffId, departmentId, legName: name, startedAt });
    setSaving(false);
    if (err || !data?.flight_leg_id) {
      setError('Could not start leg — try again.');
      return;
    }
    const flight = { staffId, legName: name, startedAt, flightLegId: data.flight_leg_id };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(flight)); } catch {}
    setInFlight(flight);
  };

  const handleComplete = async () => {
    if (!inFlight) return;
    setError(null);
    setSaving(true);
    const completedAt = new Date().toISOString();
    const durationSeconds = Math.floor((new Date(completedAt) - new Date(inFlight.startedAt)) / 1000);
    const { error: err } = await completeFlightLeg({
      flightLegId: inFlight.flightLegId,
      completedAt,
      durationSeconds,
    });
    setSaving(false);
    if (err) {
      setError('Could not save — try again.');
      return;
    }
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    setInFlight(null);
    setLegName('');
    setElapsed(0);
    loadRecent();
  };

  return (
    <div className="bg-white rounded-lg shadow-sm p-6 mb-6">
      <h2 className="text-lg font-bold text-gray-900 mb-4">Flight Leg Timer</h2>

      {!inFlight ? (
        <div className="flex gap-2">
          <input
            type="text"
            value={legName}
            onChange={e => setLegName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !saving && legName.trim() && handleStart()}
            placeholder="Leg name, e.g. CNS to Kowanyama"
            className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            disabled={saving}
          />
          <button
            onClick={handleStart}
            disabled={saving || !legName.trim()}
            className="px-5 py-2 bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white font-semibold rounded-lg transition text-sm whitespace-nowrap"
          >
            {saving ? 'Starting…' : 'Flying'}
          </button>
        </div>
      ) : (
        <div>
          <p className="text-sm text-gray-500 mb-1">{inFlight.legName}</p>
          <p className="text-4xl font-mono font-bold text-gray-900 mb-4 tracking-tight">
            {formatDuration(elapsed)}
          </p>
          <button
            onClick={handleComplete}
            disabled={saving}
            className="w-full py-3 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-bold rounded-lg transition text-base"
          >
            {saving ? 'Saving…' : 'Completed'}
          </button>
        </div>
      )}

      {error && <p className="text-sm text-red-600 mt-3">{error}</p>}

      {recentLegs.length > 0 && (
        <div className="mt-6 border-t pt-4">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Recent legs</p>
          <div className="space-y-2">
            {recentLegs.map(leg => (
              <div key={leg.flight_leg_id} className="flex items-center justify-between text-sm">
                <span className="text-gray-700 truncate mr-3">{leg.leg_name}</span>
                <span className="text-gray-500 whitespace-nowrap font-mono">
                  {leg.duration_seconds != null ? formatDurationLabel(leg.duration_seconds) : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
