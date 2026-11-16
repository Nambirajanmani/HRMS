// src/routes/attendanceRequestRoutes.js  (mounted at /api/attendance-requests)
//   POST /api/attendance-requests                  employee: ask to fix own day
//   GET  /api/attendance-requests/my               employee: own requests
//   POST /api/attendance-requests/:id/cancel       employee: cancel own pending request
//   GET  /api/attendance-requests?status&departmentId&search&page   HR/Admin queue
//   POST /api/attendance-requests/:id/decision     HR/Admin: { action: APPROVE|REJECT, comment }
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createRequest, myRequests, cancelRequest, listRequests, decideRequest } from '../services/attendanceRequestService.js';
import { ValidationError } from '../utils/errors.js';

const router = express.Router();
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };
const self = [authenticate, requirePermission('attendance.regularize.self')];
const manage = [authenticate, requirePermission('attendance.manage')];

router.post('/', ...self, wrap(async (req, res) => {
  const request = await createRequest(req.body, req);
  res.status(201).json({ status: 'success', message: 'Request sent to HR', data: { request } });
}));

router.get('/my', ...self, wrap(async (req, res) => {
  res.json({ status: 'success', data: { requests: req.user.employee?.id ? await myRequests(req.user.employee.id) : [] } });
}));

router.post('/:id/cancel', ...self, wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Request cancelled', data: { request: await cancelRequest(req.params.id, req) } });
}));

router.get('/', ...manage, wrap(async (req, res) => {
  const status = String(req.query.status || 'PENDING').toUpperCase();
  if (!['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'ALL'].includes(status)) throw new ValidationError('Invalid status', null, 'INVALID_FILTER');
  const departmentId = /^[0-9a-f-]{36}$/i.test(req.query.departmentId || '') ? req.query.departmentId : undefined;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const stage = ['MANAGER', 'HR'].includes(req.query.stage) ? req.query.stage : undefined;
  res.json({ status: 'success', data: await listRequests({ status, stage, departmentId, search: req.query.search?.trim() || undefined, page }) });
}));

// The assigned manager (team.attendance.approve) or HR/Admin; the service checks which request is whose
router.post('/:id/decision', authenticate, requirePermission('attendance.manage', 'team.attendance.approve'), wrap(async (req, res) => {
  const request = await decideRequest(req.params.id, req.body, req);
  res.json({ status: 'success', message: `Request ${request.status.toLowerCase()}`, data: { request } });
}));

export default router;
