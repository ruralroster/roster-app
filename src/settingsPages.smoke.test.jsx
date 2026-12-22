// Smoke test: the officer Settings tab opens on its list, and every
// settings page opens and renders without throwing. The database client is
// replaced by a stand-in that answers every call with empty results, so
// nothing here reaches Supabase.
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { allSections } from './settingsNav';

import OfficerRosterView from './officer-roster-view-supabase';

// jest.mock is hoisted above the imports, so the views get the stand-in.
jest.mock('./supabaseClient', () => require('./testSupport/emptySupabase').makeEmptyClient());

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

beforeAll(() => {
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
});

async function openSettings() {
  // The leave email's link (?tab=leave) opens Settings straight away, at
  // Leave requests, without drawing the Calendar first.
  window.history.pushState({}, '', '/?tab=leave');
  render(<OfficerRosterView departmentId="dept-1" staffId="staff-1" />);
  await flush(); await flush();
  expect(screen.getByRole('heading', { level: 1, name: 'Leave requests' })).toBeInTheDocument();
  fireEvent.click(screen.getByText('All settings'));
  await flush();
}

test('Settings opens on the grouped list with search', async () => {
  await openSettings();
  expect(screen.getByLabelText('Search settings')).toBeInTheDocument();
  expect(screen.getByText('Department set-up')).toBeInTheDocument();
  expect(screen.getByText('Output and pay')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'invite' } });
  expect(screen.getByText('Staff accounts')).toBeInTheDocument();
  expect(screen.queryByText('Session times')).not.toBeInTheDocument();
});

// Text each Rostering Tools page shows once its own content has drawn.
const CONTENT = {
  'excel-import': 'Roster format',
  'excel-export': 'Number of weeks',
  'week-templates': 'Save week as template',
  'jobs': 'Jobs',
  'leave-requests': 'Add leave',
};

const pages = allSections().filter(s => !s.when);
test.each(pages.map(s => [s.title, s.id]))('page "%s" opens, renders and goes back', async (title, id) => {
  const errors = [];
  const spy = jest.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
  await openSettings();
  fireEvent.click(screen.getByText(title, { selector: 'span' }));
  await flush(); await flush();
  expect(screen.getByText('All settings')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
  if (CONTENT[id]) expect(screen.getAllByText(CONTENT[id], { exact: false }).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByText('All settings'));
  await flush();
  expect(screen.getByLabelText('Search settings')).toBeInTheDocument();
  spy.mockRestore();
  // React render errors (not data-load messages from the empty stand-in)
  expect(errors.filter(e => /The above error occurred|Uncaught|is not a function|Cannot read propert/.test(e))).toEqual([]);
});
