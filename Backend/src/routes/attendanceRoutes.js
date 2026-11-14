// src/routes/attendanceRoutes.js
//   GET  /api/attendance/daily?date=YYYY-MM-DD&departmentId&search&status
//   GET  /api/attendance/monthly?month=YYYY-MM&departmentId&search
//   GET  /api/attendance/employee/:id?month=YYYY-MM    (own record allowed with attendance.view.own)
//   PUT  /api/attendance/correct   { employeeId, date, status, checkIn?, checkOut?, reason }
//   POST /api/attendance/revert    { employeeId, date, reason }  remove a correction, back to check-ins
//   POST /api/attendance/resync    recalculate stored days from check-ins (after changing rules)
//   GET  /api/attendance/export?month=YYYY-MM&departmentId&type=summary|daily
import express from 'express';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { can } from '../config/permissions.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertNotOwnRecord, assertNotAdminRecord } from '../utils/guards.js';
import { applyCorrection, assertMonthOpen } from '../services/attendanceCorrection.js';
import {
  dailyView, monthlyView, employeeMonthView, syncDay, resyncAll, loadRules, todayLocal,
  zonedToUtc, dayKey, STORED_STATUSES, WORKING,
} from '../services/attendanceEngine.js';

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const VIEW_STATUSES = ['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ABSENT', 'ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF', 'NOT_CHECKED_IN'];

const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };

const filtersFrom = (q) => {
  const f = {};
  if (q.departmentId) {
    if (!UUID.test(q.departmentId)) throw new ValidationError('Invalid departmentId', null, 'INVALID_FILTER');
    f.departmentId = q.departmentId;
  }
  if (q.search?.trim()) f.search = q.search.trim();
  if (q.status) {
    if (!VIEW_STATUSES.includes(q.status)) throw new ValidationError('Invalid status', null, 'INVALID_FILTER');
    f.status = q.status;
  }
  return f;
};

const validDate = (s) => YMD.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);


router.get('/daily', authenticate, requirePermission('attendance.view'), wrap(async (req, res) => {
  const rules = await loadRules();
  const date = req.query.date || todayLocal(rules);
  if (!validDate(date)) throw new ValidationError('date must be YYYY-MM-DD', null, 'INVALID_DATE');
  res.json({ status: 'success', data: await dailyView(date, filtersFrom(req.query)) });
}));

router.get('/monthly', authenticate, requirePermission('attendance.view'), wrap(async (req, res) => {
  const rules = await loadRules();
  const month = req.query.month || todayLocal(rules).slice(0, 7);
  if (!YM.test(month)) throw new ValidationError('month must be YYYY-MM', null, 'INVALID_MONTH');
  res.json({ status: 'success', data: await monthlyView(month, filtersFrom(req.query)) });
}));

router.get('/employee/:id', authenticate, requirePermission('attendance.view', 'attendance.view.own'), wrap(async (req, res) => {
  if (!can(req.user.role, 'attendance.view') && req.user.employee?.id !== req.params.id) {
    throw new AuthorizationError('You can only view your own attendance', null, 'ACCESS_DENIED');
  }
  const rules = await loadRules();
  const month = req.query.month || todayLocal(rules).slice(0, 7);
  if (!YM.test(month)) throw new ValidationError('month must be YYYY-MM', null, 'INVALID_MONTH');
  const data = await employeeMonthView(req.params.id, month);
  if (!data) throw new NotFoundError('Employee not found');
  res.json({ status: 'success', data });
}));

const hhmm = z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').optional());
const correctionSchema = z.object({
  employeeId: z.string().uuid('Choose an employee'),
  date: z.string().refine(validDate, 'Date must be YYYY-MM-DD'),
  status: z.enum(STORED_STATUSES, { errorMap: () => ({ message: 'Choose a status' }) }),
  checkIn: hhmm,
  checkOut: hhmm,
  reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(300),
});

router.put('/correct', authenticate, requirePermission('attendance.manage'), wrap(async (req, res) => {
  const parsed = correctionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const errors = parsed.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  const input = parsed.data;
  assertNotOwnRecord(req, input.employeeId, 'correct the attendance on');
  await assertNotAdminRecord(req, input.employeeId);
  const record = await applyCorrection(input, req);
  res.json({ status: 'success', message: 'Attendance corrected', data: { record } });
}));

