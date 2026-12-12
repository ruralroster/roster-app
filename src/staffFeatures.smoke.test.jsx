// Smoke test: every staff tab and every staff Settings page draws without
// throwing. The database client is an empty stand-in, so nothing here
// reaches Supabase.
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

import StaffRosterView from './staffRosterView';

// jest.mock is hoisted above the imports, so the views get the stand-in.
jest.mock('./supabaseClient', () => require('./testSupport/emptySupabase').makeEmptyClient());

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

beforeAll(() => {
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
});

const renderErrors = (errors) => errors.filter(e => /The above error occurred|Uncaught|is not a function|Cannot read propert/.test(e));

const TABS = ['Week', 'Phone Book', 'Variation', 'Day'];
test.each(TABS)('staff tab "%s" draws', async (label) => {
  const errors = [];
  const spy = jest.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
  window.history.pushState({}, '', '/');
  render(<StaffRosterView departmentId="dept-1" staffId="staff-1" />);
  await flush(); await flush();
  fireEvent.click(screen.getAllByText(label, { selector: 'div' }).pop());
  await flush(); await flush();
  spy.mockRestore();
  expect(renderErrors(errors)).toEqual([]);
});

const SUB_TABS = ['Profile', 'Restrictions', 'Coffee', 'Availability', 'Leave', 'Notifications', 'Security', 'Walkthrough'];
test.each(SUB_TABS)('staff Settings page "%s" draws', async (label) => {
  const errors = [];
  const spy = jest.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
  window.history.pushState({}, '', '/');
  render(<StaffRosterView departmentId="dept-1" staffId="staff-1" />);
  await flush(); await flush();
  fireEvent.click(screen.getAllByText('Settings', { selector: 'div' }).pop());
  await flush();
  fireEvent.click(screen.getAllByRole('button', { name: label })[0]);
  await flush(); await flush();
  spy.mockRestore();
  expect(renderErrors(errors)).toEqual([]);
});
