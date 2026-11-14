// src/routes/dashboardRoutes.js  (mounted at /api/dashboard)
//   GET /api/dashboard     KPIs with % change, department overview, pending items, recent activity
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { getDashboard } from '../services/dashboardService.js';
import { can } from '../config/permissions.js';
import { runLifecycleAlerts } from '../services/alertsService.js';

const router = express.Router();

router.get('/', authenticate, requirePermission('dashboard.view'), async (req, res, next) => {
  try {
    // Without audit.view.all (HR), recent activity shows only the caller's own actions
    const activityUserId = can(req.user.role, 'audit.view.all') ? null : req.user.id;
    res.json({ status: 'success', data: await getDashboard({ activityUserId }) });
  } catch (err) { next(err); }
});

// Run the probation / document-expiry alerts now (they also run every few hours)
router.post('/alerts/run', authenticate, requirePermission('dashboard.view'), async (req, res, next) => {
  try {
    res.json({ status: 'success', data: await runLifecycleAlerts() });
  } catch (err) { next(err); }
});

export default router;
