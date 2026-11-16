// src/services/leaveService.js
//
// Leave requests and balances.
//
// Balance model (per employee, leave type and calendar year):
//   allocated     yearly entitlement (pro-rated for mid-year joiners) + manual adjustments
//   carryForward  days brought from last year (only for leave types that allow it)
//   used          approved leave days
//   remaining     allocated + carryForward - used   (always recomputed, never edited directly)
//
// Rules:
//  - Leave days are working days only: weekly offs and company holidays are not counted.
//  - A request may not cross a year boundary (balances are yearly) or overlap another
//    pending / approved request of the same employee.
//  - Balance is checked when applying (counting other pending requests) and again on approval.
//    Unpaid leave has no balance.
//  - Approve deducts; cancelling or overriding an approval to rejected restores.
//  - Decisions on already-decided requests are "overrides" and need a comment.
//  - Months whose payroll is locked cannot be changed.
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError, AuthorizationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { loadRules, todayLocal } from './attendanceEngine.js';
import logger from '../utils/logger.js';
import { can } from '../config/permissions.js';
import { like } from '../utils/dbText.js';
import { assertNotOwnRecord } from '../utils/guards.js';
import { firstApprover } from './approverService.js';
import { getSettings } from './settingsStore.js';

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
const NO_BALANCE_TYPES = ['UNPAID'];
const DAY = 86400000;

const ymdOf = (d) => d.toISOString().slice(0, 10);
const dayKey = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const validYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && dayKey(s).toISOString().startsWith(s);

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};

// ---------------------------------------------------------------------------
// Working-day counting
// ---------------------------------------------------------------------------

export const countLeaveDays = async (startYmd, endYmd, rules = null) => {
  const r = rules || await loadRules();
  const holidays = await prisma.holiday.findMany({
    where: { date: { gte: dayKey(startYmd), lte: dayKey(endYmd) }, isOptional: false },
    select: { date: true },
  });
  const holidaySet = new Set(holidays.map((h) => ymdOf(h.date)));
  let days = 0;
  for (let t = dayKey(startYmd).getTime(); t <= dayKey(endYmd).getTime(); t += DAY) {
    const d = new Date(t);
    if (!r.weeklyOff.has(d.getUTCDay()) && !holidaySet.has(ymdOf(d))) days += 1;
  }
  return days;
};

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

const recompute = (b) => b.allocated + b.carryForward - b.used;

/** Entitlement for a year, pro-rated by whole months remaining if the employee joined that year. */
export const entitlementFor = (policy, employee, year) => {
  const hire = employee.hireDate;
  if (hire.getUTCFullYear() > year) return 0;
  if (hire.getUTCFullYear() < year) return policy.daysAllowed;
  const monthsLeft = 12 - hire.getUTCMonth(); // joined in Jan -> 12 months
  return Math.round((policy.daysAllowed * monthsLeft) / 12);
};

const carryForwardFor = async (policy, employeeId, year) => {
  if (!policy.carryForward) return 0;
  const prev = await prisma.leaveBalance.findUnique({
    where: { employeeId_policyId_year: { employeeId, policyId: policy.id, year: year - 1 } },
  });
  if (!prev || prev.remaining <= 0) return 0;
  return policy.maxCarryForward != null ? Math.min(prev.remaining, policy.maxCarryForward) : prev.remaining;
};

/** Get or create the balance row (created on demand from the leave type's entitlement). */
export const ensureBalance = async (employee, policy, year) => {
  const existing = await prisma.leaveBalance.findUnique({
    where: { employeeId_policyId_year: { employeeId: employee.id, policyId: policy.id, year } },
  });
  if (existing) return existing;
  const allocated = entitlementFor(policy, employee, year);
  const carryForward = await carryForwardFor(policy, employee.id, year);
  return prisma.leaveBalance.create({
    data: { employeeId: employee.id, policyId: policy.id, year, allocated, carryForward, used: 0, remaining: allocated + carryForward },
  });
};

const pendingDays = async (employeeId, policyId, year, excludeId = null) => {
  const rows = await prisma.leaveRequest.findMany({
    where: {
      employeeId, policyId, status: 'PENDING', ...(excludeId && { id: { not: excludeId } }),
      startDate: { gte: dayKey(`${year}-01-01`), lte: dayKey(`${year}-12-31`) },
    },
    select: { days: true },
  });
  return rows.reduce((s, r) => s + r.days, 0);
};

/**
 * Allocate balances for a year for every current employee and every active leave type.
 * Existing balances are left untouched (use adjust for changes).
 */
