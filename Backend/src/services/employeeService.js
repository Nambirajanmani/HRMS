// src/services/employeeService.js
//
// Employee management for the Admin portal. Routes enforce permissions; this layer enforces
// business rules and writes the audit trail.
//
// Lifecycle:
//   create (login locked) -> approve login -> working (ACTIVE / PROBATION / ON_LEAVE)
//   working -> deactivate (INACTIVE, login off) -> reactivate
//   working -> exit (TERMINATED, last working day + reason, login off)
//   permanent delete only when the employee has no history at all
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { getSettings } from './settingsStore.js';
import logger from '../utils/logger.js';
import { like } from '../utils/dbText.js';
import { ensureChecklist, defaultProbationEnd, assertOffboardingReady } from './lifecycleService.js';
import { recordManagerChange, resolveEffectiveDate } from './reportingService.js';
import { notifyHr } from './alertsService.js';
import { cancelRequest as cancelLeaveRequest } from './leaveService.js';
import { rerouteOpenRequests, rerouteApprovalsOf } from './delegationService.js';

export const WORKING_STATUSES = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT'];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const blankToUndef = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optText = (max, label) => z.preprocess(blankToUndef, z.string().trim().max(max, `${label} is too long`).optional());
const optId = (label) => z.preprocess(
  (v) => (v === '' ? null : v),
  z.string().uuid(`Invalid ${label}`).nullable().optional()
);
const phoneCore = (label) => z.string().trim()
  .regex(/^\+?[\d\s\-()]{7,20}$/, `${label} must be a valid phone number`)
  .refine((v) => v.replace(/\D/g, '').length >= 7, `${label} must have at least 7 digits`);
