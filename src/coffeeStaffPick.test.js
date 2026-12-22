import { matchStaffByName, savedOrderForPick, alreadyOnTodaysList } from './coffeeStaffPick';

const staff = [
  { staff_id: 'a', name: 'Jane Smith', coffee_order: 'Flat White - Oat Milk', active: true },
  { staff_id: 'b', name: 'John Smithers', coffee_order: '', active: true },
  { staff_id: 'c', name: 'Mary Jones', coffee_order: 'No Coffee', active: true },
  { staff_id: 'd', name: 'Sam Smith', coffee_order: 'Latte - Whole Milk', active: false },
  { staff_id: 'e', name: 'Anne-Marie Lee', coffee_order: null },
];

describe('matchStaffByName', () => {
  test('nothing typed, nothing offered', () => {
    expect(matchStaffByName(staff, '')).toEqual([]);
    expect(matchStaffByName(staff, '   ')).toEqual([]);
  });

  test('matches first or last name, by the start of each word', () => {
    expect(matchStaffByName(staff, 'smith').map(p => p.staff_id)).toEqual(['a', 'b']);
    expect(matchStaffByName(staff, 'jo').map(p => p.staff_id)).toEqual(['b', 'c']);
    expect(matchStaffByName(staff, 'mith')).toEqual([]);
  });

  test('every typed word has to fit, in any order', () => {
    expect(matchStaffByName(staff, 'jane s').map(p => p.staff_id)).toEqual(['a']);
    expect(matchStaffByName(staff, 'smith jane').map(p => p.staff_id)).toEqual(['a']);
    expect(matchStaffByName(staff, 'jane jones')).toEqual([]);
  });

  test('a name starting with the first typed word comes first', () => {
    const people = [
      { staff_id: 'x', name: 'Alex Jordan' },
      { staff_id: 'y', name: 'Jordan Bell' },
    ];
    expect(matchStaffByName(people, 'jordan').map(p => p.staff_id)).toEqual(['y', 'x']);
  });

  test('ignores case and leaves out inactive staff', () => {
    expect(matchStaffByName(staff, 'SAM')).toEqual([]);
    expect(matchStaffByName(staff, 'ANNE').map(p => p.staff_id)).toEqual(['e']);
  });

  test('keeps to the limit', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ staff_id: String(i), name: `Pat ${String(i).padStart(2, '0')}` }));
    expect(matchStaffByName(many, 'pat')).toHaveLength(8);
    expect(matchStaffByName(many, 'pat', 3)).toHaveLength(3);
  });
});

describe('savedOrderForPick', () => {
  test('a saved order fills in', () => {
    expect(savedOrderForPick('Flat White - Oat Milk + Xtra Shot')).toEqual({
      hasSavedOrder: true, savedNoCoffee: false, coffeeType: 'Flat White', milkType: 'Oat Milk', extraShot: true,
    });
    expect(savedOrderForPick('Long Black - No Milk')).toMatchObject({ hasSavedOrder: true, coffeeType: 'Long Black', milkType: 'No Milk' });
  });

  test('no saved order leaves the coffee to be chosen', () => {
    for (const blank of ['', '  ', null, undefined]) {
      expect(savedOrderForPick(blank)).toEqual({ hasSavedOrder: false, savedNoCoffee: false, coffeeType: '', milkType: null, extraShot: false });
    }
  });

  test('a saved No Coffee also leaves it to be chosen', () => {
    expect(savedOrderForPick('No Coffee')).toEqual({ hasSavedOrder: false, savedNoCoffee: true, coffeeType: '', milkType: null, extraShot: false });
  });
});

describe('alreadyOnTodaysList', () => {
  const today = [{ staff_id: 'a' }, { staff_id: 'b' }];
  test('rostered today and not taken off', () => {
    expect(alreadyOnTodaysList('a', today, new Set())).toBe(true);
  });
  test('taken off today, or not rostered', () => {
    expect(alreadyOnTodaysList('a', today, new Set(['a']))).toBe(false);
    expect(alreadyOnTodaysList('z', today, new Set())).toBe(false);
    expect(alreadyOnTodaysList(null, today, new Set())).toBe(false);
  });
});