export const allocateYear = async ({ year, policyIds, employeeIds }, req) => {
  const [policies, employees] = await Promise.all([
    prisma.leavePolicy.findMany({ where: { isActive: true, leaveType: { notIn: NO_BALANCE_TYPES }, ...(policyIds?.length && { id: { in: policyIds } }) } }),
    prisma.employee.findMany({
      where: { employmentStatus: { in: WORKING }, ...(employeeIds?.length && { id: { in: employeeIds } }) },
      select: { id: true, hireDate: true },
    }),
  ]);
  // one query for what already exists, instead of one per employee and leave type
  const existing = new Set((await prisma.leaveBalance.findMany({
    where: { year, employeeId: { in: employees.map((e) => e.id) }, policyId: { in: policies.map((p) => p.id) } },
    select: { employeeId: true, policyId: true },
  })).map((b) => `${b.employeeId}|${b.policyId}`));
  let created = 0;
  for (const e of employees) {
    for (const p of policies) {
      if (existing.has(`${e.id}|${p.id}`)) continue;
      await ensureBalance(e, p, year);
      created += 1;
    }
  }
  await createAuditLog(req.user.id, 'CREATE', 'leave_balances', null, null, { allocateYear: year, created, policies: policies.map((p) => p.name) }, req);
  return { created, employees: employees.length, policies: policies.length };
};

export const adjustBalance = async (id, body, req) => {
  const { delta, reason } = parse(z.object({
    delta: z.preprocess((v) => Number(v), z.number().int('Whole days only').refine((v) => v !== 0, 'Enter a number of days other than 0').refine((v) => Math.abs(v) <= 365, 'Too large')),
    reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(300),
  }), body);
  const target = await prisma.leaveBalance.findUnique({ where: { id }, select: { employeeId: true } });
  if (target) assertNotOwnRecord(req, target.employeeId, 'adjust the leave balance on');
  const b = await prisma.leaveBalance.findUnique({ where: { id }, include: { employee: { select: { employeeId: true } }, policy: { select: { name: true } } } });
  if (!b) throw new NotFoundError('Balance not found');
  const allocated = b.allocated + delta;
  const remaining = allocated + b.carryForward - b.used;
  if (allocated < 0) throw new ValidationError('Allocation cannot go below 0', null, 'NEGATIVE_ALLOCATION');
  if (remaining < 0) throw new ValidationError(`That would leave ${remaining} days: ${b.used} day(s) are already used`, null, 'NEGATIVE_BALANCE');
  const updated = await prisma.leaveBalance.update({ where: { id }, data: { allocated, remaining } });
  await createAuditLog(req.user.id, 'UPDATE', 'leave_balances', id,
    { allocated: b.allocated, remaining: b.remaining },
    { employee: b.employee.employeeId, leaveType: b.policy.name, year: b.year, delta, allocated, remaining, reason }, req);
  return updated;
};

