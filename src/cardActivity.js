// Which activity a booking was worked against.
//
// Each booking (staff_assignments) carries the card it belongs to
// (theatre_activity_id, since 2026-08-17_staff_assignments_theatre_activity.sql).
// A location can hold more than one card on a day (Theatre 1 with an
// anaesthetics list in the morning and a GP procedural list in the
// afternoon, or a day card and a night card), so date + location alone
// can't say which one a person was on. Matching that way credited
// everyone in the location with whichever card happened to be read last,
// e.g. anaesthetics exposure for a doctor who was on the other list.
//
// So: the booking's own card first. Only an old booking with no card
// stamped falls back to date + location, and only where that location had
// exactly one activity that day; where it had more, the booking counts
// towards no activity rather than a guessed one.
//
// cards: theatre_activities rows with theatre_activity_id, date,
// location_id and the value wanted (pick reads it from a row).
// Returns (booking) => value, or null when it can't be told.
export function makeCardActivityLookup(cards, pick = (card) => card.activity_id) {
  const byId = new Map();
  const byPlaceDay = new Map(); // `${date}|${location_id}` -> Set of values
  for (const card of cards || []) {
    const value = pick(card) ?? null;
    if (card.theatre_activity_id) byId.set(card.theatre_activity_id, value);
    const key = `${card.date}|${card.location_id}`;
    if (!byPlaceDay.has(key)) byPlaceDay.set(key, new Set());
    byPlaceDay.get(key).add(value);
  }
  return (booking) => {
    if (booking.theatre_activity_id) {
      return byId.has(booking.theatre_activity_id) ? byId.get(booking.theatre_activity_id) : null;
    }
    const values = byPlaceDay.get(`${booking.date}|${booking.location_id}`);
    return values && values.size === 1 ? [...values][0] : null;
  };
}
