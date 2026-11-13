// src/routes/departmentRoutes.js
//   GET    /api/departments                       list (search, isActive, paging)
//   GET    /api/departments/:id                   details: head, parent, sub-departments, designations
//   GET    /api/departments/:id/employees         members (paging, search, includeFormer)
//   POST   /api/departments                       create
//   PUT    /api/departments/:id                   edit name / description / head / parent
//   PATCH  /api/departments/:id/status            { isActive } activate or deactivate (safety checks)
//   PATCH  /api/departments/:id/toggle-status     legacy alias of /status
//   POST   /api/departments/:id/move-employees    { targetDepartmentId, employeeIds? }
//   DELETE /api/departments/:id                   deactivate (departments are never hard-deleted)
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { ValidationError } from '../utils/errors.js';
import prisma from '../config/prisma.js';
import {
  listDepartments, getDepartment, listDepartmentEmployees, createDepartment,
  updateDepartment, setDepartmentStatus, moveEmployees,
} from '../services/departmentService.js';

const router = express.Router();

const int = (v, d, min, max) => {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? d : Math.min(max, Math.max(min, n));
};
const bool = (v) => (v === 'true' ? true : v === 'false' ? false : undefined);

const view = requirePermission('departments.view');
const manage = requirePermission('departments.manage');

router.get('/', authenticate, view, async (req, res, next) => {
  try {
    const data = await listDepartments({
      page: int(req.query.page, 1, 1, 10000),
      limit: int(req.query.limit, 10, 1, 100),
      search: String(req.query.search || ''),
      isActive: bool(req.query.isActive),
      sortBy: req.query.sortBy,
      sortOrder: req.query.sortOrder,
    });
    res.json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', authenticate, view, async (req, res, next) => {
  try {
    res.json({ status: 'success', data: { department: await getDepartment(req.params.id) } });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/employees', authenticate, view, async (req, res, next) => {
  try {
    const data = await listDepartmentEmployees(req.params.id, {
      page: int(req.query.page, 1, 1, 10000),
      limit: int(req.query.limit, 20, 1, 100),
      search: String(req.query.search || ''),
      includeFormer: req.query.includeFormer === 'true',
    });
    res.json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.post('/', authenticate, manage, async (req, res, next) => {
  try {
    const department = await createDepartment(req.body, req);
    res.status(201).json({ status: 'success', message: 'Department created', data: { department } });
  } catch (error) {
    next(error);
  }
});

router.put('/:id', authenticate, manage, async (req, res, next) => {
  try {
    if (req.body && 'isActive' in req.body) {
      throw new ValidationError('Use the activate/deactivate action to change status', null, 'USE_STATUS_ENDPOINT');
    }
    const department = await updateDepartment(req.params.id, req.body, req);
    res.json({ status: 'success', message: 'Department updated', data: { department } });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/status', authenticate, manage, async (req, res, next) => {
  try {
    if (typeof req.body?.isActive !== 'boolean') {
      throw new ValidationError('isActive (true/false) is required', null, 'VALIDATION_FAILED');
    }
    const department = await setDepartmentStatus(req.params.id, req.body.isActive, req);
    res.json({
      status: 'success',
      message: `Department ${department.isActive ? 'activated' : 'deactivated'}`,
      data: { department },
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/toggle-status', authenticate, manage, async (req, res, next) => {
  try {
    const current = await prisma.department.findUnique({ where: { id: req.params.id }, select: { isActive: true } });
    const department = await setDepartmentStatus(req.params.id, !(current?.isActive ?? true), req);
    res.json({
      status: 'success',
      message: `Department ${department.isActive ? 'activated' : 'deactivated'}`,
      data: { department },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/move-employees', authenticate, manage, async (req, res, next) => {
  try {
    const result = await moveEmployees(req.params.id, req.body || {}, req);
    res.json({ status: 'success', message: `Moved ${result.moved} employee(s) to ${result.target.name}`, data: result });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', authenticate, manage, async (req, res, next) => {
  try {
    const department = await setDepartmentStatus(req.params.id, false, req);
    res.json({ status: 'success', message: 'Department deactivated', data: { department } });
  } catch (error) {
    next(error);
  }
});

export default router;
