import React, { useEffect, useRef, useState } from 'react';
import { Mail, Upload, X } from 'lucide-react';
import { getMyUnsentVariations, getMyLastVariationSend, markMyVariationsSent } from './supabaseClient';
import { variationRef, variationFor, buildEsoEmail, mailtoHref, parseEsoSummaryLines, formatCallDate, formatClock } from './callbackUtils';
import { downloadTextFile } from './icsExport';
import { toLocalDateStr } from './dateUtils';
import { fortnightPromptInfo, fortnightPromptDue, matchVariationFiles, fortnightFilename, buildFortnightFileText } from './variationsFortnight';

// The weekly nudge (2026-11-26): when it's been more than a week since a
// doctor last sent their variations to the department's ESO (or since their
// oldest unsent one, if they never have) and some are unsent, opening the
// app asks them to send a summary. Their saved text files can be added, so
// the patient details go in the email too: read here, in memory, never
// stored or sent to Rstar. Times come from Rstar.
//
// The fortnight prompt (2026-12-23, variationsFortnight.js): the Thursday
// phone notification opens ?variations=fortnight, and opening the app from
// that Thursday to the fortnight's last Sunday asks too, once a day. Yes
// opens their files; the files picked are matched to the unsent variations,
// then Send emails the ESO and saves one fortnight file. It takes the
// weekly nudge's place while it's showing.
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SNOOZE_KEY = 'rstar-variations-reminder-later';
const FORTNIGHT_SNOOZE_KEY = 'rstar-variations-fortnight-later'; // localStorage: the date they said Not now
const FORTNIGHT_PARAM = 'variations';

// ?variations=fortnight, from the notification: noted when the page loads
// (sign-in may come first), then taken once by the prompt and dropped from
// the address, so a reload doesn't ask again.
let fortnightFromUrl = typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get(FORTNIGHT_PARAM) === 'fortnight';
function takeFortnightParam() {
  if (!fortnightFromUrl) return false;
  fortnightFromUrl = false;
  const params = new URLSearchParams(window.location.search);
  params.delete(FORTNIGHT_PARAM);
  const query = params.toString();
  window.history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : '') + window.location.hash);
  return true;
}

