import { fortnightPromptInfo, variationsThisFortnight, fortnightPromptDue, fortnightFilename, matchVariationFiles, buildFortnightFileText, FORTNIGHT_MIN_VARIATIONS } from './variationsFortnight';
import { parseEsoSummaryLines, variationRef } from './callbackUtils';

// Pay fortnight 2026-12-21 (Mon) to 2027-01-03 (Sun); its Thursday is 31 Dec.
describe('fortnightPromptInfo', () => {
  it('finds the Thursday before the fortnight ends', () => {
    expect(fortnightPromptInfo('2026-12-23')).toEqual({ from: '2026-12-21', to: '2027-01-03', thursday: '2026-12-31', inWindow: false });
  });
  it('is in the window from that Thursday to the last Sunday', () => {
    expect(fortnightPromptInfo('2026-12-30').inWindow).toBe(false);
    expect(fortnightPromptInfo('2026-12-31').inWindow).toBe(true);
    expect(fortnightPromptInfo('2027-01-03').inWindow).toBe(true);
    expect(fortnightPromptInfo('2027-01-04')).toMatchObject({ from: '2027-01-04', thursday: '2027-01-14', inWindow: false });
  });
  it('never treats the first week\'s Thursday as the prompt', () => {
    expect(fortnightPromptInfo('2026-12-24').inWindow).toBe(false);
  });
});

const row = (id, startedAt) => ({ callback_id: id, started_at: startedAt, ended_at: startedAt });

describe('variationsThisFortnight and fortnightPromptDue', () => {
  const thursday = new Date('2026-12-31T09:00:00');
  it('needs at least one', () => {
    expect(FORTNIGHT_MIN_VARIATIONS).toBe(1);
  });
  it('counts only unsent variations from this fortnight', () => {
    const unsent = [row('a', '2026-12-18T22:00:00'), row('b', '2026-12-22T22:00:00')];
    expect(variationsThisFortnight(unsent, thursday).map(r => r.callback_id)).toEqual(['b']);
    expect(fortnightPromptDue(unsent, thursday)).toBe(true);
  });
  it('is not due with only last fortnight\'s', () => {
    expect(fortnightPromptDue([row('a', '2026-12-18T22:00:00')], thursday)).toBe(false);
  });
  it('is not due before the Thursday', () => {
    expect(fortnightPromptDue([row('b', '2026-12-22T22:00:00')], new Date('2026-12-30T09:00:00'))).toBe(false);
  });
  it('is not due with none', () => {
    expect(fortnightPromptDue([], thursday)).toBe(false);
  });
});

describe('fortnight file', () => {
  it('is named for the fortnight', () => {
    expect(fortnightFilename('2026-12-21', '2027-01-03')).toBe('Rstar variations 2026-12-21 to 2027-01-03.txt');
  });

  const id1 = '4f2k0000-0000-0000-0000-000000000001';
  const id2 = '9abc0000-0000-0000-0000-000000000002';
  const ref1 = variationRef(id1);
  const ref2 = variationRef(id2);
  const fileFor = (ref, patients) => `Pay variation\nRef: ${ref}\n\nRSTAR|${ref}|Callback|2026-12-22|22:00|23:00|60|Dr A|ED On-Call|${patients}\n`;

  it('keeps only files for unsent variations', () => {
    const { details, usedFiles, skippedFiles } = matchVariationFiles([
      { name: 'one.txt', text: fileFor(ref1, '1234567, 7654321') },
      { name: 'old.txt', text: fileFor('V-ZZZZ', '1111111') },
      { name: 'shopping.txt', text: 'milk' },
    ], [ref1, ref2]);
    expect(details).toEqual({ [ref1]: { patients: ['1234567', '7654321'] } });
    expect(usedFiles).toEqual(['one.txt']);
    expect(skippedFiles).toEqual(['old.txt', 'shopping.txt']);
  });

  it('can be read back by the prompts', () => {
    const variations = [
      { ref: ref1, kind: 'callback', label: 'ED On-Call', startedAt: '2026-12-22T22:00:00', endedAt: '2026-12-22T23:00:00', patients: ['1234567', '7654321'] },
      { ref: ref2, kind: 'overtime', label: 'ED Day', startedAt: '2026-12-29T17:00:00', endedAt: '2026-12-29T18:30:00', rosteredStart: '08:00:00', rosteredEnd: '17:00:00' },
    ];
    const text = buildFortnightFileText('Dr A', variations, { from: '2026-12-21', to: '2027-01-03' }, new Date('2026-12-31T09:00:00'));
    expect(text.startsWith('Pay variations, fortnight 2026-12-21 to 2027-01-03\nStaff: Dr A\nSent to ESO: 2026-12-31\nVariations: 2\n')).toBe(true);
    expect(text).toContain('For the MEDAVAC form:');
    const lines = parseEsoSummaryLines(text);
    expect(lines.map(l => l.ref)).toEqual([ref1, ref2]);
    expect(lines[0].patients).toEqual(['1234567', '7654321']);
    expect(matchVariationFiles([{ name: 'f.txt', text }], [ref1]).details[ref1].patients).toEqual(['1234567', '7654321']);
  });
});
