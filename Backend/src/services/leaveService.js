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
import { like } from '../utils/dbText.js';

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
  let created = 0;
  for (const e of employees) {
    for (const p of policies) {
      const exists = await prisma.leaveBalance.findUnique({ where: { employeeId_policyId_year: { employeeId: e.id, policyId: p.id, year } } });
      if (exists) continue;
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

const notifyAdmins = async (message, meta) => {
  try {
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    if (admins.length) {
      await prisma.notification.createMany({ data: admins.map((a) => ({ userId: a.id, message, type: 'LEAVE', link: '/leave', meta })) });
    }
  } catch (err) {
    logger.warn('Could not notify admins', { error: err.message });
  }
};

const fmt = (d) => d.toISOString().slice(0, 10);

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

  const request = await prisma.leaveRequest.create({
    data: {
      employeeId, policyId: policy.id, startDate: dayKey(input.startDate), endDate: dayKey(input.endDate),
      days, reason: input.reason, status: 'PENDING',
    },
    include: requestInclude,
  });
  await createAuditLog(req.user.id, 'CREATE', 'leave_requests', request.id, null,
    { employee: employee.employeeId, leaveType: policy.name, startDate: input.startDate, endDate: input.endDate, days, onBehalf: isAdmin && input.employeeId ? true : undefined }, req);
  await notifyAdmins(`${employee.firstName} ${employee.lastName} requested ${days} day(s) of ${policy.name} (${input.startDate} to ${input.endDate})`, { leaveRequestId: request.id });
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
        decidedByUserId: req.user.id,
        decisionComment: input.comment || null,
        overridden: isOverride || request.overridden,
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
    { status: target, override: isOverride, comment: input.comment, days: request.days, employee: request.employee.employeeId, allowNegativeBalance: input.allowNegativeBalance || undefined }, req);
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
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: reason || null },
      include: requestInclude,
    });
  });
  await createAuditLog(req.user.id, 'UPDATE', 'leave_requests', id, { status: request.status }, { status: 'CANCELLED', reason, balanceRestored: request.status === 'APPROVED' }, req);
  if (!own) await notify(request.employee.userId, `Your ${request.policy.name} (${fmt(request.startDate)} to ${fmt(request.endDate)}) was cancelled by an Admin${reason ? `: ${reason}` : ''}`, { leaveRequestId: id, status: 'CANCELLED' }, req);
  return updated;
};

export const listRequests = async ({ status, departmentId, employeeId, policyId, from, to, search, page = 1, limit = 20 }) => {
  const where = {
    ...(status && { status }),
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
  // Who decided (login account email) for display
  const deciderIds = [...new Set(requests.map((r) => r.decidedByUserId).filter(Boolean))];
  const deciders = deciderIds.length ? await prisma.user.findMany({ where: { id: { in: deciderIds } }, select: { id: true, email: true } }) : [];
  const deciderBy = new Map(deciders.map((d) => [d.id, d.email]));
  return {
    requests: requests.map((r) => ({ ...r, decidedBy: r.decidedByUserId ? deciderBy.get(r.decidedByUserId) || null : null })),
    statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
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
    decisionComment: r.decisionComment, appliedAt: r.appliedAt,
  }));
};
