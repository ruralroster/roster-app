// ============================================================
// PICKING A STAFF MEMBER IN "ADD A COFFEE FOR TODAY"
// ============================================================
//
// The Coffee popup's add form (staffRosterView.jsx) lets you type a name.
// When it matches someone in the department, they're offered in a
// dropdown; picking them fills in their saved order (staff.coffee_order),
// which can still be changed for today. What's added is a one-day
// coffee_order_extras row: the person's saved order is never changed here.
//
// Kept out of coffeeUtils.js on purpose: that file is copied byte for byte
// into the Edge Functions (see coffeeDay.js), which don't need this.

import { NO_COFFEE, parseCoffeeOrder } from './coffeeUtils.js';

const words = (text) => (text || '').trim().toLowerCase().split(/\s+/).filter(Boolean);

// Staff whose name fits what's typed: every typed word has to start one of
// the words in their name, in any order, so "jo sm", "smith" and "jane s"
// all find "Jane Smith". Names are a single staff.name column holding
// first and last name. Inactive staff are left out. Best fits first: a
// name starting with the first typed word, then by name.
// staff: [{ staff_id, name, rank, coffee_order, active }]
export function matchStaffByName(staff, query, limit = 8) {
  const typed = words(query);
  if (typed.length === 0) return [];
  const matches = [];
  for (const person of staff || []) {
    if (!person || person.active === false || !(person.name || '').trim()) continue;
    const nameWords = words(person.name);
    if (!typed.every(t => nameWords.some(w => w.startsWith(t)))) continue;
    matches.push({ person, startsWithFirst: nameWords[0].startsWith(typed[0]) });
  }
  matches.sort((a, b) => (b.startsWithFirst - a.startsWithFirst) || a.person.name.localeCompare(b.person.name));
  return matches.slice(0, limit).map(m => m.person);
}

// What the add form starts with once someone is picked.
//   hasSavedOrder - false for a blank order, and for a saved "No Coffee"
//                   (a coffee is being added for them, so one has to be
//                   chosen); the form then waits for a drink to be picked.
//   coffeeType, milkType, extraShot - their saved order, or '' / null /
//                   false when there's none.
export function savedOrderForPick(coffeeOrder) {
  const blank = !(coffeeOrder || '').trim();
  const parsed = parseCoffeeOrder(coffeeOrder);
  if (blank || parsed.coffeeType === NO_COFFEE) {
    return { hasSavedOrder: false, savedNoCoffee: !blank, coffeeType: '', milkType: null, extraShot: false };
  }
  return { hasSavedOrder: true, savedNoCoffee: false, ...parsed };
}

// The picked person is rostered today and not taken off today's list:
// adding a coffee for them as well could order two. The popup takes them
// off today's list when the new coffee is added, so the coffee chosen here
// replaces their usual one for today only.
// todaysList: everyone rostered today ([{ staff_id }], the popup's
// coffeeModalStaff, before the session and location filters).
// removedStaffIds: Set of staff taken off today's list.
export function alreadyOnTodaysList(staffId, todaysList, removedStaffIds) {
  if (!staffId) return false;
  return (todaysList || []).some(p => p.staff_id === staffId) && !(removedStaffIds && removedStaffIds.has(staffId));
}