export const listBalances = async ({ year, employeeId, departmentId, search, page = 1, limit = 50 }) => {
  const where = {
    year,
    ...(employeeId && { employeeId }),
    employee: {
      employmentStatus: { in: WORKING },
      ...(departmentId && { departmentId }),
      ...(search && { OR: [{ firstName: like(search) }, { lastName: like(search) }, { employeeId: like(search) }] }),
    },
  };
  const [balances, total] = await Promise.all([
    prisma.leaveBalance.findMany({
      where,
      include: {
        employee: { select: { id: true, employeeId: true, firstName: true, lastName: true, department: { select: { name: true } } } },
        policy: { select: { id: true, name: true, leaveType: true } },
      },
      orderBy: [{ employee: { firstName: 'asc' } }, { policy: { name: 'asc' } }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.leaveBalance.count({ where }),
  ]);
  return { year, balances, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};

/** Own balances for the employee portal: { "Casual Leave": 10, ... } plus details. */
export const myBalances = async (employeeId, year) => {
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, hireDate: true } });
  if (!employee) return { summary: {}, details: [] };
  const policies = await prisma.leavePolicy.findMany({ where: { isActive: true, leaveType: { notIn: NO_BALANCE_TYPES } }, orderBy: { name: 'asc' } });
  const details = [];
  for (const p of policies) {
    const b = await ensureBalance(employee, p, year);
    details.push({ policyId: p.id, name: p.name, leaveType: p.leaveType, allocated: b.allocated, carryForward: b.carryForward, used: b.used, remaining: b.remaining, pending: await pendingDays(employeeId, p.id, year) });
  }
  return { summary: Object.fromEntries(details.map((d) => [d.name, d.remaining])), details };
};

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const requestInclude = {
  employee: {
    select: {
      id: true, employeeId: true, firstName: true, lastName: true, email: true, userId: true,
      department: { select: { id: true, name: true } },
    },
  },
  policy: { select: { id: true, name: true, leaveType: true } },
  approver: { select: { id: true, firstName: true, lastName: true, employeeId: true } },
};

const assertMonthOpen = async (startYmd, endYmd) => {
  for (const ym of new Set([startYmd.slice(0, 7), endYmd.slice(0, 7)])) {
    const [y, m] = ym.split('-').map(Number);
    const run = await prisma.payrollRun.findUnique({ where: { month_year: { month: m, year: y } }, select: { lockedAt: true } });
    if (run?.lockedAt) throw new ValidationError(`Payroll for ${ym} is locked; leave in that month cannot be changed.`, null, 'MONTH_LOCKED');
  }
};

const notify = async (userId, message, meta, req) => {
  if (!userId) return;
  try {
    await prisma.notification.create({ data: { userId, message, type: 'LEAVE', link: '/user/leave', meta } });
  } catch (err) {
    (req?.logger || logger).warn('Could not create notification', { error: err.message });
  }
};


const fmt = (d) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Approval routing (HR portal)
//   Employee  -> their manager (stage MANAGER) -> HR final (stage HR)
//   No usable manager (none, left, no active admin-portal login) -> straight to HR
//   A Manager's own leave -> straight to HR
//   HR's own leave (and an Admin's) -> stage ADMIN: only an Admin decides
// ---------------------------------------------------------------------------

export const routeFor = async (employeeId, { onDate = null } = {}) => {
  const first = await firstApprover(employeeId, { onDate });
  if (first.requesterRole === 'HR' || first.requesterRole === 'ADMIN') return { stage: 'ADMIN', approverEmployeeId: null, via: 'staff' };
  if (first.requesterRole === 'MANAGER') return { stage: 'HR', approverEmployeeId: null, via: 'manager-own' };
  return first.approverEmployeeId
    ? { stage: 'MANAGER', approverEmployeeId: first.approverEmployeeId, via: first.via }
    : { stage: 'HR', approverEmployeeId: null, via: first.via };
};

const usersWithRoles = (roles, excludeUserId) => prisma.user.findMany({
  where: { role: { in: roles }, isActive: true, ...(excludeUserId && { id: { not: excludeUserId } }) }, select: { id: true },
});

// Tell whoever has to act next
const notifyStage = async (stage, approverEmployeeId, message, meta, excludeUserId) => {
  try {
    let userIds = [];
    if (stage === 'MANAGER' && approverEmployeeId) {
      const m = await prisma.employee.findUnique({ where: { id: approverEmployeeId }, select: { userId: true } });
      userIds = m?.userId ? [m.userId] : [];
    } else {
      userIds = (await usersWithRoles(stage === 'ADMIN' ? ['ADMIN'] : ['ADMIN', 'HR'], excludeUserId)).map((u) => u.id);
    }
    const link = stage === 'MANAGER' ? '/team/leave' : '/leave';
    if (userIds.length) await prisma.notification.createMany({ data: userIds.map((userId) => ({ userId, message, type: 'LEAVE', link, meta })) });
  } catch (err) {
    logger.warn('Could not notify approvers', { error: err.message });
  }
};

const createSchema = z.object({
  employeeId: z.string().uuid().optional(),
  policyId: z.string({ required_error: 'Choose a leave type' }).uuid('Choose a leave type'),
  startDate: z.string({ required_error: 'Start date is required' }).refine(validYmd, 'Start date must be a valid date'),
  endDate: z.string({ required_error: 'End date is required' }).refine(validYmd, 'End date must be a valid date'),
  reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'Please give a reason').max(500),
});

/**
 * Apply for leave. Employees apply for themselves; Admins (leave.approve) may apply on
 * someone's behalf by passing employeeId.
 */
