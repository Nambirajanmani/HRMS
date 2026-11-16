// src/routes/teamRoutes.js  (mounted at /api/team) — Manager portal, always limited to the
// caller's own direct reports (src/utils/team.js)
//   GET /api/team/members?search&status         team list with today's status and leave balances
//   GET /api/team/members/:id                   limited profile (no salary, bank, documents, address)
//   GET /api/team/reporting-line                my managers above and my team below
//   GET /api/team/attendance/daily?date          the team's day
//   GET /api/team/attendance/monthly?month       the team's month, per person
//   GET /api/team/attendance/members/:id?month   one team member's days
//   GET /api/team/attendance/export?month        CSV of the team's month
//   GET /api/team/attendance-requests?status     correction requests waiting for me (decide via /api/attendance-requests/:id/decision)
//   GET /api/team/calendar?month&policyId&employeeId   team leave calendar with clash days
//   GET /api/team/dashboard                      today, pending approvals, upcoming leave, events, month trend
//   GET /api/team/reports/:type?from&to&format=csv     attendance | leave | approvals | availability
//   GET/POST/DELETE /api/team/delegations        stand-in while I am away
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { teamMembers, teamMemberProfile, reportingLine, teamCalendar } from '../services/teamService.js';
import { teamDashboard, resolveRange, attendanceReport, leaveReport, approvalsReport, availabilityReport, reportCsv } from '../services/teamReportService.js';
import { myDelegations, delegateCandidates, createDelegation, cancelDelegation } from '../services/delegationService.js';
import { myTeamIds, assertInTeam } from '../utils/team.js';
import { dailyView, monthlyView, employeeMonthView, loadRules, todayLocal } from '../services/attendanceEngine.js';
import { teamRequests as teamAttendanceRequests } from '../services/attendanceRequestService.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { ValidationError } from '../utils/errors.js';
import { sendCsv } from '../utils/csv.js';

const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v || '');
const monthOf = async (q) => { const m = q || todayLocal(await loadRules()).slice(0, 7); if (!isMonth(m)) throw new ValidationError('month must be YYYY-MM', null, 'INVALID_MONTH'); return m; };

const router = express.Router();
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };
const view = [authenticate, requirePermission('team.view')];

router.get('/members', ...view, wrap(async (req, res) => {
  res.json({ status: 'success', data: await teamMembers(req, { search: req.query.search?.trim() || undefined, status: req.query.status || undefined }) });
}));

router.get('/members/:id', ...view, wrap(async (req, res) => {
  res.json({ status: 'success', data: { member: await teamMemberProfile(req, req.params.id) } });
}));

router.get('/reporting-line', ...view, wrap(async (req, res) => {
  res.json({ status: 'success', data: await reportingLine(req) });
}));

router.get('/attendance/daily', ...view, wrap(async (req, res) => {
  const date = req.query.date || todayLocal(await loadRules());
  if (!isDay(date)) throw new ValidationError('date must be YYYY-MM-DD', null, 'INVALID_DATE');
  const ids = await myTeamIds(req);
  res.json({ status: 'success', data: await dailyView(date, { employeeIds: ids, ...(req.query.status && { status: req.query.status }) }) });
}));

router.get('/attendance/monthly', ...view, wrap(async (req, res) => {
  const month = await monthOf(req.query.month);
  res.json({ status: 'success', data: await monthlyView(month, { employeeIds: await myTeamIds(req, { includeExited: true }) }) });
}));

router.get('/attendance/members/:id', ...view, wrap(async (req, res) => {
  await assertInTeam(req, req.params.id, { includeExited: true });
  res.json({ status: 'success', data: await employeeMonthView(req.params.id, await monthOf(req.query.month)) });
}));

router.get('/attendance/export', ...view, wrap(async (req, res) => {
  const month = await monthOf(req.query.month);
  const view = await monthlyView(month, { employeeIds: await myTeamIds(req, { includeExited: true }) });
  const rows = [['Employee ID', 'Name', 'Working days', 'Present', 'Late', 'Half day', 'Work from home', 'Absent', 'On leave', 'Days attended', 'Hours', 'Attendance %', 'Missing check-outs']];
  for (const r of view.rows) {
    const c = r.counts;
    rows.push([r.employee.employeeId, `${r.employee.firstName} ${r.employee.lastName}`, r.workingDays, c.PRESENT, c.LATE, c.HALF_DAY, c.WORK_FROM_HOME, c.ABSENT, c.ON_LEAVE, r.attendedDays, r.hoursWorked, r.attendancePercent, r.missingCheckOut]);
  }
  await createAuditLog(req.user.id, 'READ', 'attendance', null, null, { export: 'team', month, people: view.rows.length }, req);
  sendCsv(res, `team-attendance-${month}.csv`, rows);
}));

router.get('/attendance-requests', authenticate, requirePermission('team.attendance.approve'), wrap(async (req, res) => {
  const status = String(req.query.status || 'PENDING').toUpperCase();
  if (!['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'ALL'].includes(status)) throw new ValidationError('Invalid status', null, 'INVALID_FILTER');
  res.json({ status: 'success', data: await teamAttendanceRequests(req, { status }) });
}));

router.get('/calendar', ...view, wrap(async (req, res) => {
  const month = await monthOf(req.query.month);
  const policyId = /^[0-9a-f-]{36}$/i.test(req.query.policyId || '') ? req.query.policyId : undefined;
  const employeeId = req.query.employeeId || undefined;
  res.json({ status: 'success', data: await teamCalendar(req, { month, policyId, employeeId }) });
}));

// Phase 5: dashboard and team reports (?from&to=YYYY-MM-DD, &format=csv to download)
router.get('/dashboard', ...view, wrap(async (req, res) => res.json({ status: 'success', data: await teamDashboard(req) })));

const REPORTS = { attendance: attendanceReport, leave: leaveReport, approvals: approvalsReport, availability: availabilityReport };
router.get('/reports/:type', authenticate, requirePermission('team.reports'), wrap(async (req, res) => {
  const fn = REPORTS[req.params.type];
  if (!fn) throw new ValidationError('Unknown report', null, 'INVALID_REPORT');
  const { from, to } = await resolveRange({ from: req.query.from, to: req.query.to });
  const data = await fn(req, { from, to });
  if (req.query.format === 'csv') {
    await createAuditLog(req.user.id, 'READ', 'reports', null, null, { export: `team-${req.params.type}`, from, to }, req);
    return sendCsv(res, `team-${req.params.type}-${from}-to-${to}.csv`, reportCsv(req.params.type, data));
  }
  res.json({ status: 'success', data });
}));

// Stand-in while I am away
const delegate = [authenticate, requirePermission('team.delegate')];
router.get('/delegations', ...delegate, wrap(async (req, res) => res.json({ status: 'success', data: await myDelegations(req) })));
router.get('/delegations/candidates', ...delegate, wrap(async (req, res) => res.json({ status: 'success', data: { candidates: await delegateCandidates(req) } })));
router.post('/delegations', ...delegate, wrap(async (req, res) => res.status(201).json({ status: 'success', message: 'Delegate set', data: { delegation: await createDelegation(req.body, req) } })));
router.delete('/delegations/:id', ...delegate, wrap(async (req, res) => res.json({ status: 'success', message: 'Delegation cancelled', data: await cancelDelegation(req.params.id, req) })));

export default router;