router.post('/revert', authenticate, requirePermission('attendance.manage'), wrap(async (req, res) => {
  const { employeeId, date, reason } = req.body || {};
  if (!UUID.test(employeeId || '') || !validDate(date || '')) throw new ValidationError('employeeId and date are required', null, 'VALIDATION_FAILED');
  if (!reason || String(reason).trim().length < 3) throw new ValidationError('A reason is required', null, 'VALIDATION_FAILED');
  assertNotOwnRecord(req, employeeId, 'correct the attendance on');
  await assertNotAdminRecord(req, employeeId);
  await assertMonthOpen(date);
  const existing = await prisma.attendance.findUnique({ where: { employeeId_date: { employeeId, date: dayKey(date) } } });
  if (!existing || existing.source !== 'MANUAL') throw new ValidationError('There is no correction on that day', null, 'NO_CORRECTION');

  await prisma.attendance.delete({ where: { id: existing.id } });
  const record = await syncDay(employeeId, date); // back to what the check-ins say (or nothing)
  await createAuditLog(req.user.id, 'DELETE', 'attendance', existing.id,
    { date, status: existing.status, source: 'MANUAL', correctionReason: existing.correctionReason },
    { revertedTo: record?.status || 'no check-ins', reason: String(reason).trim() }, req);
  res.json({ status: 'success', message: 'Correction removed', data: { record } });
}));

router.post('/resync', authenticate, requirePermission('attendance.manage'), wrap(async (req, res) => {
  const fromYmd = req.body?.from;
  if (fromYmd && !validDate(fromYmd)) throw new ValidationError('from must be YYYY-MM-DD', null, 'INVALID_DATE');
  const days = await resyncAll({ fromYmd });
  await createAuditLog(req.user.id, 'UPDATE', 'attendance', null, null, { resync: true, from: fromYmd || 'all', days }, req);
  res.json({ status: 'success', message: `Recalculated ${days} employee-day(s) from check-ins. Corrections were kept.`, data: { days } });
}));

// ---- export ----

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows) => `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

router.get('/export', authenticate, requirePermission('attendance.view'), wrap(async (req, res) => {
  const rules = await loadRules();
  const month = req.query.month || todayLocal(rules).slice(0, 7);
  if (!YM.test(month)) throw new ValidationError('month must be YYYY-MM', null, 'INVALID_MONTH');
  const filters = filtersFrom(req.query);
  const fmtTime = (d) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: rules.timeZone, hour: '2-digit', minute: '2-digit' }).format(d) : '');
  let body;

  if (req.query.type === 'daily') {
    // One row per employee per day
    const view = await monthlyView(month, filters);
    const lines = [['Employee ID', 'Name', 'Department', 'Date', 'Status', 'Check-in', 'Check-out', 'Hours', 'Source', 'Note']];
    for (const r of view.rows) {
      const cal = await employeeMonthView(r.employee.id, month);
      for (const d of cal.days) {
        if (['NOT_EMPLOYED', 'UPCOMING'].includes(d.status)) continue;
        lines.push([r.employee.employeeId, `${r.employee.firstName} ${r.employee.lastName}`, r.employee.department?.name,
          d.date, d.status, fmtTime(d.checkIn), fmtTime(d.checkOut), d.hoursWorked, d.source,
          d.correctionReason || d.notes || d.leave || d.holiday]);
      }
    }
    body = csv(lines);
  } else {
    const view = await monthlyView(month, filters);
    const lines = [['Employee ID', 'Name', 'Department', 'Working days', 'Present', 'Late', 'Half day', 'Work from home',
      'Absent', 'On leave', 'Holidays', 'Weekly off', 'Days attended', 'Hours', 'Attendance %', 'Corrections', 'Missing check-outs']];
    for (const r of view.rows) {
      const c = r.counts;
      lines.push([r.employee.employeeId, `${r.employee.firstName} ${r.employee.lastName}`, r.employee.department?.name,
        r.workingDays, c.PRESENT, c.LATE, c.HALF_DAY, c.WORK_FROM_HOME, c.ABSENT, c.ON_LEAVE, c.HOLIDAY, c.WEEKLY_OFF,
        r.attendedDays, r.hoursWorked, r.attendancePercent, r.corrections, r.missingCheckOut]);
    }
    body = csv(lines);
  }

  await createAuditLog(req.user.id, 'READ', 'attendance', null, null, { export: req.query.type || 'summary', month }, req);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="attendance-${month}${req.query.type === 'daily' ? '-daily' : ''}.csv"`);
  res.send(body);
}));

export { WORKING };
export default router;