export const createRequest = async (body, req, { isAdmin }) => {
  const input = parse(createSchema, { ...body, startDate: body?.startDate?.slice(0, 10), endDate: body?.endDate?.slice(0, 10) });
  const employeeId = isAdmin && input.employeeId ? input.employeeId : req.user.employee?.id;
  if (!employeeId) throw new ValidationError('Your account is not linked to an employee record', null, 'NO_EMPLOYEE');

  const [employee, policy, rules] = await Promise.all([
    prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, employeeId: true, firstName: true, lastName: true, hireDate: true, employmentStatus: true, userId: true } }),
    prisma.leavePolicy.findUnique({ where: { id: input.policyId } }),
    loadRules(),
  ]);
  if (!employee) throw new NotFoundError('Employee not found');
  if (!WORKING.includes(employee.employmentStatus)) throw new ValidationError('Leave can only be requested for current employees', null, 'NOT_WORKING');
  if (!policy || !policy.isActive) throw new ValidationError('That leave type is not available', null, 'POLICY_INACTIVE');
  if (input.endDate < input.startDate) throw new ValidationError('End date must be on or after the start date', null, 'INVALID_RANGE');
  if (input.startDate.slice(0, 4) !== input.endDate.slice(0, 4)) {
    throw new ValidationError('Leave cannot cross into a new year. Make two requests (one per year).', null, 'CROSSES_YEAR');
  }
  if (input.startDate < ymdOf(employee.hireDate)) throw new ValidationError('Leave cannot start before the joining date', null, 'BEFORE_HIRE');

  const today = todayLocal(rules);
  // Employees may apply for recent past days (e.g. sick leave) but not far back
  const earliest = ymdOf(new Date(dayKey(today).getTime() - 30 * DAY));
  if (!isAdmin && input.startDate < earliest) throw new ValidationError('Leave more than 30 days in the past must be entered by an Admin', null, 'TOO_FAR_BACK');
  await assertMonthOpen(input.startDate, input.endDate);

  const minNotice = (await getSettings(['approvals.minNoticeDays']))['approvals.minNoticeDays'];
  if (!isAdmin && minNotice > 0 && !['SICK', 'EMERGENCY'].includes(policy.leaveType)) {
    const earliestStart = ymdOf(new Date(dayKey(today).getTime() + minNotice * DAY));
    if (input.startDate < earliestStart) {
      throw new ValidationError(`${policy.name} must be requested at least ${minNotice} day(s) in advance (from ${earliestStart}). For urgent leave, ask HR.`, null, 'NOTICE_TOO_SHORT');
    }
  }
  const days = await countLeaveDays(input.startDate, input.endDate, rules);
  if (days === 0) throw new ValidationError('Those dates are all weekly offs or holidays, so no leave is needed', null, 'NO_WORKING_DAYS');

  const overlap = await prisma.leaveRequest.findFirst({
    where: {
      employeeId, status: { in: ['PENDING', 'APPROVED'] },
      startDate: { lte: dayKey(input.endDate) }, endDate: { gte: dayKey(input.startDate) },
    },
    select: { startDate: true, endDate: true, status: true },
  });
  if (overlap) {
    throw new ValidationError(`Overlaps a ${overlap.status.toLowerCase()} request (${fmt(overlap.startDate)} to ${fmt(overlap.endDate)})`, null, 'OVERLAPPING_REQUEST');
  }

  const year = Number(input.startDate.slice(0, 4));
  if (!NO_BALANCE_TYPES.includes(policy.leaveType)) {
    const balance = await ensureBalance(employee, policy, year);
    const available = balance.remaining - await pendingDays(employeeId, policy.id, year);
    if (days > available) {
      throw new ValidationError(
        `Not enough ${policy.name} balance: ${days} day(s) requested, ${Math.max(available, 0)} available (including pending requests)`,
        null, 'INSUFFICIENT_BALANCE'
      );
    }
  }

  const route = await routeFor(employeeId, { onDate: input.startDate });
  const request = await prisma.leaveRequest.create({
    data: {
      employeeId, policyId: policy.id, startDate: dayKey(input.startDate), endDate: dayKey(input.endDate),
      days, reason: input.reason, status: 'PENDING', stage: route.stage, approverEmployeeId: route.approverEmployeeId,
    },
    include: requestInclude,
  });
  await createAuditLog(req.user.id, 'CREATE', 'leave_requests', request.id, null,
    { employee: employee.employeeId, leaveType: policy.name, startDate: input.startDate, endDate: input.endDate, days, onBehalf: isAdmin && input.employeeId ? true : undefined }, req);
  await notifyStage(route.stage, route.approverEmployeeId,
    `${employee.firstName} ${employee.lastName} requested ${days} day(s) of ${policy.name} (${input.startDate} to ${input.endDate})${route.stage === 'MANAGER' ? '' : route.stage === 'ADMIN' ? ' (needs an Admin)' : ''}`,
    { leaveRequestId: request.id }, req.user.id);
  return request;
};

const decisionSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT'], { errorMap: () => ({ message: 'action must be APPROVE or REJECT' }) }),
  comment: z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), z.string().max(500).optional()),
  allowNegativeBalance: z.boolean().optional(),
});

/**
 * Approve or reject. On a PENDING request this is a normal decision; on an APPROVED or
 * REJECTED request it is an override and needs a comment.
 */
