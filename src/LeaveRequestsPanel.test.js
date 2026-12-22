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
  getLeaveLimitCounts: jest.fn(async () => ({ data: [] })),
  getLeaveGroupLimits: jest.fn(async () => ({ data: [] })),
  getLeaveLimitOverrides: jest.fn(async () => ({ data: [] })),
  addApprovedLeave: jest.fn(),
  decideLeaveRequest: jest.fn(),
  getStaffBookingsInRange: jest.fn(async () => ({ data: [] })),
  deleteStaffAssignment: jest.fn(),
  getLeaveRequestsEmail: jest.fn(async () => ({ data: '' })),
  saveLeaveRequestsEmail: jest.fn(),
  getStaffLeaveDays: jest.fn(),
  setRankLeaveLimits: jest.fn(),
  setRankLeaveGroup: jest.fn(),
  saveLeaveGroupLimit: jest.fn(),
}));
const client = require('./supabaseClient');

const staff = [
  { staff_id: 'a', name: 'Ann Able', rank: 'Registrar', active: true, fte: 1 },
  { staff_id: 'b', name: 'Ben Best', rank: 'Registrar', active: true, fte: 1 },
];
const staffRanks = [{ rule_id: 'rr', rank: 'Registrar', max_on_leave: 1, sort_order: 1, requires_supervision: true }];
const leaveTypes = [{ leave_type_id: 'al', name: 'Annual Leave', code: 'AL', counts_towards_cap: true }];
const fmt = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
// a leave_limit_counts row for the Registrar rank
const rankRow = (day, approved, pending, softMax, hardMax) => ({ day, scope: 'rank', label: 'Registrar', approved, pending, soft_max: softMax, hard_max: hardMax });

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  client.getLeaveLimitCounts.mockResolvedValue({ data: [] });
  client.getLeaveGroupLimits.mockResolvedValue({ data: [] });
  client.getLeaveLimitOverrides.mockResolvedValue({ data: [] });
  client.getStaffBookingsInRange.mockResolvedValue({ data: [] });
  client.getLeaveRequestsEmail.mockResolvedValue({ data: '' });
  client.getStaffLeaveDays.mockResolvedValue({ data: [] });
  client.addApprovedLeave.mockResolvedValue({ data: 1, error: null });
  client.decideLeaveRequest.mockResolvedValue({ error: null });
  client.deleteStaffAssignment.mockResolvedValue({ error: null });
  client.setRankLeaveLimits.mockResolvedValue({ error: null });
  client.getDepartmentLeaveDays.mockResolvedValue({ data: [{ staff_id: 'a', date: addDays(monday, 2), leave_type_id: 'al' }] });
  client.getDepartmentLeaveRequests.mockResolvedValue({ data: [{
    leave_request_id: 'r1', staff_id: 'b', start_date: addDays(monday, 2), end_date: addDays(monday, 3),
    leave_type_id: 'al', status: 'pending', created_at: new Date().toISOString(),
    staff: { staff_id: 'b', name: 'Ben Best', rank: 'Registrar', fte: 1 }, leave_types: { name: 'Annual Leave', code: 'AL', counts_towards_cap: true },
  }] });
});