export default function VariationsReminder({ staffId, staffName, esoEmail, dutyTypes }) {
  const [unsent, setUnsent] = useState(null);
  const [details, setDetails] = useState({}); // ref -> { patients: ['1234567', ...] }, from their files
  const [open, setOpen] = useState(false);
  // null: the weekly nudge. 'ask': the fortnight question. 'files': after
  // Yes, the files picked and Send. 'none': tapped the notification with
  // nothing left to send.
  const [fortnight, setFortnight] = useState(null);
  const [skipped, setSkipped] = useState([]);
  const fileInput = useRef(null);
  const fromNotification = useRef(false);

  useEffect(() => {
    if (!staffId || !esoEmail) return;
    if (takeFortnightParam()) fromNotification.current = true;
    let cancelled = false;
    const today = toLocalDateStr(new Date());
    let weeklySnoozed = false;
    let fortnightSnoozed = false;
    try {
      weeklySnoozed = !!sessionStorage.getItem(SNOOZE_KEY);
      fortnightSnoozed = localStorage.getItem(FORTNIGHT_SNOOZE_KEY) === today;
    } catch { /* no storage: ask anyway */ }
    if (weeklySnoozed && fortnightSnoozed && !fromNotification.current) return;
    Promise.all([getMyUnsentVariations(staffId), getMyLastVariationSend(staffId)]).then(([{ data }, last]) => {
      if (cancelled) return;
      if (fromNotification.current) {
        fromNotification.current = false;
        setUnsent(data || []);
        setFortnight(data?.length ? 'ask' : 'none');
        setOpen(true);
        return;
      }
      if (!data?.length) return;
      if (!fortnightSnoozed && fortnightPromptDue(data)) {
        setUnsent(data);
        setFortnight('ask');
        setOpen(true);
        return;
      }
      if (weeklySnoozed) return;
      const since = last ? new Date(last) : new Date(data[0].ended_at);
      if (Date.now() - since.getTime() > WEEK_MS) {
        setUnsent(data);
        setOpen(true);
      }
    });
    return () => { cancelled = true; };
  }, [staffId, esoEmail]);

  if (!open) return null;

  const later = () => {
    try {
      if (fortnight) localStorage.setItem(FORTNIGHT_SNOOZE_KEY, toLocalDateStr(new Date()));
      else sessionStorage.setItem(SNOOZE_KEY, '1');
    } catch { /* fine */ }
    setOpen(false);
  };

  if (fortnight === 'none') {
    return (
      <Modal title="Nothing to send" onClose={() => setOpen(false)}>
        <p className="text-sm text-gray-700 mb-4">All your variations have already gone to the department ESO.</p>
        <button onClick={() => setOpen(false)} className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg">OK</button>
      </Modal>
    );
  }
  if (!unsent?.length) return null;

  const refs = unsent.map(c => variationRef(c.callback_id));

  const readFiles = async (fileList) => {
    const files = [];
    for (const file of Array.from(fileList || [])) {
      try { files.push({ name: file.name, text: await file.text() }); } catch { /* unreadable: skip */ }
    }
    return files;
  };

  // Weekly: every picked file's RSTAR lines, as before.
  const addFiles = async (e) => {
    const found = {};
    for (const { text } of await readFiles(e.target.files)) {
      for (const line of parseEsoSummaryLines(text)) {
        if (line.ref && line.patients.length) found[line.ref] = { patients: line.patients };
      }
    }
    setDetails(prev => ({ ...prev, ...found }));
    e.target.value = '';
  };

  // Fortnight: only files with a line for an unsent variation count; the
  // rest (sent already, or not variation files) are listed as skipped.
  const addFortnightFiles = async (e) => {
    const { details: found, skippedFiles } = matchVariationFiles(await readFiles(e.target.files), refs);
    setDetails(prev => ({ ...prev, ...found }));
    setSkipped(skippedFiles);
    setFortnight('files');
    e.target.value = '';
  };

  // Yes: straight to their files (the tap counts as the browser's go-ahead).
  const yes = () => {
    setFortnight('files');
    fileInput.current?.click();
  };

  const toSend = () => unsent.map(c => {
    const ref = variationRef(c.callback_id);
    return { ref, kind: c.kind, label: variationFor(c, dutyTypes), startedAt: c.started_at, endedAt: c.ended_at, rosteredStart: c.shifts?.start_time, rosteredEnd: c.shifts?.end_time, ...(details[ref] || {}) };
  });

  const send = async () => {
    const variations = toSend();
    if (fortnight) {
      const range = fortnightPromptInfo(toLocalDateStr(new Date()));
      downloadTextFile(fortnightFilename(range.from, range.to), 'text/plain', buildFortnightFileText(staffName, variations, range));
    }
    // Marked first: opening the email app can pause this page.
    await markMyVariationsSent(unsent.map(c => c.callback_id));
    setOpen(false);
    window.location.href = mailtoHref(esoEmail, buildEsoEmail(staffName, variations));
  };

  const withDetails = refs.filter(ref => details[ref]).length;

  const list = (
    <ul className="text-sm text-gray-800 mb-3 space-y-1">
      {unsent.map(c => {
        const ref = variationRef(c.callback_id);
        return (
          <li key={c.callback_id} className="flex justify-between gap-2">
            <span>{c.kind === 'overtime' ? 'Overtime' : 'Callback'} · {formatCallDate(c.started_at)} {formatClock(c.started_at)}–{formatClock(c.ended_at)}</span>
            <span className={`text-xs ${details[ref] ? 'text-green-700' : 'text-gray-400'}`}>{details[ref] ? 'patient ✓' : ref}</span>
          </li>
        );
      })}
    </ul>
  );
  const privacyNote = <p className="text-xs text-gray-500 mb-4">Your files are read on this phone only, to put the patient details in the email. Rstar never keeps them.</p>;

  if (fortnight) {
    const range = fortnightPromptInfo(toLocalDateStr(new Date()));
    return (
      <Modal title={fortnight === 'ask' ? 'Submit your pay variations?' : 'Send your variations'} onClose={later}>
        <input ref={fileInput} type="file" multiple accept=".txt,text/plain" onChange={addFortnightFiles} className="hidden" />
        {fortnight === 'ask' ? (
          <>
            <p className="text-sm text-gray-700 mb-3">
              Would you like to submit the pay variations to date? The pay fortnight ends on {formatCallDate(`${range.to}T12:00:00`)}.
            </p>
            {list}
            <div className="flex gap-3">
              <button onClick={later} className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 text-gray-800 font-semibold rounded-lg">Not now</button>
              <button onClick={yes} className="flex-1 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg">Yes</button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-700 mb-3">
              Pick your saved "Rstar variation" files for the patient details. Files for variations you've already sent are left out.
            </p>
            {list}
            <button onClick={() => fileInput.current?.click()} className="w-full mb-2 py-2 border border-dashed border-gray-400 rounded-lg text-sm text-gray-700 flex items-center justify-center gap-2 hover:bg-gray-50">
              <Upload size={16} />
              {withDetails ? `Patient details for ${withDetails} of ${unsent.length}: pick more` : 'Pick your variation files'}
            </button>
            {skipped.length > 0 && (
              <p className="text-xs text-amber-700 mb-2">Left out {skipped.length} file{skipped.length === 1 ? '' : 's'} with no unsent variation in {skipped.length === 1 ? 'it' : 'them'}.</p>
            )}
            {privacyNote}
            <p className="text-xs text-gray-500 mb-4">Send opens your email to the ESO with all {unsent.length} and saves them on this phone as one file, {fortnightFilename(range.from, range.to)}.</p>
            <div className="flex gap-3">
              <button onClick={later} className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 text-gray-800 font-semibold rounded-lg">Not now</button>
              <button onClick={send} className="flex-1 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg flex items-center justify-center gap-2">
                <Mail size={18} /> Send
              </button>
            </div>
          </>
        )}
      </Modal>
    );
  }

  return (
    <Modal title="Send your variations?" onClose={later}>
      <p className="text-sm text-gray-700 mb-3">
        Would you like to take a few seconds to send a summary of your overtimes and call backs to the department ESO for completion?
      </p>
      {list}
      <label className="w-full mb-3 py-2 border border-dashed border-gray-400 rounded-lg text-sm text-gray-700 flex items-center justify-center gap-2 cursor-pointer hover:bg-gray-50">
        <Upload size={16} />
        {withDetails ? `Patient details from ${withDetails} of ${unsent.length} files` : 'Add patient details from your saved files'}
        <input type="file" multiple accept=".txt,text/plain" onChange={addFiles} className="hidden" />
      </label>
      {privacyNote}
      <div className="flex gap-3">
        <button onClick={later} className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 text-gray-800 font-semibold rounded-lg">Later</button>
        <button onClick={send} className="flex-1 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg flex items-center justify-center gap-2">
          <Mail size={18} /> Send summary
        </button>
      </div>
    </Modal>
  );
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-start mb-2">
          <h2 className="text-lg font-bold text-gray-900">{title}</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg" aria-label="Later"><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