export const decideRequest = async (id, body, req) => {
  const input = parse(decisionSchema, body);
  const request = await prisma.leaveRequest.findUnique({ where: { id }, include: { ...requestInclude, policy: true } });
  if (!request) throw new NotFoundError('Leave request not found');
  if (request.status === 'CANCELLED') throw new ValidationError('This request was cancelled', null, 'CANCELLED');

  const target = input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  if (request.status === target) throw new ValidationError(`Request is already ${target.toLowerCase()}`, null, 'NO_CHANGE');
  const isOverride = request.status !== 'PENDING';
  if ((isOverride || target === 'REJECTED') && (!input.comment || input.comment.length < 3)) {
    throw new ValidationError(isOverride ? 'A comment is required to override a decision' : 'Please give a reason for rejecting', null, 'COMMENT_REQUIRED');
  }
  if (request.employee.userId === req.user.id) throw new AuthorizationError('You cannot decide your own leave request', null, 'OWN_REQUEST');

  // Stage rules for a pending request
  const stage = request.status === 'PENDING' ? (request.stage || 'HR') : null;
  const isFirstApprover = !!req.user.employee?.id && request.approverEmployeeId === req.user.employee.id;
  let skippedManager = false;
  if (stage === 'MANAGER') {
    if (isFirstApprover) return managerDecision(request, input, req);
    if (!can(req.user.role, 'leave.override')) {
      throw new AuthorizationError(`Waiting for ${request.approver ? `${request.approver.firstName} ${request.approver.lastName}` : 'the manager'} to approve first`, null, 'AWAITING_MANAGER');
    }
    if (!input.comment || input.comment.length < 3) throw new ValidationError('Add a comment explaining why the manager step is skipped', null, 'COMMENT_REQUIRED');
    skippedManager = true; // Admin decided without the manager: recorded as an override
  }
  if (stage === 'ADMIN' && String(req.user.role).toUpperCase() !== 'ADMIN') {
    throw new AuthorizationError('This request is decided by an Admin (HR staff leave)', null, 'ADMIN_STAGE');
  }
  if (!can(req.user.role, 'leave.approve')) throw new AuthorizationError('You cannot give the final decision on leave', null, 'NOT_FINAL_APPROVER');
  // Changing an earlier decision or allowing a negative balance is an Admin override
  if ((isOverride || input.allowNegativeBalance) && !can(req.user.role, 'leave.override')) {
    throw new AuthorizationError('Only an Admin can override a decision or allow a negative balance', null, 'OVERRIDE_ADMIN_ONLY');
  }
  await assertMonthOpen(fmt(request.startDate), fmt(request.endDate));

  const year = request.startDate.getUTCFullYear();
  const usesBalance = !NO_BALANCE_TYPES.includes(request.policy.leaveType);

  // Make sure the balance row exists before the transaction (SQLite: no writes outside an open transaction)
  let balanceId = null;
  if (usesBalance) {
    const employee = await prisma.employee.findUnique({ where: { id: request.employeeId }, select: { id: true, hireDate: true } });
    balanceId = (await ensureBalance(employee, request.policy, year)).id;
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (usesBalance) {
      const balance = await tx.leaveBalance.findUnique({ where: { id: balanceId } });
      if (target === 'APPROVED') {
        const remaining = balance.remaining - request.days;
        if (remaining < 0 && !input.allowNegativeBalance) {
          throw new ValidationError(
            `Not enough balance: ${balance.remaining} day(s) left, ${request.days} requested. Tick "allow negative balance" to approve anyway.`,
            null, 'INSUFFICIENT_BALANCE'
          );
        }
        await tx.leaveBalance.update({ where: { id: balance.id }, data: { used: balance.used + request.days, remaining } });
      } else if (request.status === 'APPROVED') {
        // Overriding an approval: give the days back
        await tx.leaveBalance.update({
          where: { id: balance.id },
          data: { used: balance.used - request.days, remaining: balance.remaining + request.days },
        });
      }
    }
    const now = new Date();
    return tx.leaveRequest.update({
      where: { id },
      data: {
        status: target,
        stage: null,
        decidedByUserId: req.user.id,
        decisionComment: input.comment || null,
        overridden: isOverride || skippedManager || request.overridden,
        approvedById: req.user.employee?.id || null,
        approvedAt: target === 'APPROVED' ? now : request.approvedAt,
        rejectedAt: target === 'REJECTED' ? now : null,
        rejectionReason: target === 'REJECTED' ? input.comment : null,
      },
      include: requestInclude,
    });
  });

  await createAuditLog(req.user.id, target === 'APPROVED' ? 'APPROVE' : 'REJECT', 'leave_requests', id,
    { status: request.status },
    { status: target, override: isOverride || skippedManager, skippedManager: skippedManager || undefined, comment: input.comment, days: request.days, employee: request.employee.employeeId, allowNegativeBalance: input.allowNegativeBalance || undefined }, req);
  await notify(request.employee.userId,
    `Your ${request.policy.name} (${fmt(request.startDate)} to ${fmt(request.endDate)}) was ${target.toLowerCase()}${input.comment ? `: ${input.comment}` : ''}`,
    { leaveRequestId: id, status: target }, req);
  return updated;
};

