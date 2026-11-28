// src/services/accountService.js
//
// Login accounts (users) for the Admin portal: create, role changes, reset password,
// lock / unlock, disable / enable, login history.
//
// Safety rules:
//  - There must always be at least one Admin who can log in (active and not locked).
//    The last such Admin cannot be demoted, disabled or locked.
//  - Admins cannot change their own role, or lock / disable themselves.
//  - An EMPLOYEE-role account must be linked to an employee record (the employee portal needs one).
//  - Enabling an account or resetting its password always issues a new temporary password
//    that must be changed at first login; all existing sessions are signed out.
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { ROLES } from '../config/permissions.js';
import { like } from '../utils/dbText.js';

// A manual lock has no end date; stored as a far-future lockedUntil
export const MANUAL_LOCK_UNTIL = new Date('9999-12-31T00:00:00.000Z');
export const isManualLock = (d) => !!d && d.getUTCFullYear() >= 9999;

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];

// Roles whose logins only an Admin may approve (created pending, never approved by HR)
export const PENDING_ROLES = ['HR', 'MANAGER'];

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};

const tempPassword = () => crypto.randomBytes(6).toString('base64url');
const hash = (p) => bcrypt.hash(p, parseInt(process.env.BCRYPT_ROUNDS || '12', 10));

const accountSelect = {
  id: true, email: true, role: true, isActive: true, lastLoginAt: true, lockedUntil: true,
  failedLoginAttempts: true, mustChangePassword: true, passwordChangedAt: true, createdAt: true,
  employee: {
    select: {
      id: true, employeeId: true, firstName: true, lastName: true, employmentStatus: true,
      department: { select: { name: true } }, position: { select: { title: true } },
    },
  },
};

// Derived status for display and filtering
const statusOf = (u) => {
  const now = new Date();
  if (u.lockedUntil && u.lockedUntil > now) return isManualLock(u.lockedUntil) ? 'LOCKED' : 'TEMP_LOCKED';
  if (!u.isActive) return u.lastLoginAt ? 'DISABLED' : 'PENDING';
  if (u.mustChangePassword) return 'MUST_CHANGE_PASSWORD';
  return 'ACTIVE';
};
const present = (u) => ({ ...u, status: statusOf(u) });

const usableAdminCount = (excludeId) => prisma.user.count({
  where: {
    role: 'ADMIN',
    isActive: true,
    id: { not: excludeId },
    OR: [{ lockedUntil: null }, { lockedUntil: { lt: new Date() } }],
  },
});

const assertNotLastAdmin = async (user, what) => {
  if (user.role !== 'ADMIN') return;
  if ((await usableAdminCount(user.id)) === 0) {
    throw new ValidationError(`${user.email} is the only Admin who can log in, so they cannot be ${what}. Add another Admin first.`, null, 'LAST_ADMIN');
  }
};

const assertNotSelf = (user, req, what) => {
  if (user.id === req.user.id) throw new ValidationError(`You cannot ${what} your own account. Ask another Admin.`, null, 'SELF_ACTION');
};

const getOrThrow = async (id) => {
  const user = await prisma.user.findUnique({ where: { id }, select: { ...accountSelect, password: false } });
  if (!user) throw new NotFoundError('Account not found');
  return user;
};

const signOutEverywhere = (userId) => prisma.refreshToken.deleteMany({ where: { userId } });

// ---------------------------------------------------------------------------

export const listAccounts = async ({ page = 1, limit = 20, search, role, status }) => {
  const now = new Date();
  const where = { AND: [] };
  if (role) where.AND.push({ role });
  if (search) {
    where.AND.push({
      OR: [
        { email: like(search) },
        { employee: { firstName: like(search) } },
        { employee: { lastName: like(search) } },
        { employee: { employeeId: like(search) } },
      ],
    });
  }
  const notLocked = { OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] };
  const statusWhere = {
    ACTIVE: { isActive: true, mustChangePassword: false, ...notLocked },
    MUST_CHANGE_PASSWORD: { isActive: true, mustChangePassword: true, ...notLocked },
    LOCKED: { lockedUntil: { gt: now } },
    DISABLED: { isActive: false, lastLoginAt: { not: null }, ...notLocked },
    PENDING: { isActive: false, lastLoginAt: null, ...notLocked },
  }[status];
  if (statusWhere) where.AND.push(statusWhere);

  const [users, total, roleCounts] = await Promise.all([
    prisma.user.findMany({
      where, select: accountSelect, orderBy: [{ role: 'asc' }, { email: 'asc' }],
      skip: (page - 1) * limit, take: limit,
    }),
    prisma.user.count({ where }),
    prisma.user.groupBy({ by: ['role'], _count: true }),
  ]);
  return {
    users: users.map(present),
    roleCounts: Object.fromEntries(roleCounts.map((r) => [r.role, r._count])),
    pagination: { total, page, limit, pages: Math.ceil(total / limit) },
  };
};

