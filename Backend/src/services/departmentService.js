// src/services/departmentService.js
//
// Department management for the Admin portal.
// Access control is enforced by the routes (requirePermission); this layer enforces business rules:
//  - names are unique, ignoring case
//  - the department head must be a working employee
//  - a department cannot be deactivated while it still has working employees, active
//    sub-departments or active designations (move them first: see moveEmployees)
//  - every change is written to the audit log
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { like } from '../utils/dbText.js';

// Employees who still count as part of a department (not exited)
export const WORKING_STATUSES = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];

const optionalId = z.union([z.string().uuid('Invalid ID'), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' ? null : v));

const departmentSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name must be less than 100 characters'),
  description: z.string().max(500, 'Description must be less than 500 characters').nullable().optional()
    .transform((v) => (v?.trim() ? v.trim() : null)),
  managerId: optionalId,
  parentId: optionalId,
});

const parse = (schema, data) => {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    throw new ValidationError(
      result.error.errors[0]?.message || 'Invalid input',
      result.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      'VALIDATION_FAILED'
    );
  }
  return result.data;
};

const headSelect = {
  id: true, employeeId: true, firstName: true, lastName: true, email: true,
  position: { select: { title: true } },
};

const listInclude = {
  manager: { select: headSelect },
  parent: { select: { id: true, name: true } },
  _count: {
    select: {
      employees: { where: { employmentStatus: { in: WORKING_STATUSES } } },
      children: { where: { isActive: true } },
      positions: { where: { isActive: true } },
    },
  },
};

const assertUniqueName = async (name, excludeId = null) => {
  // SQLite equality is case-sensitive; department lists are small, so compare in JS
  const all = await prisma.department.findMany({ select: { id: true, name: true } });
  const clash = all.find((d) => d.id !== excludeId && d.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new ValidationError(`A department named "${clash.name}" already exists`, null, 'DUPLICATE_NAME');
};

const assertValidHead = async (managerId) => {
  if (!managerId) return;
  const head = await prisma.employee.findFirst({
    where: { id: managerId, employmentStatus: { in: WORKING_STATUSES } },
    select: { id: true },
  });
  if (!head) throw new ValidationError('Department head must be a current employee', null, 'INVALID_HEAD');
};

const assertValidParent = async (parentId, departmentId = null) => {
  if (!parentId) return;
  if (parentId === departmentId) throw new ValidationError('A department cannot be its own parent', null, 'INVALID_PARENT');
  const parent = await prisma.department.findFirst({ where: { id: parentId, isActive: true }, select: { id: true } });
  if (!parent) throw new ValidationError('Parent department not found or inactive', null, 'INVALID_PARENT');

  // Walk up from the new parent; reaching this department would create a loop
  let current = parentId;
  for (let depth = 0; current && depth < 50; depth += 1) {
    if (current === departmentId) {
      throw new ValidationError('That parent would create a circular hierarchy', null, 'CIRCULAR_PARENT');
    }
    const row = await prisma.department.findUnique({ where: { id: current }, select: { parentId: true } });
    current = row?.parentId;
  }
};

const getOrThrow = async (id) => {
  const department = await prisma.department.findUnique({ where: { id } });
  if (!department) throw new NotFoundError('Department not found');
  return department;
};

// Snapshot used for audit before/after values
const auditView = (d) => d && ({
  name: d.name, description: d.description, managerId: d.managerId, parentId: d.parentId, isActive: d.isActive,
});

export const listDepartments = async ({ page = 1, limit = 10, search = '', isActive, sortBy = 'name', sortOrder = 'asc' }) => {
  const where = {};
  if (search.trim()) {
    where.OR = [{ name: like(search.trim()) }, { description: like(search.trim()) }];
  }
  if (isActive === true || isActive === false) where.isActive = isActive;

  const orderBy = { [['name', 'createdAt', 'updatedAt'].includes(sortBy) ? sortBy : 'name']: sortOrder === 'desc' ? 'desc' : 'asc' };

  const [departments, total] = await Promise.all([
    prisma.department.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy, include: listInclude }),
    prisma.department.count({ where }),
  ]);

  return {
    departments,
    pagination: { total, page, limit, pages: Math.ceil(total / limit), hasNext: page * limit < total, hasPrev: page > 1 },
  };
};

export const getDepartment = async (id) => {
  const department = await prisma.department.findUnique({
    where: { id },
    include: {
      ...listInclude,
      children: {
        select: { id: true, name: true, isActive: true },
        orderBy: { name: 'asc' },
      },
      positions: {
        select: {
          id: true, title: true, level: true, isActive: true,
          _count: { select: { employees: { where: { employmentStatus: { in: WORKING_STATUSES } } } } },
        },
        orderBy: { title: 'asc' },
      },
      createdBy: { select: { id: true, email: true } },
      updatedBy: { select: { id: true, email: true } },
    },
  });
  if (!department) throw new NotFoundError('Department not found');
  return department;
};