const phone = (label) => z.preprocess(blankToUndef, phoneCore(label).optional());
const ymd = (label) => z.string({ required_error: `${label} is required` })
  .regex(/^\d{4}-\d{2}-\d{2}/, `${label} must be a date (YYYY-MM-DD)`)
  .refine((v) => { const d = new Date(`${v.slice(0, 10)}T00:00:00.000Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v.slice(0, 10)); }, `${label} is not a valid date`) // rejects 2025-02-30, which JS would roll over to March
  .transform((v) => new Date(`${v.slice(0, 10)}T00:00:00.000Z`));

const baseFields = {
  firstName: z.string({ required_error: 'First name is required' }).trim().min(1, 'First name is required').max(50),
  lastName: z.string({ required_error: 'Last name is required' }).trim().min(1, 'Last name is required').max(50),
  middleName: optText(50, 'Middle name'),
  email: z.string({ required_error: 'Email is required' }).trim().toLowerCase().email('Invalid email address'),
  phone: phone('Phone'),
  dateOfBirth: z.preprocess(blankToUndef, ymd('Date of birth').optional()),
  gender: z.preprocess(blankToUndef, z.enum(['MALE', 'FEMALE', 'OTHER']).optional()),
  maritalStatus: z.preprocess(blankToUndef, z.enum(['SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED']).optional()),
  nationality: optText(50, 'Nationality'),
  address: optText(500, 'Address'),
  city: optText(100, 'City'),
  state: optText(100, 'State'),
  country: optText(100, 'Country'),
  zipCode: optText(20, 'ZIP code'),
  emergencyContactName: optText(100, 'Emergency contact name'),
  emergencyContactPhone: phone('Emergency contact phone'),
  emergencyContactRelation: optText(50, 'Emergency contact relation'),
  departmentId: optId('department'),
  positionId: optId('designation'),
  managerId: optId('manager'),
  hireDate: ymd('Joining date'),
  probationEndDate: z.preprocess(blankToUndef, ymd('Probation end date').optional()),
  employmentType: z.enum(EMPLOYMENT_TYPES).default('FULL_TIME'),
  // Only "working" statuses here; INACTIVE / TERMINATED go through deactivate / exit
  employmentStatus: z.enum(WORKING_STATUSES).default('ACTIVE'),
  baseSalary: z.preprocess(
    (v) => (v === '' || v === null ? undefined : typeof v === 'string' ? Number(v) : v),
    z.number({ invalid_type_error: 'Salary must be a number' }).min(0, 'Salary cannot be negative').optional()
  ),
  bio: optText(1000, 'Bio'),
};

const createSchema = z.object(baseFields);
const updateSchema = z.object(baseFields).partial().extend({
  // Nullable on update so fields can be cleared
  middleName: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(50).nullable().optional()),
  phone: z.preprocess((v) => (v === '' ? null : v), phoneCore('Phone').nullable().optional()),
});

const parse = (schema, data) => {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const errors = result.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0]?.message || 'Invalid input', errors, 'VALIDATION_FAILED');
  }
  return result.data;
};

const today = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
};

const assertDates = ({ dateOfBirth, hireDate, probationEndDate }) => {
  const now = today();
  if (dateOfBirth) {
    const age = (now - dateOfBirth) / (365.25 * 24 * 3600 * 1000);
    if (age < 14 || age > 100) throw new ValidationError('Date of birth gives an unrealistic age', null, 'INVALID_DOB');
  }
  if (hireDate) {
    const maxFuture = new Date(now); maxFuture.setUTCFullYear(maxFuture.getUTCFullYear() + 1);
    if (hireDate > maxFuture) throw new ValidationError('Joining date cannot be more than a year ahead', null, 'INVALID_HIRE_DATE');
    if (dateOfBirth && hireDate <= dateOfBirth) throw new ValidationError('Joining date must be after date of birth', null, 'INVALID_HIRE_DATE');
  }
  if (probationEndDate && hireDate && probationEndDate < hireDate) {
    throw new ValidationError('Probation end must be after the joining date', null, 'INVALID_PROBATION');
  }
};

// ---------------------------------------------------------------------------
// Reference checks
// ---------------------------------------------------------------------------

const assertReferences = async ({ departmentId, positionId, managerId }, selfId = null) => {
  if (departmentId) {
    const d = await prisma.department.findFirst({ where: { id: departmentId, isActive: true }, select: { id: true } });
    if (!d) throw new ValidationError('Department not found or inactive', null, 'DEPARTMENT_NOT_FOUND');
  }
  if (positionId) {
    const p = await prisma.position.findFirst({ where: { id: positionId, isActive: true }, select: { id: true } });
    if (!p) throw new ValidationError('Designation not found or inactive', null, 'POSITION_NOT_FOUND');
  }
  if (managerId) {
    if (managerId === selfId) throw new ValidationError('An employee cannot be their own manager', null, 'INVALID_MANAGER');
    const m = await prisma.employee.findFirst({
      where: { id: managerId, employmentStatus: { in: WORKING_STATUSES } }, select: { id: true },
    });
    if (!m) throw new ValidationError('Manager must be a current employee', null, 'MANAGER_NOT_FOUND');
    // Walk up the chain: the new manager must not report (directly or indirectly) to this employee
    if (selfId) {
      let current = managerId;
      for (let i = 0; current && i < 50; i += 1) {
        const row = await prisma.employee.findUnique({ where: { id: current }, select: { managerId: true } });
        if (row?.managerId === selfId) {
          throw new ValidationError('That manager reports to this employee (circular reporting line)', null, 'CIRCULAR_MANAGER');
        }
        current = row?.managerId;
      }
    }
  }
};

const assertUniqueEmail = async (email, selfId = null, selfUserId = null) => {
  const emp = await prisma.employee.findFirst({ where: { email, ...(selfId && { id: { not: selfId } }) }, select: { employeeId: true } });
  if (emp) throw new ValidationError(`Email is already used by employee ${emp.employeeId}`, null, 'DUPLICATE_EMAIL');
  const user = await prisma.user.findFirst({
    where: { email, ...(selfUserId && { id: { not: selfUserId } }) },
    select: { role: true, employee: { select: { id: true } } },
  });
  // A login with this email that belongs to someone else (an admin, or another employee)
  if (user && (user.role !== 'EMPLOYEE' || (user.employee && user.employee.id !== selfId))) {
    throw new ValidationError('Email is already used by another login account', null, 'DUPLICATE_EMAIL');
  }
};

// Same person entered twice: same name and date of birth (or same phone)
const assertNotDuplicatePerson = async ({ firstName, lastName, dateOfBirth, phone: phoneNo }, selfId = null) => {
  const candidates = await prisma.employee.findMany({
    where: {
      ...(selfId && { id: { not: selfId } }),
      OR: [
        ...(dateOfBirth ? [{ dateOfBirth }] : []),
        ...(phoneNo ? [{ phone: phoneNo }] : []),
      ],
    },
    select: { employeeId: true, firstName: true, lastName: true, phone: true, dateOfBirth: true },
  });
  const name = `${firstName} ${lastName}`.toLowerCase();
  const sameName = (c) => `${c.firstName} ${c.lastName}`.toLowerCase() === name;
  const match = candidates.find((c) => sameName(c) && (
    (dateOfBirth && c.dateOfBirth?.getTime() === dateOfBirth.getTime()) || (phoneNo && c.phone === phoneNo)
  ));
  if (match) {
    throw new ValidationError(
      `Looks like a duplicate of ${match.employeeId} (${match.firstName} ${match.lastName}). Tick "This is a different person" to save anyway.`,
      null, 'POSSIBLE_DUPLICATE'
    );
  }
};

// ---------------------------------------------------------------------------
// Employee ID: prefix + zero-padded counter (Settings > Company). Never reused.
// ---------------------------------------------------------------------------

const SEQUENCE_KEY = 'sequence.employeeId';

// Must run inside the transaction (tx). Settings are read beforehand by the caller: querying through
// the global client while a SQLite transaction is open can block until the transaction times out.
const ID_SETTINGS = ['company.employeeIdPrefix', 'company.employeeIdPadding'];
const nextEmployeeId = async (tx, s) => {
  const prefix = s['company.employeeIdPrefix'];
  const padding = s['company.employeeIdPadding'];

  const row = await tx.setting.findUnique({ where: { key: SEQUENCE_KEY } });
  const last = row ? Number(row.value) || 0 : 0;

  // Also respect IDs created before the counter existed, so nothing collides
  const existing = await tx.employee.findMany({ where: { employeeId: { startsWith: prefix } }, select: { employeeId: true } });
  const maxExisting = existing.reduce((max, e) => {
    const suffix = e.employeeId.slice(prefix.length);
    return /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max;
  }, 0);

  const next = Math.max(last, maxExisting) + 1;
  await tx.setting.upsert({
    where: { key: SEQUENCE_KEY },
    update: { value: String(next) },
    create: { key: SEQUENCE_KEY, value: String(next), category: 'system', description: 'Last issued employee number' },
  });
  return `${prefix}${String(next).padStart(padding, '0')}`;
};

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const listInclude = {
  department: { select: { id: true, name: true } },
  position: { select: { id: true, title: true, level: true } },
  manager: { select: { id: true, firstName: true, lastName: true } },
  user: { select: { id: true, email: true, role: true, isActive: true, lockedUntil: true } },
};

export const buildListWhere = ({ search, departmentId, positionId, employmentStatus, employmentType, hireDateFrom, hireDateTo }) => {
  const where = {};
  if (departmentId) where.departmentId = departmentId;
  if (positionId) where.positionId = positionId;
  if (employmentType) where.employmentType = employmentType;
  if (employmentStatus === 'WORKING') where.employmentStatus = { in: WORKING_STATUSES };
  else if (employmentStatus) where.employmentStatus = employmentStatus;
  if (hireDateFrom || hireDateTo) {
    where.hireDate = {
      ...(hireDateFrom && { gte: new Date(`${hireDateFrom}T00:00:00.000Z`) }),
      ...(hireDateTo && { lte: new Date(`${hireDateTo}T23:59:59.999Z`) }),
    };
  }
  if (search) {
    where.OR = [
      { firstName: like(search) },
      { lastName: like(search) },
      { email: like(search) },
      { employeeId: like(search) },
      { phone: like(search) },
    ];
  }
  return where;
};

export const listEmployees = async ({ page = 1, limit = 10, ...filters }) => {
  const where = buildListWhere(filters);
  const [employees, total] = await Promise.all([
    prisma.employee.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      include: listInclude,
    }),
    prisma.employee.count({ where }),
  ]);
  return { employees, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};

/**
 * Full profile. `includeSalary` is decided by the route from the caller's permissions.
 */
export const getEmployeeProfile = async (id, { includeSalary = false } = {}) => {
  const employee = await prisma.employee.findUnique({
    where: { id },
    include: {
      ...listInclude,
      user: { select: { id: true, email: true, role: true, isActive: true, lastLoginAt: true, lockedUntil: true, mustChangePassword: true } },
      manager: { select: { id: true, employeeId: true, firstName: true, lastName: true, email: true } },
      subordinates: {
        where: { employmentStatus: { in: WORKING_STATUSES } },
        select: { id: true, employeeId: true, firstName: true, lastName: true, position: { select: { title: true } } },
        orderBy: { firstName: 'asc' },
      },
      managedDepartments: { where: { isActive: true }, select: { id: true, name: true } },
      createdBy: { select: { email: true } },
      updatedBy: { select: { email: true } },
      ...(includeSalary && { salaryStructure: true }),
    },
  });
  if (!employee) throw new NotFoundError('Employee not found');

  const year = new Date().getFullYear();
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1));

  const [attendanceByStatus, leaveBalances, recentLeave, documents, payslips] = await Promise.all([
    prisma.attendance.groupBy({
      by: ['status'],
      where: { employeeId: id, date: { gte: monthStart, lt: monthEnd } },
      _count: true,
    }),
    prisma.leaveBalance.findMany({
      where: { employeeId: id, year },
      include: { policy: { select: { name: true, leaveType: true } } },
      orderBy: { policy: { name: 'asc' } },
    }),
    prisma.leaveRequest.findMany({
      where: { employeeId: id },
      select: { id: true, startDate: true, endDate: true, days: true, status: true, policy: { select: { name: true } } },
      orderBy: { startDate: 'desc' },
      take: 5,
    }),
    prisma.document.findMany({
      where: { employeeId: id },
      select: { id: true, title: true, documentType: true, fileName: true, fileSize: true, mimeType: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    }),
    includeSalary
      ? prisma.payrollRecord.findMany({
        where: { employeeId: id },
        select: { id: true, payPeriodStart: true, netPay: true, grossPay: true, status: true },
        orderBy: { payPeriodStart: 'desc' },
        take: 6,
      })
      : Promise.resolve(undefined),
  ]);

  return {
    ...employee,
    attendanceSummary: {
      month: monthStart.toISOString().slice(0, 7),
      byStatus: Object.fromEntries(attendanceByStatus.map((a) => [a.status, a._count])),
    },
    leaveBalances,
    recentLeave,
    documents,
    ...(includeSalary && { recentPayroll: payslips }),
  };
};

// ---------------------------------------------------------------------------
// Create / update
// ---------------------------------------------------------------------------

/**
 * Creates the employee and a locked EMPLOYEE login (unlocked later via approveEmployee).
 * options.allowDuplicateName: admin confirmed it's a different person with the same name.
 * options.tx: run inside an existing transaction (bulk import).
 */
// All create-time rules without writing anything (used by create and by the import dry run)
export const validateNewEmployee = async (data, { allowDuplicateName = false } = {}) => {
  const input = parse(createSchema, data);
  assertDates(input);
  await assertUniqueEmail(input.email);
  await assertReferences(input);
  if (!allowDuplicateName) await assertNotDuplicatePerson(input);
  return input;
};

export const LOGIN_ROLES = ['EMPLOYEE', 'MANAGER', 'HR', 'ADMIN'];

export const createEmployee = async (data, req, options = {}) => {
  const input = await validateNewEmployee(data, options);
  const role = LOGIN_ROLES.includes(options.role) ? options.role : 'EMPLOYEE';

  // Everything that is slow or uses the global client happens before the transaction opens
  const idSettings = await getSettings(ID_SETTINGS);
  // On probation without an end date: suggest one from Settings > Employment
  if (input.employmentStatus === 'PROBATION' && !input.probationEndDate) {
    const end = await defaultProbationEnd(input.hireDate.toISOString().slice(0, 10));
    if (end) input.probationEndDate = new Date(`${end}T00:00:00.000Z`);
  }
  const lockedPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10); // unusable until approval

  const employee = await prisma.$transaction(async (tx) => {
    const employeeId = await nextEmployeeId(tx, idSettings);

    // Reuse a self-registered login with the same email; otherwise create a locked one
    const existingUser = await tx.user.findUnique({ where: { email: input.email } });
    const user = existingUser
      // A self-registered login keeps any higher role it already has; a plain Employee login takes the chosen role
      ? await tx.user.update({ where: { id: existingUser.id }, data: { isActive: false, ...(existingUser.role === 'EMPLOYEE' ? { role } : {}) } })
      : await tx.user.create({
        data: {
          email: input.email,
          password: lockedPassword,
          role,
          isActive: false,
        },
      });

    return tx.employee.create({
      data: { ...input, employeeId, userId: user.id, createdById: req.user.id, updatedById: req.user.id },
      include: listInclude,
    });
  });

  await createAuditLog(req.user.id, 'CREATE', 'employees', employee.id, null, employee, req);
  await ensureChecklist(employee.id, 'ONBOARDING'); // every new employee starts with an onboarding checklist
  await notifyHr(`New employee added: ${employee.firstName} ${employee.lastName} (${employee.employeeId})`, `/employees/${employee.id}`, null, req.user.id);
  if (employee.managerId) {
    await recordManagerChange(prisma, { employeeId: employee.id, from: null, to: employee.managerId, effectiveDate: employee.hireDate.toISOString().slice(0, 10), reason: 'Initial manager', changedById: req.user.id });
  }
  logger.info('Employee created', { employeeId: employee.employeeId, by: req.user.id });
  return employee;
};

export const updateEmployee = async (id, data, req, { allowDuplicateName = false } = {}) => {
  const existing = await prisma.employee.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError('Employee not found');

  if (data && ('employeeId' in data) && data.employeeId !== existing.employeeId) {
    throw new ValidationError('Employee ID cannot be changed', null, 'IMMUTABLE_EMPLOYEE_ID');
  }
  if (['INACTIVE', 'TERMINATED'].includes(data?.employmentStatus) && data.employmentStatus !== existing.employmentStatus) {
    throw new ValidationError('Use the Deactivate or Exit action to change this status', null, 'USE_LIFECYCLE_ACTION');
  }
  if (data && data.employmentStatus === existing.employmentStatus) delete data.employmentStatus;
  // Manager change details travel with the edit but are not employee fields
  const { managerEffectiveDate, managerChangeReason, ...fields } = data || {};
  const input = parse(updateSchema, fields);
  const managerChanged = input.managerId !== undefined && (input.managerId || null) !== (existing.managerId || null);
  const effective = managerChanged ? await resolveEffectiveDate(managerEffectiveDate, existing.hireDate) : null;

  if (input.employmentStatus && !WORKING_STATUSES.includes(existing.employmentStatus)) {
    throw new ValidationError('Reactivate this employee before changing their status', null, 'NOT_WORKING');
  }

  const merged = { ...existing, ...input };
  assertDates(merged);
  if (input.email && input.email !== existing.email) await assertUniqueEmail(input.email, id, existing.userId);
  await assertReferences(input, id);
  if (!allowDuplicateName && (input.firstName || input.lastName || input.dateOfBirth || input.phone)) {
    await assertNotDuplicatePerson(merged, id);
  }

  const employee = await prisma.$transaction(async (tx) => {
    const updated = await tx.employee.update({
      where: { id },
      data: { ...input, updatedById: req.user.id },
      include: listInclude,
    });
    if (managerChanged) {
      await recordManagerChange(tx, { employeeId: id, from: existing.managerId, to: input.managerId, effectiveDate: effective, reason: managerChangeReason ? String(managerChangeReason).slice(0, 300) : null, changedById: req.user.id });
    }
    // Keep the login email in step with the employee email
    if (input.email && existing.userId && input.email !== existing.email) {
      await tx.user.update({ where: { id: existing.userId }, data: { email: input.email } });
    }
    return updated;
  });

  await createAuditLog(req.user.id, 'UPDATE', 'employees', id, existing, employee, req);
  if (managerChanged) await rerouteOpenRequests(id); // waiting requests follow the new manager
  return employee;
};

// ---------------------------------------------------------------------------
// Lifecycle actions
// ---------------------------------------------------------------------------

const disableLogin = async (tx, userId) => {
  if (!userId) return;
  await tx.user.update({ where: { id: userId }, data: { isActive: false } });
  await tx.refreshToken.deleteMany({ where: { userId } });
};

const reasonSchema = z.object({ reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(500) });

export const deactivateEmployee = async (id, body, req) => {
  const { reason } = parse(reasonSchema, body);
  const existing = await prisma.employee.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError('Employee not found');
  if (!WORKING_STATUSES.includes(existing.employmentStatus)) {
    throw new ValidationError(`Employee is already ${existing.employmentStatus.toLowerCase()}`, null, 'NOT_WORKING');
  }

  const employee = await prisma.$transaction(async (tx) => {
    await disableLogin(tx, existing.userId);
    return tx.employee.update({
      where: { id },
      data: { employmentStatus: 'INACTIVE', updatedById: req.user.id },
      include: listInclude,
    });
  });
  await createAuditLog(req.user.id, 'UPDATE', 'employees', id,
    { employmentStatus: existing.employmentStatus }, { employmentStatus: 'INACTIVE', reason, loginDisabled: true }, req);
  await rerouteApprovalsOf(id); // anything waiting for them as a manager moves on
  return employee;
};

export const reactivateEmployee = async (id, body, req) => {
  const { reason } = parse(reasonSchema, body);
  const existing = await prisma.employee.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError('Employee not found');
  if (WORKING_STATUSES.includes(existing.employmentStatus)) {
    throw new ValidationError('Employee is already active', null, 'ALREADY_ACTIVE');
  }
  if (existing.departmentId) {
    const dept = await prisma.department.findUnique({ where: { id: existing.departmentId }, select: { isActive: true, name: true } });
    if (dept && !dept.isActive) {
      throw new ValidationError(`Their department (${dept.name}) is inactive. Move them to an active department first.`, null, 'DEPARTMENT_INACTIVE');
    }
  }

  // Login stays off: the admin re-issues it with "Approve login", which sets a new temporary password
  const employee = await prisma.employee.update({
    where: { id },
    data: { employmentStatus: 'ACTIVE', terminationDate: null, terminationReason: null, updatedById: req.user.id },
    include: listInclude,
  });
  await createAuditLog(req.user.id, 'UPDATE', 'employees', id,
    { employmentStatus: existing.employmentStatus, terminationDate: existing.terminationDate },
    { employmentStatus: 'ACTIVE', reason }, req);
  return employee;
};

const exitSchema = z.object({
  lastWorkingDay: ymd('Last working day'),
  reason: z.string({ required_error: 'Exit reason is required' }).trim().min(3, 'Exit reason is required').max(500),
  exitType: z.enum(['RESIGNATION', 'TERMINATION', 'RETIREMENT', 'END_OF_CONTRACT', 'OTHER']).default('RESIGNATION'),
});

export const exitEmployee = async (id, body, req) => {
  const input = parse(exitSchema, body);
  await assertOffboardingReady(id); // handover, clearance, settlement... must be done or marked not applicable
  const existing = await prisma.employee.findUnique({
    where: { id },
    include: {
      subordinates: { where: { employmentStatus: { in: WORKING_STATUSES } }, select: { employeeId: true, firstName: true } },
      managedDepartments: { where: { isActive: true }, select: { id: true, name: true } },
    },
  });
  if (!existing) throw new NotFoundError('Employee not found');
  if (existing.employmentStatus === 'TERMINATED') throw new ValidationError('Employee has already exited', null, 'ALREADY_EXITED');
  if (input.lastWorkingDay < existing.hireDate) {
    throw new ValidationError('Last working day cannot be before the joining date', null, 'INVALID_LWD');
  }
  if (input.lastWorkingDay > today()) {
    throw new ValidationError('Record the exit on or after the last working day', null, 'LWD_IN_FUTURE');
  }
  if (existing.subordinates.length) {
    const names = existing.subordinates.slice(0, 5).map((s) => `${s.firstName} (${s.employeeId})`).join(', ');
    throw new ValidationError(
      `${existing.subordinates.length} employee(s) report to this person: ${names}. Assign them a new manager first.`,
      null, 'HAS_SUBORDINATES'
    );
  }

  const employee = await prisma.$transaction(async (tx) => {
    await disableLogin(tx, existing.userId);
    // They can no longer head a department
    if (existing.managedDepartments.length) {
      await tx.department.updateMany({ where: { managerId: id }, data: { managerId: null } });
    }
    return tx.employee.update({
      where: { id },
      data: {
        employmentStatus: 'TERMINATED',
        terminationDate: input.lastWorkingDay,
        terminationReason: `${input.exitType}: ${input.reason}`,
        updatedById: req.user.id,
      },
      include: listInclude,
    });
  });

  // Nothing should stay open after the last day: future leave is cancelled (approved days go back to the
  // balance) and pending attendance-correction requests are closed
  const lastDay = input.lastWorkingDay.toISOString().slice(0, 10);
  const futureLeave = await prisma.leaveRequest.findMany({ where: { employeeId: id, status: { in: ['PENDING', 'APPROVED'] }, startDate: { gt: input.lastWorkingDay } }, select: { id: true } });
  let leaveCancelled = 0;
  for (const r of futureLeave) {
    try { await cancelLeaveRequest(r.id, { reason: `Employee left on ${lastDay}` }, req, { isAdmin: true }); leaveCancelled += 1; } catch (err) { logger.warn('Could not cancel leave on exit', { id: r.id, error: err.message }); }
  }
  const { count: requestsClosed } = await prisma.attendanceRequest.updateMany({ where: { employeeId: id, status: 'PENDING' }, data: { status: 'CANCELLED', decidedAt: new Date(), decisionComment: 'Employee exited' } });

  await createAuditLog(req.user.id, 'UPDATE', 'employees', id,
    { employmentStatus: existing.employmentStatus },
    {
      employmentStatus: 'TERMINATED', exitType: input.exitType, lastWorkingDay: input.lastWorkingDay, leaveCancelled, attendanceRequestsClosed: requestsClosed,
      reason: input.reason, loginDisabled: true, departmentHeadCleared: existing.managedDepartments.map((d) => d.name),
    }, req);
  await rerouteApprovalsOf(id); // anything waiting for them as a manager moves on
  return employee;
};

/**
 * Permanent delete: only for records created by mistake, with no history at all.
 */
export const deleteEmployeePermanently = async (id, req) => {
  const existing = await prisma.employee.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, role: true } },
      _count: {
        select: {
          attendanceRecords: true, leaveRequests: true, leaveBalances: true, payrollRecords: true,
          documents: true, timeEntries: true, subordinates: true, managedDepartments: true,
          performanceReviews: true, approvedLeaveRequests: true,
        },
      },
    },
  });
  if (!existing) throw new NotFoundError('Employee not found');

  const history = Object.entries(existing._count).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`);
  if (history.length) {
    throw new ValidationError(
      `This employee has history (${history.join(', ')}). Use Deactivate or Exit instead of deleting.`,
      null, 'HAS_HISTORY'
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.salaryStructure.deleteMany({ where: { employeeId: id } });
    await tx.employee.delete({ where: { id } });
    if (existing.user?.role === 'EMPLOYEE') {
      // Keep the login row if it is referenced by the audit trail (audit is append-only)
      const audited = await tx.auditLog.count({ where: { userId: existing.user.id } });
      if (audited) await disableLogin(tx, existing.user.id);
      else await tx.user.delete({ where: { id: existing.user.id } });
    }
  });
  await createAuditLog(req.user.id, 'DELETE', 'employees', id, existing, null, req);
};

// ---------------------------------------------------------------------------
// Salary structure (Admin only: payroll.manage)
// ---------------------------------------------------------------------------

const money = (label) => z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? 0 : Number(v)),
  z.number({ invalid_type_error: `${label} must be a number` }).min(0, `${label} cannot be negative`).max(100000000)
);

