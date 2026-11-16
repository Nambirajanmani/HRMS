// src/routes/leaveRequestRoutes.js  (mounted at /api/leave)
//   GET    /api/leave?status&departmentId&employeeId&policyId&from&to&search&page&limit   (Admin)
//   GET    /api/leave/my-history                     own requests (employee portal)
//   GET    /api/leave/calendar?month=YYYY-MM&departmentId&includePending=true          (Admin)
//   GET    /api/leave/:id
//   POST   /api/leave                                apply (Admin may pass employeeId)
//   POST   /api/leave/:id/decision                   { action: APPROVE|REJECT, comment, allowNegativeBalance }
//   POST   /api/leave/:id/approve-reject             legacy alias of /decision
//   POST   /api/leave/:id/cancel                     { reason }
//   DELETE /api/leave/:id                            legacy alias of cancel
import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { can } from '../config/permissions.js';
import { myTeamIds } from '../utils/team.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import {
  listRequests, myRequests, leaveCalendar, createRequest, decideRequest, cancelRequest, teamRequests, decideCancellation,
} from '../services/leaveService.js';

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };
const int = (v, d, min, max) => { const n = parseInt(v, 10); return Number.isNaN(n) ? d : Math.min(max, Math.max(min, n)); };

const readFilters = (q) => {
  const f = {};
  for (const k of ['departmentId', 'employeeId', 'policyId']) {
    if (q[k]) {
      if (!UUID.test(q[k])) throw new ValidationError(`Invalid ${k}`, null, 'INVALID_FILTER');
      f[k] = q[k];
    }
  }
  if (q.status) {
    if (!STATUSES.includes(q.status)) throw new ValidationError('Invalid status', null, 'INVALID_FILTER');
    f.status = q.status;
  }
  for (const k of ['from', 'to']) {
    if (q[k]) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(q[k])) throw new ValidationError(`${k} must be YYYY-MM-DD`, null, 'INVALID_FILTER');
      f[k] = q[k];
    }
  }
  if (q.search?.trim()) f.search = q.search.trim();
  if (q.stage) {
    if (!String(q.stage).split(',').every((s) => ['MANAGER', 'HR', 'ADMIN'].includes(s))) throw new ValidationError('Invalid stage', null, 'INVALID_FILTER');
    f.stage = String(q.stage);
  }
  return f;
};

// ---- static paths first (before /:id) ----

router.get('/', authenticate, requirePermission('leave.view'), wrap(async (req, res) => {
  const data = await listRequests({ ...readFilters(req.query), page: int(req.query.page, 1, 1, 100000), limit: int(req.query.limit, 20, 1, 100) });
  res.json({ status: 'success', data });
}));

router.get('/my-history', authenticate, requirePermission('leave.view.own'), wrap(async (req, res) => {
  if (!req.user.employee?.id) return res.json({ status: 'success', data: { requests: [] } });
  res.json({ status: 'success', data: { requests: await myRequests(req.user.employee.id) } });
}));

// Requests where the caller is the first approver (their direct reports)
router.get('/team', authenticate, requirePermission('leave.approve.team'), wrap(async (req, res) => {
  if (!req.user.employee?.id) return res.json({ status: 'success', data: { requests: [], pending: 0 } });
  const view = ['history', 'cancellations'].includes(req.query.view) ? req.query.view : 'pending';
  res.json({ status: 'success', data: await teamRequests(req.user.employee.id, { view, teamIds: await myTeamIds(req) }) });
}));

router.get('/calendar', authenticate, requirePermission('leave.view'), wrap(async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ValidationError('month must be YYYY-MM', null, 'INVALID_MONTH');
  const { departmentId } = readFilters({ departmentId: req.query.departmentId });
  res.json({ status: 'success', data: await leaveCalendar({ month, departmentId, includePending: req.query.includePending === 'true' }) });
}));

// ---- single request ----

router.get('/:id', authenticate, requirePermission('leave.view', 'leave.view.own'), wrap(async (req, res) => {
  const request = await prisma.leaveRequest.findUnique({
    where: { id: req.params.id },
    include: { employee: { select: { id: true, employeeId: true, firstName: true, lastName: true } }, policy: true },
  });
  if (!request) throw new NotFoundError('Leave request not found');
  if (!can(req.user.role, 'leave.view') && request.employeeId !== req.user.employee?.id) {
    throw new AuthorizationError('You can only view your own requests', null, 'ACCESS_DENIED');
  }
  res.json({ status: 'success', data: { request } });
}));

router.post('/', authenticate, requirePermission('leave.request', 'leave.approve'), wrap(async (req, res) => {
  const isAdmin = can(req.user.role, 'leave.approve');
  const request = await createRequest(req.body, req, { isAdmin });
  res.status(201).json({ status: 'success', message: `Leave request submitted for ${request.days} working day(s)`, data: { request } });
}));

const decide = wrap(async (req, res) => {
  // legacy body { action: 'APPROVE'|'REJECT', comments }
  const body = { ...req.body, comment: req.body?.comment ?? req.body?.comments ?? req.body?.rejectionReason };
  const request = await decideRequest(req.params.id, body, req);
  const message = request.status === 'PENDING' && request.stage === 'HR' ? 'Approved by manager; sent to HR for final approval' : `Leave ${request.status.toLowerCase()}`;
  res.json({ status: 'success', message, data: { request } });
});
// Managers may decide their team's first step; the service checks who may act at each stage
router.post('/:id/decision', authenticate, requirePermission('leave.approve', 'leave.approve.team'), decide);
router.post('/:id/approve-reject', authenticate, requirePermission('leave.approve', 'leave.approve.team'), decide);

const cancel = wrap(async (req, res) => {
  const request = await cancelRequest(req.params.id, req.body, req, { isAdmin: can(req.user.role, 'leave.approve') });
  res.json({ status: 'success', message: request.cancellationPending ? 'Cancellation requested; your manager will review it' : 'Leave request cancelled', data: { request } });
});
// The first approver (or HR/Admin) decides a request to cancel approved leave: { action, comment }
router.post('/:id/cancel-decision', authenticate, requirePermission('leave.approve', 'leave.approve.team'), wrap(async (req, res) => {
  const request = await decideCancellation(req.params.id, req.body, req);
  res.json({ status: 'success', message: request.status === 'CANCELLED' ? 'Leave cancelled and balance restored' : 'Cancellation refused', data: { request } });
}));
router.post('/:id/cancel', authenticate, requirePermission('leave.request', 'leave.approve'), cancel);
router.delete('/:id', authenticate, requirePermission('leave.request', 'leave.approve'), cancel);

export default router;