export const listDepartmentEmployees = async (id, { page = 1, limit = 20, search = '', includeFormer = false }) => {
  await getOrThrow(id);
  const where = {
    departmentId: id,
    ...(includeFormer ? {} : { employmentStatus: { in: WORKING_STATUSES } }),
    ...(search.trim() && {
      OR: [
        { firstName: like(search.trim()) },
        { lastName: like(search.trim()) },
        { email: like(search.trim()) },
        { employeeId: like(search.trim()) },
      ],
    }),
  };
  const [employees, total] = await Promise.all([
    prisma.employee.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      select: {
        id: true, employeeId: true, firstName: true, lastName: true, email: true,
        employmentStatus: true, hireDate: true, position: { select: { id: true, title: true } },
      },
    }),
    prisma.employee.count({ where }),
  ]);
  return { employees, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};

export const createDepartment = async (data, req) => {
  const input = parse(departmentSchema, data);
  await assertUniqueName(input.name);
  await assertValidHead(input.managerId);
  await assertValidParent(input.parentId);

  const department = await prisma.department.create({
    data: { ...input, isActive: true, createdById: req.user.id, updatedById: req.user.id },
    include: listInclude,
  });
  await createAuditLog(req.user.id, 'CREATE', 'departments', department.id, null, auditView(department), req);
  return department;
};

// Status is deliberately not editable here: use setDepartmentStatus so the safety checks always run
export const updateDepartment = async (id, data, req) => {
  const existing = await getOrThrow(id);
  const input = parse(departmentSchema.partial(), data);

  if (input.name !== undefined) await assertUniqueName(input.name, id);
  if (input.managerId !== undefined) await assertValidHead(input.managerId);
  if (input.parentId !== undefined) await assertValidParent(input.parentId, id);

  const department = await prisma.department.update({
    where: { id },
    data: { ...input, updatedById: req.user.id },
    include: listInclude,
  });
  await createAuditLog(req.user.id, 'UPDATE', 'departments', id, auditView(existing), auditView(department), req);
  return department;
};

export const setDepartmentStatus = async (id, active, req) => {
  const existing = await prisma.department.findUnique({ where: { id }, include: listInclude });
  if (!existing) throw new NotFoundError('Department not found');
  if (existing.isActive === active) {
    throw new ValidationError(`Department is already ${active ? 'active' : 'inactive'}`, null, 'NO_CHANGE');
  }

  if (!active) {
    const { employees, children, positions } = existing._count;
    if (employees > 0) {
      throw new ValidationError(
        `${existing.name} still has ${employees} employee(s). Move them to another department first.`,
        null, 'HAS_EMPLOYEES'
      );
    }
    if (children > 0) {
      throw new ValidationError(`${existing.name} has ${children} active sub-department(s). Deactivate or move them first.`, null, 'HAS_CHILDREN');
    }
    if (positions > 0) {
      throw new ValidationError(`${existing.name} has ${positions} active designation(s). Deactivate or move them first.`, null, 'HAS_POSITIONS');
    }
  } else if (existing.parentId) {
    const parent = await prisma.department.findUnique({ where: { id: existing.parentId }, select: { isActive: true, name: true } });
    if (parent && !parent.isActive) {
      throw new ValidationError(`Activate the parent department (${parent.name}) first`, null, 'PARENT_INACTIVE');
    }
  }

  const department = await prisma.department.update({
    where: { id },
    // An inactive department has no head
    data: { isActive: active, ...(active ? {} : { managerId: null }), updatedById: req.user.id },
    include: listInclude,
  });
  await createAuditLog(req.user.id, 'UPDATE', 'departments', id, auditView(existing), auditView(department), req);
  return department;
};

/**
 * Move employees from one department to another (required before deactivating a department).
 * employeeIds omitted = move every current employee.
 */
export const moveEmployees = async (fromId, { targetDepartmentId, employeeIds }, req) => {
  const input = parse(z.object({
    targetDepartmentId: z.string().uuid('Choose a target department'),
    employeeIds: z.array(z.string().uuid()).max(500).optional(),
  }), { targetDepartmentId, employeeIds });

  if (input.targetDepartmentId === fromId) throw new ValidationError('Choose a different department', null, 'SAME_DEPARTMENT');
  const source = await getOrThrow(fromId);
  const target = await prisma.department.findFirst({ where: { id: input.targetDepartmentId, isActive: true } });
  if (!target) throw new ValidationError('Target department not found or inactive', null, 'INVALID_TARGET');

  const where = {
    departmentId: fromId,
    employmentStatus: { in: WORKING_STATUSES },
    ...(input.employeeIds && { id: { in: input.employeeIds } }),
  };
  const toMove = await prisma.employee.findMany({ where, select: { id: true, employeeId: true } });
  if (!toMove.length) throw new ValidationError('No matching employees to move', null, 'NOTHING_TO_MOVE');

  await prisma.$transaction([
    prisma.employee.updateMany({
      where: { id: { in: toMove.map((e) => e.id) } },
      data: { departmentId: target.id, updatedById: req.user.id },
    }),
    // The source department's head no longer belongs there if they were moved
    ...(source.managerId && toMove.some((e) => e.id === source.managerId)
      ? [prisma.department.update({ where: { id: fromId }, data: { managerId: null } })]
      : []),
  ]);

  await createAuditLog(req.user.id, 'UPDATE', 'departments', fromId,
    { department: source.name },
    { movedTo: target.name, targetDepartmentId: target.id, employees: toMove.map((e) => e.employeeId) },
    req);

  return { moved: toMove.length, target: { id: target.id, name: target.name } };
};

export default {
  listDepartments, getDepartment, listDepartmentEmployees, createDepartment,
  updateDepartment, setDepartmentStatus, moveEmployees,
};