it('grid shows approved and waiting leave, flags the rank over its soft limit, and opens the request', async () => {
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Ann Able');
  expect(screen.getByText('(soft limit 1)')).toBeInTheDocument();
  const waiting = screen.getAllByTitle(/Ben Best: AL \(waiting\)/);
  expect(waiting).toHaveLength(2);
  // the day both are away: 2 against a soft limit of 1
  expect(screen.getByTitle('2 Registrars away (1 waiting); soft limit 1: Over the soft limit')).toHaveClass('bg-red-200');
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

it('adds already-approved leave from an empty day, warning about the soft limit and taking them off shifts', async () => {
  const day = addDays(monday, 2); // Ann is on AL and Ben is waiting: Registrars already over their soft limit of 1
  client.getLeaveLimitCounts.mockResolvedValue({ data: [rankRow(day, 1, 1, 1, null)] });
  client.getStaffBookingsInRange.mockResolvedValue({ data: [{ assignment_id: 'x1', date: day, locations: { name: 'ED' } }] });
  const staff3 = [...staff, { staff_id: 'c', name: 'Cal Cole', rank: 'Registrar', active: true, fte: 0.5 }];
  render(<LeaveRequestsPanel departmentId="dept" staff={staff3} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Cal Cole');
  fireEvent.click(screen.getByRole('button', { name: `Add leave for Cal Cole from ${fmt(day)}` }));
  await screen.findByRole('heading', { name: 'Add leave' });
  fireEvent.change(screen.getByLabelText('Leave type'), { target: { value: 'al' } });
  await screen.findByText(/Takes Registrars over the soft limit of 1/);
  expect(client.getLeaveLimitCounts).toHaveBeenCalledWith('dept', 'c', day, day);
  expect(screen.getByText(/Take them off the 1 shift/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Add leave' }).pop());
  await waitFor(() => expect(client.deleteStaffAssignment).toHaveBeenCalledWith('x1'));
  const arg = client.addApprovedLeave.mock.calls[0][0];
  expect(arg).toMatchObject({ staffId: 'c', leaveTypeId: 'al', startDate: day, endDate: day, overrideReason: null });
  expect(arg.hoursPerDay).toBeCloseTo(44 * 0.5 / 7, 1);
});

it('adding leave over a hard limit needs a reason, which is sent', async () => {
  const day = addDays(monday, 2);
  client.getLeaveLimitCounts.mockResolvedValue({ data: [rankRow(day, 1, 1, 1, 1)] });
  const staff3 = [...staff, { staff_id: 'c', name: 'Cal Cole', rank: 'Registrar', active: true, fte: 1 }];
  render(<LeaveRequestsPanel departmentId="dept" staff={staff3} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Cal Cole');
  fireEvent.click(screen.getByRole('button', { name: `Add leave for Cal Cole from ${fmt(day)}` }));
  await screen.findByRole('heading', { name: 'Add leave' });
  fireEvent.change(screen.getByLabelText('Leave type'), { target: { value: 'al' } });
  await screen.findByText(/already at the hard limit of 1/);
  const add = screen.getByRole('button', { name: 'Add leave anyway' });
  expect(add).toBeDisabled();
  fireEvent.change(screen.getByPlaceholderText(/compassionate leave/), { target: { value: 'Compassionate' } });
  expect(add).not.toBeDisabled();
  fireEvent.click(add);
  await waitFor(() => expect(client.addApprovedLeave).toHaveBeenCalled());
  expect(client.addApprovedLeave.mock.calls[0][0].overrideReason).toBe('Compassionate');
});

it('approving a request over a hard limit needs a reason, passed to decide_leave_request', async () => {
  const req = { start: addDays(monday, 2), end: addDays(monday, 3) };
  client.getLeaveLimitCounts.mockResolvedValue({ data: [rankRow(req.start, 1, 0, 1, 1), rankRow(req.end, 0, 0, 1, 1)] });
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={[{ ...staffRanks[0], hard_max_on_leave: 1 }]} leaveTypes={leaveTypes} />);
  await screen.findByText('Ann Able');
  fireEvent.click(screen.getAllByTitle(/Ben Best: AL \(waiting\)/)[0]);
  await screen.findByText(/Registrars are already at the hard limit of 1 on approved leave on 1 day/);
  expect(client.getLeaveLimitCounts).toHaveBeenCalledWith('dept', 'b', expect.any(String), expect.any(String));
  const approve = screen.getByRole('button', { name: 'Approve anyway' });
  expect(approve).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Reason to approve over the hard limit'), { target: { value: 'Wedding booked a year ago' } });
  fireEvent.click(approve);
  await waitFor(() => expect(client.decideLeaveRequest).toHaveBeenCalled());
  const [id, ok, , , reason] = client.decideLeaveRequest.mock.calls[0];
  expect([id, ok, reason]).toEqual(['r1', true, 'Wedding booked a year ago']);
});

it('a hard-limit refusal from the database (someone approved first) asks for a reason', async () => {
  client.decideLeaveRequest.mockResolvedValueOnce({ error: { message: 'Over the hard limit: registrar.', hint: 'leave_hard_limit' } });
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Ann Able');
  fireEvent.click(screen.getAllByTitle(/Ben Best: AL \(waiting\)/)[0]);
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  await screen.findByLabelText('Reason to approve over the hard limit');
  expect(screen.getByText(/Give a reason below to approve it anyway/)).toBeInTheDocument();
});

it('shows a row for all junior staff when a seniority limit is set', async () => {
  client.getLeaveGroupLimits.mockResolvedValue({ data: [{ leave_group: 'junior', soft_max: 1, hard_max: 2 }] });
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('(soft 1, hard 2)');
  expect(screen.getByTitle('2 junior staff away (1 waiting); soft 1, hard 2: Over the soft limit')).toBeInTheDocument();
});

it('saves a rank\'s soft and hard limit from Leave limits', async () => {
  const onRanksChanged = jest.fn();
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} onRanksChanged={onRanksChanged} />);
  await screen.findByText('Ann Able');
  fireEvent.click(screen.getByRole('button', { name: 'Leave limits' }));
  const hard = screen.getByLabelText('Registrar hard limit');
  fireEvent.change(hard, { target: { value: '2' } });
  fireEvent.blur(hard);
  await waitFor(() => expect(client.setRankLeaveLimits).toHaveBeenCalledWith('rr', 1, 2));
  await waitFor(() => expect(onRanksChanged).toHaveBeenCalled());
});

it('refuses a hard limit below the soft limit without saving', async () => {
  render(<LeaveRequestsPanel departmentId="dept" staff={staff} staffRanks={staffRanks} leaveTypes={leaveTypes} />);
  await screen.findByText('Ann Able');
  fireEvent.click(screen.getByRole('button', { name: 'Leave limits' }));
  const hard = screen.getByLabelText('Registrar hard limit');
  fireEvent.change(hard, { target: { value: '0' } });
  fireEvent.blur(hard);
  await screen.findByText(/can't be below the soft limit/);
  expect(client.setRankLeaveLimits).not.toHaveBeenCalled();
});
