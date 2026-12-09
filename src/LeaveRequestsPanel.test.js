import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LeaveRequestsPanel from './LeaveRequestsPanel';
import { addDays, mondayOf } from './leavePlanning';

const d = new Date();
const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monday = mondayOf(today);

jest.mock('./supabaseClient', () => ({
  getDepartmentLeaveRequests: jest.fn(),
  getDepartmentLeaveDays: jest.fn(),
  getLeaveCounts: jest.fn(async () => ({ data: [] })),
  decideLeaveRequest: jest.fn(),
  getStaffBookingsInRange: jest.fn(async () => ({ data: [] })),
  deleteStaffAssignment: jest.fn(),
  getLeaveRequestsEmail: jest.fn(async () => ({ data: '' })),
  saveLeaveRequestsEmail: jest.fn(),
}));
const client = require('./supabaseClient');

const staff = [
  { staff_id: 'a', name: 'Ann Able', rank: 'Registrar', active: true, fte: 1 },
  { staff_id: 'b', name: 'Ben Best', rank: 'Registrar', active: true, fte: 1 },
];
const staffRanks = [{ rank: 'Registrar', max_on_leave: 1, sort_order: 1 }];
const leaveTypes = [{ leave_type_id: 'al', name: 'Annual Leave', code: 'AL', counts_towards_cap: true }];

beforeEach(() => {
  localStorage.clear();
  client.getLeaveCounts.mockResolvedValue({ data: [] });
  client.getStaffBookingsInRange.mockResolvedValue({ data: [] });
  client.getLeaveRequestsEmail.mockResolvedValue({ data: '' });
  client.getDepartmentLeaveDays.mockResolvedValue({ data: [{ staff_id: 'a', date: addDays(monday, 2), leave_type_id: 'al' }] });
  client.getDepartmentLeaveRequests.mockResolvedValue({ data: [{
    leave_request_id: 'r1', staff_id: 'b', start_date: addDays(monday, 2), end_date: addDays(monday, 3),
    leave_type_id: 'al', status: 'pending', created_at: new Date().toISOString(),
    staff: { staff_id: 'b', name: 'Ben Best', rank: 'Registrar', fte: 1 }, leave_types: { name: 'Annual Leave', code: 'AL', counts_towards_cap: true },
  }] });
});

it('grid shows approved and waiting leave, flags the rank over its max, and opens the request', async () => {
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Ann Able');
  expect(screen.getByText('(max 1 away)')).toBeInTheDocument();
  const waiting = screen.getAllByTitle(/Ben Best: AL \(waiting\)/);
  expect(waiting).toHaveLength(2);
  // the day both are away: 2 of max 1
  expect(screen.getByTitle('2 of 1 away (1 waiting)')).toHaveClass('bg-red-200');
  fireEvent.click(waiting[0]);
  await screen.findByRole('button', { name: 'Approve' });
});

it('month view lists who is away and switches to list', async () => {
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Ann Able');
  fireEvent.click(screen.getByRole('button', { name: 'Month' }));
  await waitFor(() => expect(screen.getAllByText(/Able AL/).length).toBeGreaterThan(0));
  expect(screen.getAllByText(/Best AL/).length).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  await screen.findByText('Waiting for a decision (1)');
});
