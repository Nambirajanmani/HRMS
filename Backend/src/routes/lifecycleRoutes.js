// src/routes/lifecycleRoutes.js  (mounted at /api/employees, BEFORE employeeRoutes)
//   GET    /api/employees/lifecycle/overview                 onboarding / offboarding in progress, probation ending, documents expiring
//   GET    /api/employees/:id/checklists                     both checklists with progress
//   POST   /api/employees/:id/checklists/onboarding          start onboarding for an existing employee
//   POST   /api/employees/:id/checklists/:type/items         { label, assignedTo?, dueDate? } custom item
//   PATCH  /api/employees/:id/checklists/items/:itemId       { status?, assignedTo?, dueDate?, note? }
//   DELETE /api/employees/:id/checklists/items/:itemId       custom items only
//   POST   /api/employees/:id/offboarding                    { resignationDate, lastWorkingDay?, exitType, reason }
//   DELETE /api/employees/:id/offboarding                    { reason }  resignation withdrawn
//   POST   /api/employees/:id/probation/confirm              { note? }
//   POST   /api/employees/:id/probation/extend               { newEndDate, reason }
//   GET    /api/employees/org-chart?departmentId             organisation tree + reporting problems
//   POST   /api/employees/reassign-manager                   { employeeIds, toManagerId, effectiveDate?, reason }
//   GET    /api/employees/:id/manager-history                reporting-line changes with effective dates
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { guardEmployee } from '../utils/guards.js';
import {
  lifecycleOverview, getChecklists, startOnboarding, addCustomItem, updateItem, deleteCustomItem,
  startOffboarding, cancelOffboarding, confirmProbation, extendProbation,
} from '../services/lifecycleService.js';
import { orgChart, reassignManager, managerHistory } from '../services/reportingService.js';

const router = express.Router();
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };
const view = [authenticate, requirePermission('employees.view')];
const edit = [authenticate, requirePermission('employees.update'), guardEmployee()];
const lifecycle = [authenticate, requirePermission('employees.deactivate'), guardEmployee({ self: 'start or change the exit process on' })];
const probation = [authenticate, requirePermission('employees.update'), guardEmployee({ self: 'confirm or extend the probation on' })];

router.get('/lifecycle/overview', ...view, wrap(async (req, res) => {
  res.json({ status: 'success', data: await lifecycleOverview() });
}));

router.get('/org-chart', ...view, wrap(async (req, res) => {
  const departmentId = /^[0-9a-f-]{36}$/i.test(req.query.departmentId || '') ? req.query.departmentId : undefined;
  res.json({ status: 'success', data: await orgChart({ departmentId }) });
}));

router.post('/reassign-manager', authenticate, requirePermission('employees.update'), wrap(async (req, res) => {
  const result = await reassignManager(req.body, req);
  res.json({ status: 'success', message: `${result.moved} employee(s) moved to the new manager`, data: result });
}));

router.get('/:id/manager-history', ...view, wrap(async (req, res) => {
  res.json({ status: 'success', data: { history: await managerHistory(req.params.id) } });
}));

router.get('/:id/checklists', ...view, wrap(async (req, res) => {
  res.json({ status: 'success', data: await getChecklists(req.params.id) });
}));

router.post('/:id/checklists/onboarding', ...edit, wrap(async (req, res) => {
  res.status(201).json({ status: 'success', message: 'Onboarding checklist started', data: await startOnboarding(req.params.id, req) });
}));

router.post('/:id/checklists/:type/items', ...edit, wrap(async (req, res) => {
  const data = await addCustomItem(req.params.id, String(req.params.type).toUpperCase(), req.body, req);
  res.status(201).json({ status: 'success', message: 'Item added', data });
}));

router.patch('/:id/checklists/items/:itemId', ...edit, wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Checklist updated', data: await updateItem(req.params.id, req.params.itemId, req.body, req) });
}));

router.delete('/:id/checklists/items/:itemId', ...edit, wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Item removed', data: await deleteCustomItem(req.params.id, req.params.itemId, req) });
}));

router.post('/:id/offboarding', ...lifecycle, wrap(async (req, res) => {
  res.status(201).json({ status: 'success', message: 'Offboarding started', data: await startOffboarding(req.params.id, req.body, req) });
}));

router.delete('/:id/offboarding', ...lifecycle, wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Offboarding cancelled', data: await cancelOffboarding(req.params.id, req.body, req) });
}));

router.post('/:id/probation/confirm', ...probation, wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Probation confirmed', data: { employee: await confirmProbation(req.params.id, req.body, req) } });
}));

router.post('/:id/probation/extend', ...probation, wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Probation extended', data: { employee: await extendProbation(req.params.id, req.body, req) } });
}));

export default router;