/** Cancel: employees their own pending / not-yet-started requests; Admins any request. */
export const cancelRequest = async (id, body, req, { isAdmin }) => {
  const request = await prisma.leaveRequest.findUnique({ where: { id }, include: { ...requestInclude, policy: true } });
  if (!request) throw new NotFoundError('Leave request not found');
  const own = request.employeeId === req.user.employee?.id;
  if (!isAdmin && !own) throw new AuthorizationError('You can only cancel your own requests', null, 'ACCESS_DENIED');
  if (!['PENDING', 'APPROVED'].includes(request.status)) throw new ValidationError(`A ${request.status.toLowerCase()} request cannot be cancelled`, null, 'INVALID_STATUS');

  const rules = await loadRules();
  if (!isAdmin && request.status === 'APPROVED' && fmt(request.startDate) <= todayLocal(rules)) {
    throw new ValidationError('Leave that has started can only be cancelled by an Admin', null, 'ALREADY_STARTED');
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (isAdmin && !own && reason.length < 3) throw new ValidationError('A reason is required', null, 'COMMENT_REQUIRED');

  // Manager portal: an employee cancelling APPROVED leave that went through a manager asks that
  // manager (or whoever approves for them now). Without a usable approver it is cancelled at once.
  if (own && !isAdmin && request.status === 'APPROVED' && request.approverEmployeeId && !body?.__approvedCancellation) {
    if (request.cancelRequestedAt) throw new ValidationError('Cancellation has already been requested', null, 'ALREADY_REQUESTED');
    const first = await firstApprover(request.employeeId);
    if (first.approverEmployeeId) {
      if (reason.length < 3) throw new ValidationError('Give a reason for cancelling', null, 'COMMENT_REQUIRED');
      const updated = await prisma.leaveRequest.update({ where: { id }, data: { cancelRequestedAt: new Date(), cancelRequestReason: reason }, include: requestInclude });
      await createAuditLog(req.user.id, 'UPDATE', 'leave_requests', id, { status: 'APPROVED' }, { cancellationRequested: true, reason }, req);
      await notifyStage('MANAGER', first.approverEmployeeId, `${request.employee.firstName} ${request.employee.lastName} asked to cancel approved ${request.policy.name} (${fmt(request.startDate)} to ${fmt(request.endDate)})`, { leaveRequestId: id }, req.user.id);
      return { ...updated, cancellationPending: true };
    }
  }
  await assertMonthOpen(fmt(request.startDate), fmt(request.endDate));

  const updated = await prisma.$transaction(async (tx) => {
    if (request.status === 'APPROVED' && !NO_BALANCE_TYPES.includes(request.policy.leaveType)) {
      const b = await tx.leaveBalance.findUnique({
        where: { employeeId_policyId_year: { employeeId: request.employeeId, policyId: request.policyId, year: request.startDate.getUTCFullYear() } },
      });
      if (b) await tx.leaveBalance.update({ where: { id: b.id }, data: { used: b.used - request.days, remaining: b.remaining + request.days } });
    }
    return tx.leaveRequest.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: reason || null, cancelRequestedAt: null },
      include: requestInclude,
    });
  });
  await createAuditLog(req.user.id, 'UPDATE', 'leave_requests', id, { status: request.status }, { status: 'CANCELLED', reason, balanceRestored: request.status === 'APPROVED' }, req);
  if (!own) await notify(request.employee.userId, `Your ${request.policy.name} (${fmt(request.startDate)} to ${fmt(request.endDate)}) was cancelled${reason ? `: ${reason}` : ''}`, { leaveRequestId: id, status: 'CANCELLED' }, req);
  return updated;
};

// First-level decision by the employee's manager
const managerDecision = async (request, input, req) => {
  if (input.action === 'REJECT' && (!input.comment || input.comment.length < 3)) {
    throw new ValidationError('Please give a reason for rejecting', null, 'COMMENT_REQUIRED');
  }
  await assertMonthOpen(fmt(request.startDate), fmt(request.endDate));
  const now = new Date();
  const approved = input.action === 'APPROVE';
  const updated = await prisma.leaveRequest.update({
    where: { id: request.id },
    data: {
      managerDecision: approved ? 'APPROVED' : 'REJECTED', managerComment: input.comment || null,
      managerDecidedAt: now, managerDecidedByUserId: req.user.id,
      ...(approved
        ? { stage: 'HR' }
        : { status: 'REJECTED', stage: null, decidedByUserId: req.user.id, decisionComment: input.comment, rejectedAt: now, rejectionReason: input.comment }),
    },
    include: requestInclude,
  });
  await createAuditLog(req.user.id, approved ? 'APPROVE' : 'REJECT', 'leave_requests', request.id, { status: 'PENDING', stage: 'MANAGER' },
    { step: 'manager', decision: approved ? 'APPROVED' : 'REJECTED', comment: input.comment || null, employee: request.employee.employeeId }, req);
  const who = `${request.employee.firstName} ${request.employee.lastName}`;
  const range = `${fmt(request.startDate)} to ${fmt(request.endDate)}`;
  if (approved) {
    await notifyStage('HR', null, `${who}'s ${request.policy.name} (${range}) was approved by their manager and is waiting for HR`, { leaveRequestId: request.id }, req.user.id);
    await notify(request.employee.userId, `Your manager approved your ${request.policy.name} (${range}). It now goes to HR for final approval.`, { leaveRequestId: request.id }, req);
  } else {
    await notify(request.employee.userId, `Your ${request.policy.name} (${range}) was rejected by your manager: ${input.comment}`, { leaveRequestId: request.id, status: 'REJECTED' }, req);
  }
  return updated;
};

