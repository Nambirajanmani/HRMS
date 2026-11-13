// src/routes/leaveBalanceRoutes.js  (mounted at /api/leave-balances)
//   GET  /api/leave-balances?year&employeeId&departmentId&search&page&limit   (Admin)
//   GET  /api/leave-balances/my?year                    own balances (employee portal)
//   POST /api/leave-balances/allocate                   { year, policyIds?, employeeIds? }
//   POST /api/leave-balances/:id/adjust                 { delta, reason }
//   POST /api/leave-balances/:id/adjustment             legacy alias of /adjust
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { ValidationError } from '../utils/errors.js';
import { listBalances, myBalances, allocateYear, adjustBalance } from '../services/leaveService.js';

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };
const int = (v, d, min, max) => { const n = parseInt(v, 10); return Number.isNaN(n) ? d : Math.min(max, Math.max(min, n)); };
const year = (v) => int(v, new Date().getFullYear(), 2000, 2100);

router.get('/', authenticate, requirePermission('leave.balances.view'), wrap(async (req, res) => {
  for (const k of ['employeeId', 'departmentId']) {
    if (req.query[k] && !UUID.test(req.query[k])) throw new ValidationError(`Invalid ${k}`, null, 'INVALID_FILTER');
  }
  const data = await listBalances({
    year: year(req.query.year),
    employeeId: req.query.employeeId,
    departmentId: req.query.departmentId,
    search: req.query.search?.trim() || undefined,
    page: int(req.query.page, 1, 1, 100000),
    limit: int(req.query.limit, 50, 1, 200),
  });
  res.json({ status: 'success', data });
}));

router.get('/my', authenticate, requirePermission('leave.balances.view.own'), wrap(async (req, res) => {
  if (!req.user.employee?.id) return res.json({ status: 'success', data: {}, details: [] });
  const { summary, details } = await myBalances(req.user.employee.id, year(req.query.year));
  // data = { "Casual Leave": remaining } (shape used by the employee page) + details
  res.json({ status: 'success', data: summary, details });
}));

router.post('/allocate', authenticate, requirePermission('leave.balances.manage'), wrap(async (req, res) => {
  const y = Number(req.body?.year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new ValidationError('Enter a valid year', null, 'INVALID_YEAR');
  const result = await allocateYear({ year: y, policyIds: req.body?.policyIds, employeeIds: req.body?.employeeIds }, req);
  res.json({
    status: 'success',
    message: result.created
      ? `Created ${result.created} balance(s) for ${y}. Existing balances were not changed.`
      : `All balances for ${y} already exist.`,
    data: result,
  });
}));

const adjust = wrap(async (req, res) => {
  const balance = await adjustBalance(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Balance adjusted', data: { balance } });
});
router.post('/:id/adjust', authenticate, requirePermission('leave.balances.manage'), adjust);
router.post('/:id/adjustment', authenticate, requirePermission('leave.balances.manage'), adjust);

export default router;
