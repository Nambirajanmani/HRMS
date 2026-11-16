// Reporting structure: manager history (with effective dates), team reassignment with
// loop prevention, and the organisation tree.
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError, AuthorizationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { loadRules, todayLocal } from './attendanceEngine.js';
import { rerouteOpenRequests } from './delegationService.js';

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const name = (e) => (e ? `${e.firstName} ${e.lastName}` : null);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && dayKey(v).toISOString().startsWith(v);

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};

// Effective date for a manager change: given or today; never before the employee joined
export const resolveEffectiveDate = async (value, hireDate) => {
  const t = todayLocal(await loadRules());
  const v = value || t;
  if (!isDate(v)) throw new ValidationError('Effective date must be a date (YYYY-MM-DD)', null, 'INVALID_DATE');
  if (hireDate && v < ymd(hireDate)) throw new ValidationError('The manager change cannot take effect before the employee joined', null, 'INVALID_DATE');
  return v;
};

export const recordManagerChange = (client, { employeeId, from, to, effectiveDate, reason, changedById }) => client.managerChange.create({
  data: { employeeId, fromManagerId: from || null, toManagerId: to || null, effectiveDate: dayKey(effectiveDate), reason: reason || null, changedById: changedById || null },
});

export const managerHistory = async (employeeId) => {
  const rows = await prisma.managerChange.findMany({
    where: { employeeId },
    orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }],
    include: {
      fromManager: { select: { id: true, firstName: true, lastName: true, employeeId: true } },
      toManager: { select: { id: true, firstName: true, lastName: true, employeeId: true } },
      changedBy: { select: { email: true, employee: { select: { firstName: true, lastName: true } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id, effectiveDate: r.effectiveDate, createdAt: r.createdAt, reason: r.reason,
    from: r.fromManager ? { id: r.fromManager.id, name: name(r.fromManager), employeeId: r.fromManager.employeeId } : null,
    to: r.toManager ? { id: r.toManager.id, name: name(r.toManager), employeeId: r.toManager.employeeId } : null,
    changedBy: r.changedBy ? (name(r.changedBy.employee) || r.changedBy.email) : 'System',
  }));
};

// Would making `managerId` the manager of everyone in `movedIds` create a loop?
const assertNoLoop = async (managerId, movedIds) => {
  const moved = new Set(movedIds);
  let current = managerId;
  for (let i = 0; current && i < 100; i += 1) {
    if (moved.has(current)) {
      throw new ValidationError('That manager reports (directly or indirectly) to someone being moved; nobody can report to their own team member', null, 'CIRCULAR_MANAGER');
    }
    // eslint-disable-next-line no-await-in-loop
    const row = await prisma.employee.findUnique({ where: { id: current }, select: { managerId: true } });
    current = row?.managerId;
  }
};

const reassignSchema = z.object({
  employeeIds: z.array(z.string().uuid()).min(1, 'Choose at least one employee').max(500),
  toManagerId: z.string().uuid('Choose the new manager').nullable(),
  effectiveDate: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(300),
});

// Move several people to a new manager (e.g. before a manager leaves)
export const reassignManager = async (body, req) => {
  const input = parse(reassignSchema, body);
  const ids = [...new Set(input.employeeIds)];
  if (input.toManagerId && ids.includes(input.toManagerId)) throw new ValidationError('A person cannot be their own manager', null, 'INVALID_MANAGER');
  const employees = await prisma.employee.findMany({
    where: { id: { in: ids } },
    select: { id: true, employeeId: true, firstName: true, lastName: true, managerId: true, hireDate: true, employmentStatus: true, user: { select: { role: true } } },
  });
  if (employees.length !== ids.length) throw new NotFoundError('Some employees were not found');
  if (String(req.user.role).toUpperCase() !== 'ADMIN' && employees.some((e) => e.user?.role === 'ADMIN')) {
    throw new AuthorizationError('Admin users\' records can only be changed by an Admin', null, 'ADMIN_RECORD');
  }
  if (input.toManagerId) {
    const mgr = await prisma.employee.findFirst({ where: { id: input.toManagerId, employmentStatus: { in: WORKING } }, select: { id: true } });
    if (!mgr) throw new ValidationError('The new manager must be a current employee', null, 'INVALID_MANAGER');
    await assertNoLoop(input.toManagerId, ids);
  }
  const toMove = employees.filter((e) => e.managerId !== input.toManagerId && WORKING.includes(e.employmentStatus));
  if (!toMove.length) throw new ValidationError('Everyone chosen already reports to that manager (or has left)', null, 'NO_CHANGE');
  const latestHire = toMove.reduce((m, e) => (ymd(e.hireDate) > m ? ymd(e.hireDate) : m), '0000-00-00');
  const effective = await resolveEffectiveDate(input.effectiveDate, latestHire);

  await prisma.$transaction(async (tx) => {
    for (const e of toMove) {
      await tx.employee.update({ where: { id: e.id }, data: { managerId: input.toManagerId, updatedById: req.user.id } });
      await recordManagerChange(tx, { employeeId: e.id, from: e.managerId, to: input.toManagerId, effectiveDate: effective, reason: input.reason, changedById: req.user.id });
    }
  });
  for (const e of toMove) {
    await createAuditLog(req.user.id, 'UPDATE', 'employees', e.id, { managerId: e.managerId },
      { managerId: input.toManagerId, effectiveDate: effective, reason: input.reason, action: 'manager changed' }, req);
  }
  for (const e of toMove) await rerouteOpenRequests(e.id);
  return { moved: toMove.length, skipped: ids.length - toMove.length, effectiveDate: effective };
};

/**
 * Organisation tree. Returns the people (flat, with managerId) plus problems to fix:
 *  - noManager: current employees without a manager, other than heads of top-level departments
 *  - inactiveManager: current employees whose manager is no longer working
 */
export const orgChart = async ({ departmentId } = {}) => {
  const people = await prisma.employee.findMany({
    where: { employmentStatus: { in: WORKING } },
    select: {
      id: true, employeeId: true, firstName: true, lastName: true, employmentStatus: true, managerId: true, profilePicture: true,
      department: { select: { id: true, name: true } }, position: { select: { title: true } },
      manager: { select: { id: true, firstName: true, lastName: true, employmentStatus: true } },
      managedDepartments: { where: { isActive: true }, select: { id: true, name: true, parentId: true } },
    },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  });
  const working = new Set(people.map((p) => p.id));
  const reports = new Map();
  for (const p of people) if (p.managerId) reports.set(p.managerId, (reports.get(p.managerId) || 0) + 1);

  const nodes = people.map((p) => ({
    id: p.id, employeeId: p.employeeId, name: name(p), title: p.position?.title || null, department: p.department,
    status: p.employmentStatus, managerId: p.managerId && working.has(p.managerId) ? p.managerId : null,
    directReports: reports.get(p.id) || 0,
    heads: p.managedDepartments.map((d) => d.name),
    topLevelHead: p.managedDepartments.some((d) => !d.parentId),
  }));
  const noManager = nodes.filter((n) => !people.find((p) => p.id === n.id).managerId && !n.topLevelHead);
  const inactiveManager = people.filter((p) => p.managerId && !working.has(p.managerId))
    .map((p) => ({ id: p.id, name: name(p), employeeId: p.employeeId, manager: name(p.manager), managerStatus: p.manager?.employmentStatus }));

  // Department filter: that department's people plus everyone above them, so the tree stays connected
  let shown = nodes;
  if (departmentId) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const keep = new Set();
    for (const n of nodes) {
      if (n.department?.id !== departmentId) continue;
      for (let c = n; c && !keep.has(c.id); c = c.managerId ? byId.get(c.managerId) : null) keep.add(c.id);
    }
    shown = nodes.filter((n) => keep.has(n.id)).map((n) => ({ ...n, outside: n.department?.id !== departmentId }));
  }
  return {
    nodes: shown,
    roots: shown.filter((n) => !n.managerId || !shown.some((m) => m.id === n.managerId)).map((n) => n.id),
    issues: { noManager, inactiveManager, multipleTops: nodes.filter((n) => !n.managerId).length > 1 },
    total: people.length,
  };
};