// Requests where the caller is the first approver (their team)
// Inbox for the first approver. view: pending | history | cancellations
export const teamRequests = async (approverEmployeeId, { view = 'pending', teamIds = [] } = {}) => {
  const where = view === 'pending'
    ? { approverEmployeeId, status: 'PENDING', stage: 'MANAGER' }
    : view === 'cancellations'
      ? { employeeId: { in: teamIds }, status: 'APPROVED', cancelRequestedAt: { not: null } }
      : { approverEmployeeId, OR: [{ managerDecision: { not: null } }, { status: { not: 'PENDING' } }] };
  const requests = await prisma.leaveRequest.findMany({ where, include: requestInclude, orderBy: [{ startDate: view === 'history' ? 'desc' : 'asc' }], take: 100 });
  const [pending, cancellations] = await Promise.all([
    prisma.leaveRequest.count({ where: { approverEmployeeId, status: 'PENDING', stage: 'MANAGER' } }),
    prisma.leaveRequest.count({ where: { employeeId: { in: teamIds }, status: 'APPROVED', cancelRequestedAt: { not: null } } }),
  ]);
  return { requests: view === 'history' ? requests : await withContext(requests), pending, cancellations };
};

// For each request: the employee's balance for that leave type and who else in the same team is away
const withContext = async (requests) => {
  if (!requests.length) return requests;
  const threshold = (await getSettings(['approvals.clashThreshold']))['approvals.clashThreshold'];
  const out = [];
  for (const r of requests) {
    const year = r.startDate.getUTCFullYear();
    const [balance, emp] = await Promise.all([
      prisma.leaveBalance.findUnique({ where: { employeeId_policyId_year: { employeeId: r.employeeId, policyId: r.policyId, year } } }),
      prisma.employee.findUnique({ where: { id: r.employeeId }, select: { managerId: true } }),
    ]);
    const away = emp?.managerId ? await prisma.leaveRequest.findMany({
      where: {
        id: { not: r.id }, status: { in: ['APPROVED', 'PENDING'] }, employee: { managerId: emp.managerId, NOT: { id: r.employeeId } },
        startDate: { lte: r.endDate }, endDate: { gte: r.startDate },
      },
      select: { status: true, startDate: true, endDate: true, employee: { select: { firstName: true, lastName: true } } },
    }) : [];
    const people = [...new Map(away.map((a) => [`${a.employee.firstName} ${a.employee.lastName}`, a])).values()]
    out.push({
      ...r,
      balance: balance ? { remaining: balance.remaining, used: balance.used, allocated: balance.allocated + balance.carryForward } : null,
      alsoAway: people.map((a) => ({ name: `${a.employee.firstName} ${a.employee.lastName}`, status: a.status, from: fmt(a.startDate), to: fmt(a.endDate) })),
      clash: people.length >= threshold,
    });
  }
  return out;
};

// The first approver (or HR/Admin) decides a request to cancel approved leave
export const decideCancellation = async (id, body, req) => {
  const action = body?.action;
  const comment = typeof body?.comment === 'string' ? body.comment.trim() : '';
  if (!['APPROVE', 'REJECT'].includes(action)) throw new ValidationError('action must be APPROVE or REJECT', null, 'VALIDATION_FAILED');
  const request = await prisma.leaveRequest.findUnique({ where: { id }, include: { ...requestInclude, policy: true } });
  if (!request) throw new NotFoundError('Leave request not found');
  if (request.status !== 'APPROVED' || !request.cancelRequestedAt) throw new ValidationError('No cancellation is waiting for this request', null, 'NO_CANCELLATION');
  if (request.employee.userId === req.user.id) throw new AuthorizationError('You cannot decide your own request', null, 'OWN_REQUEST');
  const first = await firstApprover(request.employeeId);
  const isApprover = !!req.user.employee?.id && first.approverEmployeeId === req.user.employee.id;
  if (!isApprover && !can(req.user.role, 'leave.approve')) throw new AuthorizationError('This cancellation is not waiting for you', null, 'NOT_YOUR_REQUEST');
  if (action === 'REJECT') {
    if (comment.length < 3) throw new ValidationError('Please give a reason for refusing the cancellation', null, 'COMMENT_REQUIRED');
    const updated = await prisma.leaveRequest.update({ where: { id }, data: { cancelRequestedAt: null, cancelRequestReason: null }, include: requestInclude });
    await createAuditLog(req.user.id, 'REJECT', 'leave_requests', id, { cancellationRequested: true }, { cancellation: 'refused', comment }, req);
    await notify(request.employee.userId, `Your request to cancel ${request.policy.name} (${fmt(request.startDate)} to ${fmt(request.endDate)}) was refused: ${comment}`, { leaveRequestId: id }, req);
    return updated;
  }
  return cancelRequest(id, { reason: `Cancellation approved${comment ? `: ${comment}` : ''} (employee: ${request.cancelRequestReason || 'no reason given'})`, __approvedCancellation: true }, req, { isAdmin: true });
};

