// The fortnight-end pay variations prompt (Ben, 2026-12-23): on the
// Thursday before a pay fortnight ends, staff with unsent variations from
// that fortnight get a phone notification, "Would you like to submit the
// pay variations to date?". Tapping it (or opening the app from that
// Thursday to the fortnight's last Sunday) asks the same in the app; Yes
// opens their files, the variation files they pick are matched to the
// unsent variations, and everything goes to the ESO in one email and is
// saved as one fortnight file. The notification itself is sent by the
// variations-fortnight Edge Function (rural-rosters-supabase), which does
// the same date maths. Pure, so it can be unit tested.

import { payFortnightRange } from './fteFortnight';
import { addDays } from './plannerUtils';
import { toLocalDateStr } from './dateUtils';
import { buildEsoEmail, parseEsoSummaryLines } from './callbackUtils';

// How many unsent variations from this fortnight it takes: at least one
// (Ben, 2026-12-23).
export const FORTNIGHT_MIN_VARIATIONS = 1;

// The Thursday before the pay fortnight ends: day 11 of the 14 (Monday to
// the second Sunday), so 10 days after it starts.
export const FORTNIGHT_THURSDAY_OFFSET = 10;

// The pay fortnight dateStr is in, its prompt Thursday, and whether dateStr
// is from that Thursday to the fortnight's last day (the prompt window).
export function fortnightPromptInfo(dateStr) {
  const { from, to } = payFortnightRange(dateStr);
  const thursday = addDays(from, FORTNIGHT_THURSDAY_OFFSET);
  return { from, to, thursday, inWindow: dateStr >= thursday && dateStr <= to };
}

// The unsent variations (callbacks rows: started_at, ended_at) that began
// in the pay fortnight `now` is in, up to now.
export function variationsThisFortnight(unsent, now = new Date()) {
  const { from } = payFortnightRange(toLocalDateStr(now));
  return (unsent || []).filter(c => c?.started_at && toLocalDateStr(new Date(c.started_at)) >= from && new Date(c.started_at) <= now);
}

// Whether opening the app now should ask about the fortnight's variations:
// inside the prompt window, with enough unsent from this fortnight.
export function fortnightPromptDue(unsent, now = new Date(), min = FORTNIGHT_MIN_VARIATIONS) {
  return fortnightPromptInfo(toLocalDateStr(now)).inWindow && variationsThisFortnight(unsent, now).length >= min;
}

// "Rstar variations 2026-12-21 to 2027-01-03.txt": the fortnight file.
export function fortnightFilename(from, to) {
  return `Rstar variations ${from} to ${to}.txt`;
}

// The picked files' RSTAR lines matched to the unsent variations' refs:
// { details: { ref: { patients } }, usedFiles, skippedFiles }. A file with
// no line for an unsent variation (sent already, or not a variation file)
// is skipped, so picking too many does no harm. Later files win for a ref.
// files: [{ name, text }].
export function matchVariationFiles(files, unsentRefs) {
  const wanted = new Set(unsentRefs);
  const details = {};
  const usedFiles = [];
  const skippedFiles = [];
  for (const { name, text } of files || []) {
    const lines = parseEsoSummaryLines(text).filter(l => wanted.has(l.ref));
    if (!lines.length) { skippedFiles.push(name); continue; }
    usedFiles.push(name);
    for (const l of lines) if (l.patients.length) details[l.ref] = { patients: l.patients };
  }
  return { details, usedFiles, skippedFiles };
}

// The fortnight file: a heading, then the same blocks as the ESO email
// (each with its MEDAVAC lines and RSTAR line, so the weekly and fortnight
// prompts can read it back later).
export function buildFortnightFileText(staffName, variations, { from, to }, sentOn = new Date()) {
  const { body } = buildEsoEmail(staffName, variations);
  return [
    `Pay variations, fortnight ${from} to ${to}`,
    `Staff: ${staffName || ''}`,
    `Sent to ESO: ${toLocalDateStr(sentOn)}`,
    `Variations: ${variations.length}`,
    '',
    body,
  ].join('\n');
}
