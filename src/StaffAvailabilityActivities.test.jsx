import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import StaffAvailabilityTab from './StaffAvailabilityTab';

// Everything answers empty except the two saves this test watches.
jest.mock('./supabaseClient', () => {
  const base = require('./testSupport/emptySupabase').makeEmptyClient();
  const overrides = {
    __esModule: true,
    updateStaffActivityRestrictions: jest.fn(async () => ({ data: [], error: null })),
    updateStaffCoffeeOrder: jest.fn(async () => ({ data: [], error: null })),
  };
  return new Proxy(base, { get: (t, k) => (k in overrides ? overrides[k] : t[k]) });
});
const client = require('./supabaseClient');

// react-scripts resets mock implementations before each test.
beforeEach(() => {
  client.updateStaffActivityRestrictions.mockImplementation(async () => ({ data: [], error: null }));
  client.updateStaffCoffeeOrder.mockImplementation(async () => ({ data: [], error: null }));
});

const activities = [
  { activity_id: 'ed', name: 'Emergency' },
  { activity_id: 'an', name: 'Anaesthetics' },
];
const staffList = [
  { staff_id: 's1', name: 'Ann Able', rank: 'SMO', active: true, fte: 1, activity_restrictions: ['Anaesthetics', 'Old Clinic'], coffee_order: '' },
];
const staffRanks = [{ rule_id: 'r1', rank: 'SMO' }];

async function openAnn(onStaffChanged = jest.fn()) {
  render(<StaffAvailabilityTab departmentId="dept" staffList={staffList} staffRanks={staffRanks} activities={activities} onStaffChanged={onStaffChanged} />);
  const picker = screen.getAllByRole('combobox')[0];
  await act(async () => { fireEvent.change(picker, { target: { value: 's1' } }); });
  await screen.findByText('Activities they can be offered');
  return onStaffChanged;
}

test('shows the activities a person can be offered, with restricted ones switched off', async () => {
  await openAnn();
  expect(screen.getByLabelText('Emergency')).toBeChecked();
  expect(screen.getByLabelText('Anaesthetics')).not.toBeChecked();
});

test('switching an activity saves the restriction list by activity name', async () => {
  const onStaffChanged = await openAnn();
  await act(async () => { fireEvent.click(screen.getByLabelText('Emergency')); });
  await waitFor(() => expect(client.updateStaffActivityRestrictions)
    .toHaveBeenCalledWith('s1', ['Anaesthetics', 'Old Clinic', 'Emergency']));
  await waitFor(() => expect(onStaffChanged).toHaveBeenCalled());
});

test('a restriction naming an activity that no longer exists can be cleared', async () => {
  await openAnn();
  expect(screen.getByText(/Also blocked from Old Clinic/)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear Old Clinic' })); });
  await waitFor(() => expect(client.updateStaffActivityRestrictions).toHaveBeenCalledWith('s1', ['Anaesthetics']));
});

test('coffee order is set from Staff and availability', async () => {
  await openAnn();
  expect(screen.getByText('Coffee order')).toBeInTheDocument();
});