export const listRequests = async ({ status, stage, departmentId, employeeId, policyId, from, to, search, page = 1, limit = 20 }) => {
  const where = {
    ...(status && { status }),
    // stage HR also covers requests made before two-step approval existed (stage empty)
    ...(stage && { status: 'PENDING', ...(stage === 'HR' ? { OR: [{ stage: 'HR' }, { stage: null }] } : { stage: { in: stage.split(',') } }) }),
    ...(employeeId && { employeeId }),
    ...(policyId && { policyId }),
    ...((from || to) && {
      ...(to && { startDate: { lte: dayKey(to) } }),
      ...(from && { endDate: { gte: dayKey(from) } }),
    }),
    ...((departmentId || search) && {
      employee: {
        ...(departmentId && { departmentId }),
        ...(search && { OR: [{ firstName: like(search) }, { lastName: like(search) }, { employeeId: like(search) }] }),
      },
    }),
  };
  const [requests, total, counts] = await Promise.all([
    prisma.leaveRequest.findMany({
      where, include: requestInclude,
      orderBy: [{ status: 'desc' }, { startDate: 'desc' }], // PENDING sorts first
      skip: (page - 1) * limit, take: limit,
    }),
    prisma.leaveRequest.count({ where }),
    prisma.leaveRequest.groupBy({ by: ['status'], _count: true }),
  ]);
  const stageCounts = Object.fromEntries((await prisma.leaveRequest.groupBy({ by: ['stage'], where: { status: 'PENDING' }, _count: true })).map((c) => [c.stage || 'HR', c._count]));
  // Who decided (login account email) for display
  const deciderIds = [...new Set(requests.map((r) => r.decidedByUserId).filter(Boolean))];
  const deciders = deciderIds.length ? await prisma.user.findMany({ where: { id: { in: deciderIds } }, select: { id: true, email: true } }) : [];
  const deciderBy = new Map(deciders.map((d) => [d.id, d.email]));
  return {
    requests: requests.map((r) => ({ ...r, decidedBy: r.decidedByUserId ? deciderBy.get(r.decidedByUserId) || null : null })),
    statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
    stageCounts,
    pagination: { total, page, limit, pages: Math.ceil(total / limit) },
  };
};

/** Who is away: approved (and optionally pending) leave overlapping a month. */
export const leaveCalendar = async ({ month, departmentId, includePending }) => {
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const last = ymdOf(new Date(Date.UTC(y, m, 0)));
  const requests = await prisma.leaveRequest.findMany({
    where: {
      status: { in: includePending ? ['APPROVED', 'PENDING'] : ['APPROVED'] },
      startDate: { lte: dayKey(last) }, endDate: { gte: dayKey(first) },
      ...(departmentId && { employee: { departmentId } }),
    },
    include: requestInclude,
    orderBy: { startDate: 'asc' },
  });
  const holidays = await prisma.holiday.findMany({ where: { date: { gte: dayKey(first), lte: dayKey(last) } }, select: { date: true, name: true, isOptional: true } });
  const rules = await loadRules();
  return {
    month, first, last,
    weeklyOff: [...rules.weeklyOff],
    holidays: holidays.map((h) => ({ date: ymdOf(h.date), name: h.name, isOptional: h.isOptional })),
    leaves: requests.map((r) => ({
      id: r.id, status: r.status, days: r.days, startDate: fmt(r.startDate), endDate: fmt(r.endDate),
      employee: r.employee, policy: r.policy,
    })),
  };
};

export const myRequests = async (employeeId) => {
  const requests = await prisma.leaveRequest.findMany({
    where: { employeeId }, include: { policy: { select: { name: true, leaveType: true } } }, orderBy: { startDate: 'desc' },
  });
  // Field names kept for the existing employee page (leaveType, numberOfDays)
  return requests.map((r) => ({
    id: r.id, status: r.status, startDate: r.startDate, endDate: r.endDate, reason: r.reason,
    leaveType: r.policy.leaveType, policyName: r.policy.name, numberOfDays: r.days, days: r.days,
    decisionComment: r.decisionComment, appliedAt: r.appliedAt, stage: r.stage,
    cancelRequestedAt: r.cancelRequestedAt, cancellationReason: r.cancellationReason,
  }));
};
