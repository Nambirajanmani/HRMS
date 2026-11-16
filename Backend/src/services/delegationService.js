// Absent managers (Manager portal rule 2): a manager may nominate a delegate for a date range.
//   - while a delegation is active, new requests from the manager's team go to the delegate,
//     and the delegate sees that team (team views, approvals)
//   - a manager on approved leave without a delegate: new requests go straight to HR
// Also: when someone's manager changes, their open first-step requests follow the new manager.
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError, AuthorizationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { loadRules, todayLocal } from './attendanceEngine.js';
import { registerAbsenceResolver, usableApprover, firstApprover } from './approverService.js';
import { registerDelegatedTeams } from '../utils/team.js';
import logger from '../utils/logger.js';

const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && dayKey(v).toISOString().startsWith(v);
const today = async () => todayLocal(await loadRules());
const name = (e) => (e ? `${e.firstName} ${e.lastName}` : null);
const activeOn = (d) => ({ cancelledAt: null, startDate: { lte: dayKey(d) }, endDate: { gte: dayKey(d) } });

// ---------------------------------------------------------------------------
// Hooks used by approverService (routing) and utils/team (team scoping)
// ---------------------------------------------------------------------------

registerAbsenceResolver(async (managerId) => {
  const t = await today();
  const delegation = await prisma.managerDelegation.findFirst({
    where: { managerId, ...activeOn(t) },
    include: { delegate: { select: { id: true, employmentStatus: true, user: { select: { role: true, isActive: true } } } } },
    orderBy: { createdAt: 'desc' },
  });
  if (delegation && usableApprover(delegation.delegate)) return { approverEmployeeId: delegation.delegate.id, via: 'delegate' };
  const away = await prisma.leaveRequest.count({ where: { employeeId: managerId, status: 'APPROVED', startDate: { lte: dayKey(t) }, endDate: { gte: dayKey(t) } } });
  if (away) return { approverEmployeeId: null, via: 'absent' };
  return { approverEmployeeId: managerId, via: 'manager' };
});

registerDelegatedTeams(async (delegateId) => {
  const t = await today();
  const rows = await prisma.managerDelegation.findMany({ where: { delegateId, ...activeOn(t) }, select: { managerId: true } });
  return rows.map((r) => r.managerId);
});

// ---------------------------------------------------------------------------
// Delegations
// ---------------------------------------------------------------------------

const schema = z.object({
  delegateId: z.string({ required_error: 'Choose who covers for you' }).uuid('Choose who covers for you'),
  startDate: z.string().refine(isDate, 'Start date must be a date (YYYY-MM-DD)'),
  endDate: z.string().refine(isDate, 'End date must be a date (YYYY-MM-DD)'),
  reason: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().max(300).optional()),
});

const include = {
  manager: { select: { id: true, firstName: true, lastName: true } },
  delegate: { select: { id: true, firstName: true, lastName: true } },
};
const present = (d) => ({ ...d, managerName: name(d.manager), delegateName: name(d.delegate) });

export const myDelegations = async (req) => {
  const me = req.user.employee?.id;
  if (!me) return { given: [], received: [] };
  const t = await today();
  const [given, received] = await Promise.all([
    prisma.managerDelegation.findMany({ where: { managerId: me, cancelledAt: null, endDate: { gte: dayKey(t) } }, include, orderBy: { startDate: 'asc' } }),
    prisma.managerDelegation.findMany({ where: { delegateId: me, cancelledAt: null, endDate: { gte: dayKey(t) } }, include, orderBy: { startDate: 'asc' } }),
  ]);
  return { given: given.map(present), received: received.map(present) };
};

// People who can cover: anyone (other than me) who can use the approval screens
export const delegateCandidates = async (req) => {
  const me = req.user.employee?.id;
  const rows = await prisma.employee.findMany({
    where: { id: { not: me || undefined }, employmentStatus: { in: ['ACTIVE', 'PROBATION', 'ON_LEAVE'] }, user: { isActive: true, role: { in: ['MANAGER', 'HR', 'ADMIN'] } } },
    select: { id: true, firstName: true, lastName: true, position: { select: { title: true } }, user: { select: { role: true } } },
    orderBy: { firstName: 'asc' },
  });
  return rows.map((r) => ({ id: r.id, name: name(r), title: r.position?.title || null, role: r.user.role }));
};

