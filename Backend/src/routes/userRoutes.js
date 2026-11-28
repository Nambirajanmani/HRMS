// src/routes/userRoutes.js — login accounts (Admin portal: Users & roles)
//   GET    /api/users                       list: search, role, status, paging
//   GET    /api/users/login-history         all sign-in attempts: success, email, from, to, paging
//   GET    /api/users/:id                   account + its last 20 sign-ins (self allowed for own profile)
//   POST   /api/users                       create Admin / HR / Manager login -> temporary password
//   PATCH  /api/users/:id/role              { role }
//   POST   /api/users/:id/reset-password    -> temporary password
//   POST   /api/users/:id/lock              { reason }
//   POST   /api/users/:id/unlock
//   POST   /api/users/:id/disable           { reason }
//   POST   /api/users/:id/enable            -> temporary password
import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { can, ROLES, permissionsForRole } from '../config/permissions.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import {
  listAccounts, getAccount, createAccount, changeRole, lockAccount, unlockAccount,
  disableAccount, enableAccount, resetPassword, listLoginHistory,
} from '../services/accountService.js';

const router = express.Router();
const STATUSES = ['ACTIVE', 'MUST_CHANGE_PASSWORD', 'LOCKED', 'DISABLED', 'PENDING'];

const int = (v, d, min, max) => {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? d : Math.min(max, Math.max(min, n));
};
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };
const view = requirePermission('users.view');
const manage = requirePermission('users.manage');

router.get('/', authenticate, view, wrap(async (req, res) => {
  const role = req.query.role?.toUpperCase();
  const status = req.query.status?.toUpperCase();
  if (role && !ROLES.includes(role)) throw new ValidationError('Invalid role', null, 'INVALID_FILTER');
  if (status && !STATUSES.includes(status)) throw new ValidationError('Invalid status', null, 'INVALID_FILTER');
  const data = await listAccounts({
    page: int(req.query.page, 1, 1, 100000),
    limit: int(req.query.limit, 20, 1, 100),
    search: req.query.search?.trim() || undefined,
    role,
    status,
  });
  res.json({ status: 'success', data });
}));

router.get('/login-history', authenticate, view, wrap(async (req, res) => {
  for (const k of ['from', 'to']) {
    if (req.query[k] && !/^\d{4}-\d{2}-\d{2}$/.test(req.query[k])) throw new ValidationError(`${k} must be YYYY-MM-DD`, null, 'INVALID_FILTER');
  }
  const data = await listLoginHistory({
    page: int(req.query.page, 1, 1, 100000),
    limit: int(req.query.limit, 50, 1, 200),
    success: req.query.result === 'success' ? true : req.query.result === 'failed' ? false : undefined,
    email: req.query.email?.trim() || undefined,
    from: req.query.from,
    to: req.query.to,
  });
  res.json({ status: 'success', data });
}));

// Own profile (any signed-in user) or any account (users.view)
router.get('/:id', authenticate, wrap(async (req, res) => {
  const isSelf = req.params.id === req.user.id;
  if (!isSelf && !can(req.user.role, 'users.view')) {
    throw new AuthorizationError('You do not have permission to view this account', null, 'INSUFFICIENT_PERMISSIONS');
  }
  if (isSelf && !can(req.user.role, 'users.view')) {
    // Self view: profile details for the Profile page, without admin-only fields
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true, email: true, role: true, isActive: true, lastLoginAt: true, createdAt: true,
        employee: {
          include: {
            department: { select: { id: true, name: true } },
            position: { select: { id: true, title: true } },
            manager: { select: { id: true, firstName: true, lastName: true, email: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundError('Account not found');
    // Salary and bank details are not part of the self profile
    if (user.employee) {
      const { baseSalary, bankAccountNumber, bankName, bankBranch, taxId, ...safe } = user.employee;
      user.employee = safe;
    }
    return res.json({ status: 'success', data: { user: { ...user, permissions: permissionsForRole(user.role) } } });
  }
  res.json({ status: 'success', data: { user: await getAccount(req.params.id) } });
}));

router.post('/', authenticate, manage, wrap(async (req, res) => {
  const data = await createAccount(req.body, req);
  res.status(201).json({
    status: 'success',
    message: data.pendingApproval
      ? 'Account created and waiting for approval. Click Approve to issue the temporary password.'
      : 'Account created. Share the temporary password with the user.',
    data,
  });
}));

router.patch('/:id/role', authenticate, requirePermission('users.assignRole'), wrap(async (req, res) => {
  const user = await changeRole(req.params.id, req.body, req);
  res.json({ status: 'success', message: `Role changed to ${user.role}. They have been signed out so the change takes effect.`, data: { user } });
}));

router.post('/:id/reset-password', authenticate, manage, wrap(async (req, res) => {
  const data = await resetPassword(req.params.id, req);
  res.json({ status: 'success', message: 'Temporary password issued. They have been signed out everywhere.', data });
}));

router.post('/:id/lock', authenticate, manage, wrap(async (req, res) => {
  const user = await lockAccount(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Account locked and signed out', data: { user } });
}));

router.post('/:id/unlock', authenticate, manage, wrap(async (req, res) => {
  const user = await unlockAccount(req.params.id, req);
  res.json({ status: 'success', message: 'Account unlocked', data: { user } });
}));

router.post('/:id/disable', authenticate, manage, wrap(async (req, res) => {
  const user = await disableAccount(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Account disabled and signed out', data: { user } });
}));

router.post('/:id/enable', authenticate, manage, wrap(async (req, res) => {
  const data = await enableAccount(req.params.id, req);
  res.json({ status: 'success', message: 'Account enabled with a temporary password', data });
}));

export default router;