const salarySchema = z.object({
  basic: z.preprocess((v) => Number(v), z.number({ invalid_type_error: 'Basic pay is required' }).positive('Basic pay must be more than 0').max(100000000)),
  hra: money('HRA'),
  conveyance: money('Conveyance'),
  specialAllowance: money('Special allowance'),
  otherAllowances: money('Other allowances'),
  providentFund: money('Provident fund'),
  professionalTax: money('Professional tax'),
  incomeTax: money('Income tax'),
  otherDeductions: money('Other deductions'),
  effectiveFrom: ymd('Effective from'),
});

export const salaryTotals = (s) => {
  const gross = s.basic + s.hra + s.conveyance + s.specialAllowance + s.otherAllowances;
  const deductions = s.providentFund + s.professionalTax + s.incomeTax + s.otherDeductions;
  return { gross, deductions, net: gross - deductions };
};

const SALARY_KEYS = ['basic', 'hra', 'conveyance', 'specialAllowance', 'otherAllowances', 'providentFund', 'professionalTax', 'incomeTax', 'otherDeductions'];

// Write the structure and its history row (also used when an Admin approves a pending change)
const applySalary = async (id, input, totals, req, { reason = null, revisionId = null } = {}) => {
  const employee = await prisma.employee.findUnique({ where: { id }, include: { salaryStructure: true } });
  const structure = await prisma.$transaction(async (tx) => {
    const saved = await tx.salaryStructure.upsert({
      where: { employeeId: id },
      update: input,
      create: { ...input, employeeId: id },
    });
    // Keep the summary field on the employee in step (monthly gross x 12)
    await tx.employee.update({ where: { id }, data: { baseSalary: totals.gross * 12, updatedById: req.user.id } });
    if (!revisionId) {
      await tx.salaryRevision.create({
        data: { employeeId: id, effectiveFrom: input.effectiveFrom, values: Object.fromEntries(SALARY_KEYS.map((k) => [k, input[k]])), gross: totals.gross, net: totals.net, reason, status: 'APPLIED', requestedById: req.user.id, decidedById: req.user.id, decidedAt: new Date() },
      });
    }
    return saved;
  });
  await createAuditLog(req.user.id, employee.salaryStructure ? 'UPDATE' : 'CREATE', 'salary_structures', id,
    employee.salaryStructure, { ...structure, reason }, req);
  return structure;
};