export const getAccount = async (id) => {
  const user = await getOrThrow(id);
  const history = await prisma.loginHistory.findMany({
    where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 20,
    select: { id: true, success: true, reason: true, ipAddress: true, userAgent: true, createdAt: true },
  });
  return { ...present(user), loginHistory: history };
};

const createSchema = z.object({
  email: z.string({ required_error: 'Email is required' }).trim().toLowerCase().email('Invalid email'),
  role: z.enum(ROLES),
  employeeId: z.preprocess((v) => (v === '' ? undefined : v), z.string().uuid('Invalid employee').optional()),
});

/**
 * Create a login. Use for Admin / HR / Manager accounts. Employees get their login
 * automatically when their employee record is created.
 */
export const createAccount = async (body, req) => {
  const input = parse(createSchema, body);
  if (await prisma.user.findUnique({ where: { email: input.email } })) {
    throw new ValidationError('An account with this email already exists', null, 'DUPLICATE_EMAIL');
  }

  let employee = null;
  if (input.employeeId) {
    employee = await prisma.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, userId: true, employmentStatus: true } });
    if (!employee) throw new ValidationError('Employee not found', null, 'EMPLOYEE_NOT_FOUND');
    if (employee.userId) throw new ValidationError('That employee already has a login. Change its role instead.', null, 'HAS_LOGIN');
    if (!WORKING.includes(employee.employmentStatus)) throw new ValidationError('That employee is not currently working', null, 'NOT_WORKING');
  } else if (input.role === 'EMPLOYEE') {
    throw new ValidationError('Employee logins are created from the Employees page', null, 'EMPLOYEE_NEEDS_RECORD');
  }

  // HR and Manager logins start PENDING: they cannot sign in until an Admin approves them
  // (Approve on Users & Roles issues the temporary password).
  const needsApproval = PENDING_ROLES.includes(input.role);
  const password = tempPassword();
  const hashed = await hash(password); // outside the transaction: keep it short
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: { email: input.email, role: input.role, password: hashed, isActive: !needsApproval, mustChangePassword: true },
    });
    if (employee) await tx.employee.update({ where: { id: employee.id }, data: { userId: created.id } });
    return created;
  });
  await createAuditLog(req.user.id, 'CREATE', 'users', user.id, null, { email: user.email, role: user.role, employeeId: input.employeeId, pendingApproval: needsApproval }, req);
  return {
    user: present(await getOrThrow(user.id)),
    credentials: needsApproval ? null : { email: user.email, password },
    pendingApproval: needsApproval,
  };
};

export const changeRole = async (id, body, req) => {
  const { role } = parse(z.object({ role: z.enum(ROLES, { errorMap: () => ({ message: 'Choose a valid role' }) }) }), body);
  const user = await getOrThrow(id);
  if (user.role === role) throw new ValidationError(`Account is already ${role}`, null, 'NO_CHANGE');
  assertNotSelf(user, req, 'change the role of');
  if (role !== 'ADMIN') await assertNotLastAdmin(user, 'demoted');
  if (role === 'EMPLOYEE' && !user.employee) {
    throw new ValidationError('Only accounts linked to an employee record can have the Employee role', null, 'EMPLOYEE_NEEDS_RECORD');
  }

  await prisma.user.update({ where: { id }, data: { role } });
  await signOutEverywhere(id); // new role takes effect at next sign-in
  await createAuditLog(req.user.id, 'UPDATE', 'users', id, { role: user.role }, { role }, req);
  return present(await getOrThrow(id));
};

const reasonSchema = z.object({ reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(300) });

export const lockAccount = async (id, body, req) => {
  const { reason } = parse(reasonSchema, body);
  const user = await getOrThrow(id);
  assertNotSelf(user, req, 'lock');
  if (isManualLock(user.lockedUntil)) throw new ValidationError('Account is already locked', null, 'NO_CHANGE');
  await assertNotLastAdmin(user, 'locked');
  await prisma.user.update({ where: { id }, data: { lockedUntil: MANUAL_LOCK_UNTIL } });
  await signOutEverywhere(id);
  await createAuditLog(req.user.id, 'LOCK', 'users', id, null, { reason }, req);
  return present(await getOrThrow(id));
};

