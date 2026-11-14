// Regularization requests: an employee asks HR to fix a day (missing check-out, wrong time,
// missed check-in, worked from home). HR/Admin approve or reject; approving writes the
// attendance through the same path as a manual correction.
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError, AuthorizationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { getSettings } from './settingsStore.js';
import { loadRules, todayLocal, dayKey } from './attendanceEngine.js';
import { checkCorrection, applyCorrection } from './attendanceCorrection.js';
import { assertNotOwnRecord, assertNotAdminRecord } from '../utils/guards.js';
import { like } from '../utils/dbText.js';
import { PERMISSIONS } from '../config/permissions.js';
import logger from '../utils/logger.js';

export const REQUEST_TYPES = ['MISSING_CHECKOUT', 'MISSED_CHECKIN', 'WRONG_TIME', 'WORK_FROM_HOME', 'OTHER'];
const STATUSES = ['PRESENT', 'HALF_DAY', 'WORK_FROM_HOME'];
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (s, n) => { const d = dayKey(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const name = (e) => `${e.firstName} ${e.lastName}`;

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};
const hhmm = (label) => z.string({ required_error: `${label} is required` }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, `${label}: use HH:MM`);

const createSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the date').refine((v) => dayKey(v).toISOString().startsWith(v), 'Not a real date'),
  type: z.enum(REQUEST_TYPES, { errorMap: () => ({ message: 'Choose what needs fixing' }) }),
  requestedStatus: z.enum(STATUSES).default('PRESENT'),
  checkIn: hhmm('Check-in time'),
  checkOut: hhmm('Check-out time'),
  reason: z.string({ required_error: 'Explain what happened' }).trim().min(5, 'Explain what happened').max(500),
});

const include = {
  employee: { select: { id: true, employeeId: true, firstName: true, lastName: true, userId: true, department: { select: { name: true } } } },
  decidedBy: { select: { email: true, employee: { select: { firstName: true, lastName: true } } } },
};
const present = (r, current = null) => ({
  ...r,
  employeeName: name(r.employee),
  decidedByName: r.decidedBy ? (r.decidedBy.employee ? name(r.decidedBy.employee) : r.decidedBy.email) : null,
  decidedBy: undefined,
  current, // what the attendance record says today (for HR to compare)
});

// Notify everyone who can decide attendance requests, except the requester
const notifyDeciders = async (message, excludeUserId) => {
  try {
    const roles = PERMISSIONS['attendance.manage'];
    const users = await prisma.user.findMany({ where: { role: { in: roles }, isActive: true, id: { not: excludeUserId } }, select: { id: true } });
    if (users.length) await prisma.notification.createMany({ data: users.map((u) => ({ userId: u.id, message, type: 'ATTENDANCE', link: '/attendance?tab=requests' })) });
  } catch (err) { logger.warn('Could not notify about attendance request', { error: err.message }); }
};

export const createRequest = async (body, req) => {
  const employeeId = req.user.employee?.id;
  if (!employeeId) throw new ValidationError('Only employees with an employee record can request corrections', null, 'NO_EMPLOYEE');
  const input = parse(createSchema, body);
  const rules = await loadRules();
  const today = todayLocal(rules);
  const days = (await getSettings(['attendance.regularizationDays']))['attendance.regularizationDays'];
  if (input.date < addDays(today, -days)) throw new ValidationError(`Corrections can only be requested for the last ${days} days. Ask HR directly for older dates.`, null, 'TOO_OLD');
  // Same checks HR's correction will run (future date, locked payroll month, employment dates, times)
  await checkCorrection({ employeeId, date: input.date, status: input.requestedStatus, checkIn: input.checkIn, checkOut: input.checkOut });
  const open = await prisma.attendanceRequest.findFirst({ where: { employeeId, date: dayKey(input.date), status: 'PENDING' } });
  if (open) throw new ValidationError('You already have a pending request for that day. Cancel it first to send a new one.', null, 'DUPLICATE_REQUEST');

  const request = await prisma.attendanceRequest.create({
    data: { employeeId, date: dayKey(input.date), type: input.type, requestedStatus: input.requestedStatus, checkIn: input.checkIn, checkOut: input.checkOut, reason: input.reason },
    include,
  });
  await createAuditLog(req.user.id, 'CREATE', 'attendance_requests', request.id, null,
    { date: input.date, type: input.type, checkIn: input.checkIn, checkOut: input.checkOut, reason: input.reason }, req);
  await notifyDeciders(`${name(request.employee)} asked to correct attendance for ${input.date}`, req.user.id);
  return present(request);
};