/**
 * Save a salary structure. Every change is kept in salary_revisions with its effective date.
 * A change to an HR staff member's salary made by someone who is not an Admin waits for
 * Admin approval (HR may not raise each other's pay). Your own salary is blocked earlier (guards).
 */
export const saveSalaryStructure = async (id, body, req) => {
  const { reason: rawReason, ...rest } = body || {};
  const employee = await prisma.employee.findUnique({ where: { id }, include: { salaryStructure: true, user: { select: { role: true } } } });
  if (!employee) throw new NotFoundError('Employee not found');
  const input = parse(salarySchema, rest);
  const totals = salaryTotals(input);
  if (totals.net < 0) throw new ValidationError('Deductions are larger than gross pay', null, 'NEGATIVE_NET');
  const reason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim().slice(0, 300) : null;

  const needsApproval = String(req.user.role).toUpperCase() !== 'ADMIN' && employee.user?.role === 'HR';
  if (needsApproval) {
    const open = await prisma.salaryRevision.findFirst({ where: { employeeId: id, status: 'PENDING_APPROVAL' } });
    if (open) throw new ValidationError('A salary change for this person is already waiting for Admin approval', null, 'PENDING_EXISTS');
    const revision = await prisma.salaryRevision.create({
      data: { employeeId: id, effectiveFrom: input.effectiveFrom, values: Object.fromEntries(SALARY_KEYS.map((k) => [k, input[k]])), gross: totals.gross, net: totals.net, reason, status: 'PENDING_APPROVAL', requestedById: req.user.id },
    });
    await createAuditLog(req.user.id, 'CREATE', 'salary_structures', id, null, { pendingApproval: true, gross: totals.gross, effectiveFrom: input.effectiveFrom, reason }, req);
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    if (admins.length) {
      await prisma.notification.createMany({ data: admins.map((a) => ({ userId: a.id, type: 'PAYROLL', link: `/employees/${id}`, message: `Salary change for HR staff member ${employee.firstName} ${employee.lastName} needs your approval` })) });
    }
    return { pendingApproval: true, revision, totals, structure: employee.salaryStructure };
  }
  const structure = await applySalary(id, input, totals, req, { reason });
  return { structure, totals };
};

