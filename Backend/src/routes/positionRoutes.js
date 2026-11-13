// src/routes/positionRoutes.js — designations (job titles)
//   GET    /api/positions?search&departmentId&isActive&page&limit
//   GET    /api/positions/:id
//   POST   /api/positions
//   PUT    /api/positions/:id
//   PATCH  /api/positions/:id/status   { isActive }  (deactivation blocked while employees hold it)
//   DELETE /api/positions/:id           deactivate
import express from 'express';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { like } from '../utils/dbText.js';

const router = express.Router();
const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const money = z.preprocess((v) => (v === '' || v === null || v === undefined ? null : Number(v)),
  z.number({ invalid_type_error: 'Must be a number' }).min(0, 'Cannot be negative').nullable().optional());

const positionSchema = z.object({
  title: z.string({ required_error: 'Title is required' }).trim().min(1, 'Title is required').max(100),
  description: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(500).nullable().optional()),
  departmentId: z.preprocess((v) => (v === '' ? null : v), z.string().uuid('Invalid department').nullable().optional()),
  level: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(50).nullable().optional()),
  minSalary: money,
  maxSalary: money,
});

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};

const include = {
  department: { select: { id: true, name: true } },
  _count: { select: { employees: { where: { employmentStatus: { in: WORKING } } } } },
};

const assertRules = async (data, selfId = null) => {
  if (data.minSalary != null && data.maxSalary != null && data.minSalary > data.maxSalary) {
    throw new ValidationError('Minimum salary cannot be above maximum salary', null, 'INVALID_RANGE');
  }
  if (data.departmentId) {
    const d = await prisma.department.findFirst({ where: { id: data.departmentId, isActive: true }, select: { id: true } });
    if (!d) throw new ValidationError('Department not found or inactive', null, 'DEPARTMENT_NOT_FOUND');
  }
  // Title must be unique within its department (ignoring case)
  const same = await prisma.position.findMany({
    where: { departmentId: data.departmentId ?? null, ...(selfId && { id: { not: selfId } }) },
    select: { title: true },
  });
  if (same.some((p) => p.title.toLowerCase() === data.title.toLowerCase())) {
    throw new ValidationError(`"${data.title}" already exists${data.departmentId ? ' in this department' : ''}`, null, 'DUPLICATE_TITLE');
  }
};

const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };

router.get('/', authenticate, requirePermission('positions.view'), wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const where = {};
  if (req.query.departmentId) {
    if (!UUID.test(req.query.departmentId)) throw new ValidationError('Invalid departmentId', null, 'INVALID_FILTER');
    where.departmentId = req.query.departmentId;
  }
  if (req.query.isActive === 'true' || req.query.isActive === 'false') where.isActive = req.query.isActive === 'true';
  if (req.query.search?.trim()) where.title = like(req.query.search.trim());

  const [positions, total] = await Promise.all([
    prisma.position.findMany({ where, include, orderBy: [{ title: 'asc' }], skip: (page - 1) * limit, take: limit }),
    prisma.position.count({ where }),
  ]);
  res.json({ status: 'success', data: { positions, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } });
}));

router.get('/:id', authenticate, requirePermission('positions.view'), wrap(async (req, res) => {
  const position = await prisma.position.findUnique({ where: { id: req.params.id }, include });
  if (!position) throw new NotFoundError('Designation not found');
  res.json({ status: 'success', data: { position } });
}));

router.post('/', authenticate, requirePermission('positions.manage'), wrap(async (req, res) => {
  const data = parse(positionSchema, req.body);
  await assertRules(data);
  const position = await prisma.position.create({ data: { ...data, isActive: true }, include });
  await createAuditLog(req.user.id, 'CREATE', 'positions', position.id, null, data, req);
  res.status(201).json({ status: 'success', message: 'Designation created', data: { position } });
}));

router.put('/:id', authenticate, requirePermission('positions.manage'), wrap(async (req, res) => {
  const existing = await prisma.position.findUnique({ where: { id: req.params.id } });
  if (!existing) throw new NotFoundError('Designation not found');
  if (req.body && 'isActive' in req.body) throw new ValidationError('Use activate/deactivate to change status', null, 'USE_STATUS_ENDPOINT');
  const data = parse(positionSchema.partial(), req.body);
  await assertRules({ ...existing, ...data }, existing.id);
  const position = await prisma.position.update({ where: { id: existing.id }, data, include });
  await createAuditLog(req.user.id, 'UPDATE', 'positions', existing.id, existing, position, req);
  res.json({ status: 'success', message: 'Designation updated', data: { position } });
}));

const setStatus = async (id, isActive, req) => {
  const existing = await prisma.position.findUnique({ where: { id }, include });
  if (!existing) throw new NotFoundError('Designation not found');
  if (existing.isActive === isActive) throw new ValidationError(`Designation is already ${isActive ? 'active' : 'inactive'}`, null, 'NO_CHANGE');
  if (!isActive && existing._count.employees > 0) {
    throw new ValidationError(`${existing._count.employees} employee(s) still hold this designation. Change their designation first.`, null, 'HAS_EMPLOYEES');
  }
  const position = await prisma.position.update({ where: { id }, data: { isActive }, include });
  await createAuditLog(req.user.id, 'UPDATE', 'positions', id, { isActive: existing.isActive }, { isActive }, req);
  return position;
};

router.patch('/:id/status', authenticate, requirePermission('positions.manage'), wrap(async (req, res) => {
  if (typeof req.body?.isActive !== 'boolean') throw new ValidationError('isActive (true/false) is required', null, 'VALIDATION_FAILED');
  const position = await setStatus(req.params.id, req.body.isActive, req);
  res.json({ status: 'success', message: `Designation ${position.isActive ? 'activated' : 'deactivated'}`, data: { position } });
}));

router.delete('/:id', authenticate, requirePermission('positions.manage'), wrap(async (req, res) => {
  const position = await setStatus(req.params.id, false, req);
  res.json({ status: 'success', message: 'Designation deactivated', data: { position } });
}));

export default router;
