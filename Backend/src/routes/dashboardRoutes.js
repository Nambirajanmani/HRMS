// src/routes/dashboardRoutes.js  (mounted at /api/dashboard)
//   GET /api/dashboard     KPIs with % change, department overview, pending items, recent activity
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { getDashboard } from '../services/dashboardService.js';

const router = express.Router();

router.get('/', authenticate, requirePermission('dashboard.view'), async (req, res, next) => {
  try {
    res.json({ status: 'success', data: await getDashboard() });
  } catch (err) { next(err); }
});

export default router;