export const salaryHistory = (employeeId) => prisma.salaryRevision.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' }, take: 50 });

// Admin: approve or reject a pending salary change for an HR staff member
export const decideSalaryRevision = async (employeeId, revisionId, body, req) => {
  const action = body?.action;
  const comment = typeof body?.comment === 'string' ? body.comment.trim().slice(0, 300) : '';
  if (!['APPROVE', 'REJECT'].includes(action)) throw new ValidationError('action must be APPROVE or REJECT', null, 'VALIDATION_FAILED');
  if (action === 'REJECT' && comment.length < 3) throw new ValidationError('Please give a reason for rejecting', null, 'COMMENT_REQUIRED');
  const rev = await prisma.salaryRevision.findFirst({ where: { id: revisionId, employeeId } });
  if (!rev) throw new NotFoundError('Salary change not found');
  if (rev.status !== 'PENDING_APPROVAL') throw new ValidationError(`This change is already ${rev.status.toLowerCase().replace('_', ' ')}`, null, 'NOT_PENDING');
  if (rev.requestedById === req.user.id) throw new ValidationError('Someone else must approve a salary change you requested', null, 'OWN_REQUEST');
  if (action === 'APPROVE') {
    const input = { ...rev.values, effectiveFrom: rev.effectiveFrom };
    await applySalary(employeeId, input, { gross: rev.gross, net: rev.net }, req, { reason: rev.reason, revisionId: rev.id });
  }
  const updated = await prisma.salaryRevision.update({
    where: { id: rev.id },
    data: { status: action === 'APPROVE' ? 'APPLIED' : 'REJECTED', decidedById: req.user.id, decidedAt: new Date(), decisionComment: comment || null },
  });
  await createAuditLog(req.user.id, action, 'salary_structures', employeeId, { status: 'PENDING_APPROVAL' }, { status: updated.status, comment: comment || null }, req);
  if (rev.requestedById) {
    await prisma.notification.create({ data: { userId: rev.requestedById, type: 'PAYROLL', link: `/employees/${employeeId}`, message: `The salary change you requested was ${action === 'APPROVE' ? 'approved' : `rejected: ${comment}`}` } }).catch(() => {});
  }
  return updated;
};