export const createDelegation = async (body, req) => {
  const me = req.user.employee?.id;
  if (!me) throw new ValidationError('Your account is not linked to an employee record', null, 'NO_EMPLOYEE');
  const input = parse(body);
  if (input.delegateId === me) throw new ValidationError('Choose someone else to cover for you', null, 'SELF');
  if (input.endDate < input.startDate) throw new ValidationError('The end date must be on or after the start date', null, 'INVALID_RANGE');
  if (input.endDate < await today()) throw new ValidationError('That period is already over', null, 'PAST');
  const delegate = await prisma.employee.findUnique({ where: { id: input.delegateId }, select: { id: true, firstName: true, lastName: true, employmentStatus: true, user: { select: { role: true, isActive: true } } } });
  if (!usableApprover(delegate)) throw new ValidationError('Choose a manager, HR or Admin who can sign in', null, 'INVALID_DELEGATE');
  const overlap = await prisma.managerDelegation.findFirst({ where: { managerId: me, cancelledAt: null, startDate: { lte: dayKey(input.endDate) }, endDate: { gte: dayKey(input.startDate) } } });
  if (overlap) throw new ValidationError('You already have a delegate for part of that period', null, 'OVERLAP');
  const d = await prisma.managerDelegation.create({
    data: { managerId: me, delegateId: input.delegateId, startDate: dayKey(input.startDate), endDate: dayKey(input.endDate), reason: input.reason || null, createdById: req.user.id },
    include,
  });
  await createAuditLog(req.user.id, 'CREATE', 'delegations', d.id, null, { delegate: name(delegate), from: input.startDate, to: input.endDate }, req);
  if (input.startDate <= await today()) await rerouteApprovalsOf(me); // starts now: hand over what is waiting
  const u = await prisma.employee.findUnique({ where: { id: delegate.id }, select: { userId: true } });
  if (u?.userId) {
    await prisma.notification.create({ data: { userId: u.userId, type: 'LEAVE', link: '/team/leave', message: `${name(req.user.employee) || 'A manager'} asked you to approve their team's requests from ${input.startDate} to ${input.endDate}` } }).catch(() => {});
  }
  return present(d);
};

export const cancelDelegation = async (id, req) => {
  const d = await prisma.managerDelegation.findUnique({ where: { id } });
  if (!d || d.cancelledAt) throw new NotFoundError('Delegation not found');
  if (d.managerId !== req.user.employee?.id && !['ADMIN', 'HR'].includes(String(req.user.role).toUpperCase())) {
    throw new AuthorizationError('You can only cancel your own delegation', null, 'ACCESS_DENIED');
  }
  await prisma.managerDelegation.update({ where: { id }, data: { cancelledAt: new Date() } });
  await createAuditLog(req.user.id, 'DELETE', 'delegations', id, { delegateId: d.delegateId }, { cancelled: true }, req);
  await rerouteApprovalsOf(d.delegateId); // hand back what the delegate was holding
  return { cancelled: true };
};

function parse(body) {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
}

// ---------------------------------------------------------------------------
// Manager changed while requests are waiting: move them to whoever approves now
// ---------------------------------------------------------------------------

export const rerouteOpenRequests = async (employeeId) => {
  try {
    const first = await firstApprover(employeeId);
    const target = first.requesterRole === 'EMPLOYEE' && first.approverEmployeeId
      ? { stage: 'MANAGER', approverEmployeeId: first.approverEmployeeId }
      : { stage: 'HR', approverEmployeeId: null };
    const [leave, att] = await Promise.all([
      prisma.leaveRequest.updateMany({ where: { employeeId, status: 'PENDING', stage: 'MANAGER', NOT: { approverEmployeeId: target.approverEmployeeId } }, data: target }),
      prisma.attendanceRequest.updateMany({ where: { employeeId, status: 'PENDING', stage: 'MANAGER', NOT: { approverEmployeeId: target.approverEmployeeId } }, data: target }),
    ]);
    return { moved: leave.count + att.count, to: target };
  } catch (err) {
    logger.warn('Could not re-route open requests', { employeeId, error: err.message });
    return { moved: 0 };
  }
};

