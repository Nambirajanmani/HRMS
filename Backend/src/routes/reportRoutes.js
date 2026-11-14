// src/routes/reportRoutes.js  (mounted at /api/reports)
//   GET /api/reports                 reports this user may run, with their filters and defaults
//   GET /api/reports/:key?filters    { columns, rows, summary, note }
//   GET /api/reports/:key/export     same report as CSV
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { permissionsForRole } from '../config/permissions.js';
import { listReports, runReport, reportCsvRows } from '../services/reportService.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { sendCsv } from '../utils/csv.js';

const router = express.Router();
router.use(authenticate, requirePermission('reports.view'));

const perms = (req) => permissionsForRole(req.user.role);
const viewer = (req) => ({ isAdmin: String(req.user.role).toUpperCase() === 'ADMIN' });

router.get('/', async (req, res, next) => {
  try {
    res.json({ status: 'success', data: { reports: await listReports(perms(req)) } });
  } catch (err) { next(err); }
});

router.get('/:key', async (req, res, next) => {
  try {
    res.json({ status: 'success', data: await runReport(req.params.key, req.query, perms(req), viewer(req)) });
  } catch (err) { next(err); }
});

router.get('/:key/export', async (req, res, next) => {
  try {
    const result = await runReport(req.params.key, req.query, perms(req), viewer(req));
    await createAuditLog(req.user.id, 'READ', 'reports', null, null, { report: req.params.key, export: 'csv', filters: result.filters, rows: result.rows.length }, req);
    const stamp = Object.values(result.filters).filter(Boolean).join('_');
    sendCsv(res, `${req.params.key}${stamp ? `_${stamp}` : ''}.csv`, reportCsvRows(result));
  } catch (err) { next(err); }
});

export default router;