// ---------------------------------------------------------------------------
// Login approval (unchanged behaviour from earlier phases)
// ---------------------------------------------------------------------------

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Activates the employee's login and issues a fresh temporary password.
 * Calling it again on an approved employee re-issues (resets) the password.
 */
// HR approves Employee logins only; HR / Manager / Admin logins need an Admin
const ROLE_NAME = { ADMIN: 'an Admin', HR: 'an HR', MANAGER: 'a Manager', EMPLOYEE: 'an Employee' };
const assertMayActOnLogin = (user, req, what) => {
  if (user && user.role !== 'EMPLOYEE' && String(req.user.role).toUpperCase() !== 'ADMIN') {
    throw new AuthorizationError(`Only an Admin can ${what} ${ROLE_NAME[user.role] || 'this'} login.`, null, 'ADMIN_APPROVAL_REQUIRED');
  }
};

export const approveEmployee = async (id, req) => {
  const employee = await prisma.employee.findUnique({ where: { id }, include: { user: true } });
  if (!employee) throw new NotFoundError('Employee not found');
  assertMayActOnLogin(employee.user, req, 'approve');
  if (!WORKING_STATUSES.includes(employee.employmentStatus)) {
    throw new ValidationError('Only current employees can be given a login. Reactivate them first.', null, 'NOT_WORKING');
  }
  if (!employee.email) throw new ValidationError('Employee has no email address to log in with', null, 'NO_EMAIL');

  const passwordPlain = crypto.randomBytes(6).toString('base64url');
  const hashedPassword = await bcrypt.hash(passwordPlain, parseInt(process.env.BCRYPT_ROUNDS || '12', 10));
  const loginData = { password: hashedPassword, isActive: true, mustChangePassword: true, failedLoginAttempts: 0, lockedUntil: null };

  let user = employee.user;
  if (!user) {
    const existing = await prisma.user.findUnique({ where: { email: employee.email }, include: { employee: true } });
    if (existing?.employee && existing.employee.id !== employee.id) {
      throw new ValidationError('Email is already used by another employee login', null, 'USER_EXISTS');
    }
    user = existing
      ? await prisma.user.update({ where: { id: existing.id }, data: loginData })
      : await prisma.user.create({ data: { email: employee.email, role: 'EMPLOYEE', ...loginData } });
    await prisma.employee.update({ where: { id }, data: { userId: user.id, updatedById: req.user.id } });
  } else {
    user = await prisma.user.update({ where: { id: user.id }, data: loginData });
  }

  await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
  await createAuditLog(req.user.id, 'APPROVE', 'users', user.id,
    { isActive: employee.user?.isActive ?? false }, { isActive: true, approvedEmployeeId: id }, req);

  let emailSent = false;
  try {
    const { default: emailService } = await import('./emailService.js');
    const portalPath = { ADMIN: '/admin/login', HR: '/hr/login', MANAGER: '/manager/login' }[user.role] || '/login';
    const loginUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}${portalPath}`;
    const result = await emailService.sendEmail({
      to: employee.email,
      subject: 'Your HRMS account has been approved',
      html: `<p>Hi ${escapeHtml(employee.firstName)},</p>
        <p>Your account has been approved. You can now log in at the link below.</p>
        <ul><li><strong>Login:</strong> <a href="${loginUrl}">${loginUrl}</a></li>
        <li><strong>Email:</strong> ${escapeHtml(employee.email)}</li>
        <li><strong>Temporary password:</strong> ${escapeHtml(passwordPlain)}</li></ul>
        <p>You will be asked to choose your own password when you first log in.</p>`,
    });
    emailSent = !!result?.success;
  } catch (err) {
    logger.warn('Failed to send approval email', { error: err.message, employeeId: id });
  }

  return {
    user: { id: user.id, email: user.email, role: user.role, isActive: user.isActive },
    credentials: { email: user.email, password: passwordPlain },
    emailSent,
  };
};

export const revokeEmployeeAccess = async (id, req) => {
  const employee = await prisma.employee.findUnique({ where: { id } });
  if (!employee) throw new NotFoundError('Employee not found');
  if (!employee.userId) throw new ValidationError('Employee has no login account', null, 'NO_USER');
  assertMayActOnLogin(await prisma.user.findUnique({ where: { id: employee.userId }, select: { role: true } }), req, 'revoke');
  await prisma.$transaction((tx) => disableLogin(tx, employee.userId));
  await createAuditLog(req.user.id, 'UPDATE', 'users', employee.userId, { isActive: true }, { isActive: false }, req);
};

export const employeeService = {
  listEmployees, getEmployeeProfile, createEmployee, updateEmployee, deactivateEmployee,
  reactivateEmployee, exitEmployee, deleteEmployeePermanently, saveSalaryStructure,
  approveEmployee, revokeEmployeeAccess,
};
export default employeeService;