export const rerouteApprovalsOf = async (approverEmployeeId) => {
  const waiting = await Promise.all([
    prisma.leaveRequest.findMany({ where: { approverEmployeeId, status: 'PENDING', stage: 'MANAGER' }, select: { employeeId: true } }),
    prisma.attendanceRequest.findMany({ where: { approverEmployeeId, status: 'PENDING', stage: 'MANAGER' }, select: { employeeId: true } }),
  ]);
  const ids = [...new Set(waiting.flat().map((r) => r.employeeId))];
  let moved = 0;
  for (const id of ids) moved += (await rerouteOpenRequests(id)).moved;
  return moved;
};

// ---------------------------------------------------------------------------
// Reminders and escalation for requests waiting on a manager (settings: approvals.*)
// ---------------------------------------------------------------------------

const userOf = async (employeeId) => (await prisma.employee.findUnique({ where: { id: employeeId }, select: { userId: true } }))?.userId;
const sentBefore = async (key) => (await prisma.notification.count({ where: { meta: { path: ['alertKey'], equals: key } } })) > 0;

export const runApprovalReminders = async ({ reminderDays, escalateDays }) => {
  const now = Date.now();
  const remindBefore = new Date(now - reminderDays * 86400000);
  const escalateBefore = new Date(now - escalateDays * 86400000);
  const hrUsers = (await prisma.user.findMany({ where: { role: { in: ['ADMIN', 'HR'] }, isActive: true }, select: { id: true } })).map((u) => u.id);
  let reminded = 0;
  let escalated = 0;
  const kinds = [
    { model: prisma.leaveRequest, label: 'leave request', link: '/team/leave', hrLink: '/leave', when: (r) => r.startDate },
    { model: prisma.attendanceRequest, label: 'attendance correction', link: '/team/attendance?tab=requests', hrLink: '/attendance?tab=requests', when: (r) => r.date },
  ];
  for (const k of kinds) {
    const waiting = await k.model.findMany({
      where: { status: 'PENDING', stage: 'MANAGER', createdAt: { lte: remindBefore } },
      select: { id: true, createdAt: true, approverEmployeeId: true, employee: { select: { firstName: true, lastName: true, userId: true } }, ...(k.model === prisma.leaveRequest ? { startDate: true } : { date: true }) },
    });
    for (const r of waiting) {
      const who = `${r.employee.firstName} ${r.employee.lastName}`;
      if (r.createdAt <= escalateBefore) {
        await k.model.update({ where: { id: r.id }, data: { stage: 'HR', escalatedAt: new Date() } });
        const msg = `${who}'s ${k.label} waited ${escalateDays} days for their manager and now needs HR`;
        if (hrUsers.length) await prisma.notification.createMany({ data: hrUsers.map((userId) => ({ userId, type: k.label.startsWith('leave') ? 'LEAVE' : 'ATTENDANCE', link: k.hrLink, message: msg })) });
        const mgrUser = r.approverEmployeeId && await userOf(r.approverEmployeeId);
        if (mgrUser) await prisma.notification.create({ data: { userId: mgrUser, type: 'LEAVE', link: k.link, message: `${who}'s ${k.label} was passed to HR after ${escalateDays} days` } }).catch(() => {});
        escalated += 1;
        continue;
      }
      const key = `remind:${r.id}`;
      if (!r.approverEmployeeId || await sentBefore(key)) continue;
      const mgrUser = await userOf(r.approverEmployeeId);
      if (!mgrUser) continue;
      await prisma.notification.create({ data: { userId: mgrUser, type: 'LEAVE', link: k.link, meta: { alertKey: key }, message: `Reminder: ${who}'s ${k.label} is waiting for you (goes to HR after ${escalateDays} days)` } });
      reminded += 1;
    }
  }
  if (reminded || escalated) logger.info('Approval reminders', { reminded, escalated });
  return { reminded, escalated };
};