export const unlockAccount = async (id, req) => {
  const user = await getOrThrow(id);
  if (!(user.lockedUntil && user.lockedUntil > new Date()) && user.failedLoginAttempts === 0) {
    throw new ValidationError('Account is not locked', null, 'NO_CHANGE');
  }
  await prisma.user.update({ where: { id }, data: { lockedUntil: null, failedLoginAttempts: 0 } });
  await createAuditLog(req.user.id, 'UNLOCK', 'users', id, { lockedUntil: user.lockedUntil, failedLoginAttempts: user.failedLoginAttempts }, null, req);
  return present(await getOrThrow(id));
};

export const disableAccount = async (id, body, req) => {
  const { reason } = parse(reasonSchema, body);
  const user = await getOrThrow(id);
  assertNotSelf(user, req, 'disable');
  if (!user.isActive) throw new ValidationError('Account is already disabled', null, 'NO_CHANGE');
  await assertNotLastAdmin(user, 'disabled');
  await prisma.user.update({ where: { id }, data: { isActive: false } });
  await signOutEverywhere(id);
  await createAuditLog(req.user.id, 'UPDATE', 'users', id, { isActive: true }, { isActive: false, reason }, req);
  return present(await getOrThrow(id));
};

const assertEmployeeCanLogIn = (user) => {
  if (user.employee && !WORKING.includes(user.employee.employmentStatus)) {
    throw new ValidationError(
      `${user.employee.firstName} is ${user.employee.employmentStatus.toLowerCase()}. Reactivate the employee first.`,
      null, 'EMPLOYEE_NOT_WORKING'
    );
  }
};

/** Enable (or approve) an account: issues a new temporary password. */
export const enableAccount = async (id, req) => {
  const user = await getOrThrow(id);
  if (user.isActive) throw new ValidationError('Account is already enabled. Use Reset password for a new password.', null, 'NO_CHANGE');
  assertEmployeeCanLogIn(user);
  const password = tempPassword();
  await prisma.user.update({
    where: { id },
    data: { isActive: true, password: await hash(password), mustChangePassword: true, failedLoginAttempts: 0, lockedUntil: null },
  });
  await signOutEverywhere(id);
  await createAuditLog(req.user.id, 'APPROVE', 'users', id, { isActive: false }, { isActive: true, temporaryPasswordIssued: true }, req);
  return { user: present(await getOrThrow(id)), credentials: { email: user.email, password } };
};

export const resetPassword = async (id, req) => {
  const user = await getOrThrow(id);
  if (!user.isActive) throw new ValidationError('Account is disabled. Enable it instead, which also issues a password.', null, 'DISABLED');
  if (user.id === req.user.id) throw new ValidationError('Change your own password from your profile', null, 'SELF_ACTION');
  assertEmployeeCanLogIn(user);
  const password = tempPassword();
  await prisma.user.update({
    where: { id },
    data: { password: await hash(password), mustChangePassword: true, failedLoginAttempts: 0, lockedUntil: isManualLock(user.lockedUntil) ? user.lockedUntil : null },
  });
  await signOutEverywhere(id);
  await createAuditLog(req.user.id, 'PASSWORD_CHANGE', 'users', id, null, { by: 'admin reset', temporaryPasswordIssued: true }, req);
  return { user: present(await getOrThrow(id)), credentials: { email: user.email, password } };
};

export const listLoginHistory = async ({ page = 1, limit = 50, success, email, from, to }) => {
  const where = {};
  if (success === true || success === false) where.success = success;
  if (email) where.email = like(email);
  if (from || to) {
    where.createdAt = {
      ...(from && { gte: new Date(`${from}T00:00:00.000Z`) }),
      ...(to && { lte: new Date(`${to}T23:59:59.999Z`) }),
    };
  }
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [entries, total, failedLast24h] = await Promise.all([
    prisma.loginHistory.findMany({
      where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      include: { user: { select: { id: true, role: true, employee: { select: { firstName: true, lastName: true } } } } },
    }),
    prisma.loginHistory.count({ where }),
    prisma.loginHistory.count({ where: { success: false, createdAt: { gte: since } } }),
  ]);
  return { entries, failedLast24h, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};
