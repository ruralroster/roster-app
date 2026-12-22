import { makeCardActivityLookup } from './cardActivity';

const cards = [
  // Theatre 1 on 1 Dec: a GP list in the morning, anaesthetics in the afternoon.
  { theatre_activity_id: 'gp-am', date: '2026-12-01', location_id: 'th1', activity_id: 'gp' },
  { theatre_activity_id: 'anaes-pm', date: '2026-12-01', location_id: 'th1', activity_id: 'anaes' },
  // ED on its own.
  { theatre_activity_id: 'ed-day', date: '2026-12-01', location_id: 'ed', activity_id: 'ed' },
];

describe('makeCardActivityLookup', () => {
  const activityOf = makeCardActivityLookup(cards);

  it('uses the booking’s own card, not whichever card in the location was read last', () => {
    expect(activityOf({ theatre_activity_id: 'gp-am', date: '2026-12-01', location_id: 'th1' })).toBe('gp');
    expect(activityOf({ theatre_activity_id: 'anaes-pm', date: '2026-12-01', location_id: 'th1' })).toBe('anaes');
  });

  it('falls back to date + location for an old booking only when the location had one activity', () => {
    expect(activityOf({ theatre_activity_id: null, date: '2026-12-01', location_id: 'ed' })).toBe('ed');
  });

  it('counts an old booking in a shared location towards no activity rather than guessing', () => {
    expect(activityOf({ theatre_activity_id: null, date: '2026-12-01', location_id: 'th1' })).toBeNull();
  });

  it('gives nothing for a card it was not given', () => {
    expect(activityOf({ theatre_activity_id: 'gone', date: '2026-12-01', location_id: 'ed' })).toBeNull();
    expect(activityOf({ theatre_activity_id: null, date: '2026-12-02', location_id: 'ed' })).toBeNull();
  });

  it('two cards of the same activity in one place are not ambiguous', () => {
    const lookup = makeCardActivityLookup([
      { theatre_activity_id: 'a', date: '2026-12-01', location_id: 'w', activity_id: 'ward' },
      { theatre_activity_id: 'b', date: '2026-12-01', location_id: 'w', activity_id: 'ward' },
    ]);
    expect(lookup({ theatre_activity_id: null, date: '2026-12-01', location_id: 'w' })).toBe('ward');
  });

  it('reads another value with pick', () => {
    const nameOf = makeCardActivityLookup(
      [{ theatre_activity_id: 'x', date: '2026-12-01', location_id: 'th1', activity_types: { name: 'Anaesthetics' } }],
      c => c.activity_types?.name || null,
    );
    expect(nameOf({ theatre_activity_id: 'x' })).toBe('Anaesthetics');
  });
});
