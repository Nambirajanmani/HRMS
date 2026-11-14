// src/routes/auditLogRoutes.js  (mounted at /api/audit-logs)
// The audit trail is append-only: there are deliberately no update or delete endpoints.
//   GET /api/audit-logs?userId&action&resource&from&to&search&includeReads&page&limit
//   GET /api/audit-logs/meta          users, actions and resources available for filtering
//   GET /api/audit-logs/export        CSV of the current filter (max 10,000 rows)
//   GET /api/audit-logs/:id           one entry with a field-by-field diff
import express from 'express';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { describeAudit, diffAudit, actorName, resolveSubjects, RESOURCE_LABELS } from '../services/auditDescribe.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { sendCsv } from '../utils/csv.js';
import { like } from '../utils/dbText.js';
import { can } from '../config/permissions.js';

const router = express.Router();
router.use(authenticate, requirePermission('audit.view'));

const ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'APPROVE', 'REJECT', 'LOCK', 'UNLOCK', 'LOGIN', 'LOGOUT', 'PASSWORD_CHANGE', 'READ'];
const blank = z.literal('').transform(() => undefined);
const filterSchema = z.object({
  userId: z.string().uuid().optional().or(blank),
  action: z.enum(ACTIONS).optional().or(blank),
  resource: z.string().max(60).optional().or(blank),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(blank),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(blank),
  search: z.string().max(100).optional().or(blank),
  includeReads: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const parseFilters = (query) => {
  const r = filterSchema.safeParse(query);
  if (!r.success) throw new ValidationError(r.error.errors[0].message, r.error.errors, 'VALIDATION_FAILED');
  return r.data;
};

// from/to are whole days (inclusive), in UTC
const buildWhere = (f) => ({
  ...(f.userId && { userId: f.userId }),
  ...(f.action ? { action: f.action } : f.includeReads !== 'true' && { action: { not: 'READ' } }),
  ...(f.resource && { resource: f.resource }),
  ...((f.from || f.to) && {
    timestamp: {
      ...(f.from && { gte: new Date(`${f.from}T00:00:00.000Z`) }),
      ...(f.to && { lte: new Date(`${f.to}T23:59:59.999Z`) }),
    },
  }),
  ...(f.search && {
    OR: [
      { resourceId: like(f.search) },
      { ipAddress: like(f.search) },
      { user: { email: like(f.search) } },
    ],
  }),
});

// HR (no audit.view.all) only ever sees their own actions, whatever the filters say
const scope = (req, f) => (can(req.user.role, 'audit.view.all') ? f : { ...f, userId: req.user.id });

const userInclude = { user: { select: { id: true, email: true, role: true, employee: { select: { firstName: true, lastName: true } } } } };

const present = (log, subjects) => ({
  id: log.id,
  timestamp: log.timestamp,
  action: log.action,
  resource: log.resource,
  resourceLabel: RESOURCE_LABELS[log.resource] || log.resource,
  resourceId: log.resourceId,
  actor: actorName(log.user),
  actorEmail: log.user?.email || null,
  actorRole: log.user?.role || null,
  userId: log.userId,
  description: describeAudit(log, subjects),
  ipAddress: log.ipAddress,
});

router.get('/', async (req, res, next) => {
  try {
    const f = scope(req, parseFilters(req.query));
    const where = buildWhere(f);
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({ where, include: userInclude, orderBy: { timestamp: 'desc' }, skip: (f.page - 1) * f.limit, take: f.limit }),
      prisma.auditLog.count({ where }),
    ]);
    const subjects = await resolveSubjects(prisma, logs);
    res.json({ status: 'success', data: { logs: logs.map((l) => present(l, subjects)), pagination: { page: f.page, limit: f.limit, total, pages: Math.ceil(total / f.limit) } } });
  } catch (err) { next(err); }
});

router.get('/meta', async (req, res, next) => {
  try {
    const [resources, users] = await Promise.all([
      prisma.auditLog.groupBy({ by: ['resource'], _count: { _all: true } }),
      prisma.user.findMany({
        where: { auditLogs: { some: {} }, ...(!can(req.user.role, 'audit.view.all') && { id: req.user.id }) },
        select: { id: true, email: true, employee: { select: { firstName: true, lastName: true } } },
        orderBy: { email: 'asc' },
      }),
    ]);
    res.json({
      status: 'success',
      data: {
        actions: ACTIONS,
        resources: resources.map((r) => ({ value: r.resource, label: RESOURCE_LABELS[r.resource] || r.resource })).sort((a, b) => a.label.localeCompare(b.label)),
        users: users.map((u) => ({ id: u.id, label: u.employee ? `${u.employee.firstName} ${u.employee.lastName} (${u.email})` : u.email })),
      },
    });
  } catch (err) { next(err); }
});

router.get('/export', async (req, res, next) => {
  try {
    const f = scope(req, parseFilters(req.query));
    const logs = await prisma.auditLog.findMany({ where: buildWhere(f), include: userInclude, orderBy: { timestamp: 'desc' }, take: 10000 });
    const subjects = await resolveSubjects(prisma, logs);
    await createAuditLog(req.user.id, 'READ', 'audit_logs', null, null, { export: 'csv', rows: logs.length }, req);
    sendCsv(res, `audit-log_${new Date().toISOString().slice(0, 10)}.csv`, [
      ['Time (UTC)', 'User', 'Email', 'Action', 'Record type', 'Record ID', 'Description', 'Changes', 'IP address'],
      ...logs.map((l) => {
        const p = present(l, subjects);
        const changes = diffAudit(l).map((d) => `${d.field}: ${JSON.stringify(d.from)} -> ${JSON.stringify(d.to)}`).join('; ');
        return [l.timestamp.toISOString(), p.actor, p.actorEmail, l.action, p.resourceLabel, l.resourceId, p.description, changes, l.ipAddress];
      }),
    ]);
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const log = await prisma.auditLog.findUnique({ where: { id: req.params.id }, include: userInclude });
    if (!log || (!can(req.user.role, 'audit.view.all') && log.userId !== req.user.id)) throw new NotFoundError('Audit entry not found');
    res.json({
      status: 'success',
      data: { ...present(log, await resolveSubjects(prisma, [log])), userAgent: log.userAgent, oldValues: log.oldValues, newValues: log.newValues, changes: diffAudit(log) },
    });
  } catch (err) { next(err); }
});

export default router;