export const myRequests = async (employeeId) => {
  const rows = await prisma.attendanceRequest.findMany({ where: { employeeId }, include, orderBy: [{ createdAt: 'desc' }], take: 100 });
  return rows.map((r) => present(r));
};

export const cancelRequest = async (id, req) => {
  const r = await prisma.attendanceRequest.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Request not found');
  if (r.employeeId !== req.user.employee?.id) throw new AuthorizationError('You can only cancel your own requests', null, 'ACCESS_DENIED');
  if (r.status !== 'PENDING') throw new ValidationError(`This request is already ${r.status.toLowerCase()}`, null, 'NOT_PENDING');
  const updated = await prisma.attendanceRequest.update({ where: { id }, data: { status: 'CANCELLED', decidedAt: new Date() }, include });
  await createAuditLog(req.user.id, 'UPDATE', 'attendance_requests', id, { status: 'PENDING' }, { status: 'CANCELLED' }, req);
  return present(updated);
};

export const listRequests = async ({ status = 'PENDING', departmentId, search, page = 1, limit = 50 }) => {
  const where = {
    ...(status && status !== 'ALL' && { status }),
    ...((departmentId || search) && {
      employee: {
        ...(departmentId && { departmentId }),
        ...(search && { OR: [{ firstName: like(search) }, { lastName: like(search) }, { employeeId: like(search) }] }),
      },
    }),
  };
  const [rows, total, pending] = await Promise.all([
    prisma.attendanceRequest.findMany({ where, include, orderBy: [{ status: 'asc' }, { date: 'desc' }], skip: (page - 1) * limit, take: limit }),
    prisma.attendanceRequest.count({ where }),
    prisma.attendanceRequest.count({ where: { status: 'PENDING' } }),
  ]);
  // Attach what the attendance currently says, so HR can compare before deciding
  const current = await prisma.attendance.findMany({
    where: { OR: rows.map((r) => ({ employeeId: r.employeeId, date: r.date })) },
    select: { employeeId: true, date: true, status: true, checkIn: true, checkOut: true, source: true, notes: true },
  });
  const byKey = new Map(current.map((c) => [`${c.employeeId}|${ymd(c.date)}`, c]));
  return {
    requests: rows.map((r) => present(r, byKey.get(`${r.employeeId}|${ymd(r.date)}`) || null)),
    pending,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
};

const decisionSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT'], { errorMap: () => ({ message: 'action must be APPROVE or REJECT' }) }),
  comment: z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), z.string().max(300).optional()),
});

export const decideRequest = async (id, body, req) => {
  const input = parse(decisionSchema, body);
  const r = await prisma.attendanceRequest.findUnique({ where: { id }, include });
  if (!r) throw new NotFoundError('Request not found');
  if (r.status !== 'PENDING') throw new ValidationError(`This request is already ${r.status.toLowerCase()}`, null, 'NOT_PENDING');
  assertNotOwnRecord(req, r.employeeId, 'decide an attendance request on');
  await assertNotAdminRecord(req, r.employeeId);
  if (input.action === 'REJECT' && (!input.comment || input.comment.length < 3)) {
    throw new ValidationError('Please give a reason for rejecting', null, 'COMMENT_REQUIRED');
  }
  const date = ymd(r.date);
  if (input.action === 'APPROVE') {
    await applyCorrection({
      employeeId: r.employeeId, date, status: r.requestedStatus, checkIn: r.checkIn, checkOut: r.checkOut,
      reason: `Employee request: ${r.reason}${input.comment ? ` (HR: ${input.comment})` : ''}`,
    }, req, { via: 'regularization' });
  }
  const updated = await prisma.attendanceRequest.update({
    where: { id },
    data: { status: input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED', decidedById: req.user.id, decidedAt: new Date(), decisionComment: input.comment || null },
    include,
  });
  await createAuditLog(req.user.id, input.action, 'attendance_requests', id, { status: 'PENDING' },
    { status: updated.status, date, employee: r.employee.employeeId, comment: input.comment || null }, req);
  if (r.employee.userId) {
    const verb = input.action === 'APPROVE' ? 'approved' : 'rejected';
    await prisma.notification.create({
      data: { userId: r.employee.userId, type: 'ATTENDANCE', link: '/user/time', message: `Your attendance correction for ${date} was ${verb}${input.comment ? `: ${input.comment}` : ''}` },
    }).catch(() => {});
  }
  return present(updated);
};

export const pendingCount = () => prisma.attendanceRequest.count({ where: { status: 'PENDING' } });
