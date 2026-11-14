// One place that writes a MANUAL attendance record, used by:
//   - HR/Admin corrections (PUT /api/attendance/correct)
//   - approved regularization requests from employees (attendanceRequestService.js)
// Every check lives here so both paths behave identically.
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { loadRules, todayLocal, zonedToUtc, dayKey } from './attendanceEngine.js';

// Corrections are refused for months whose payroll has been approved and locked
export const assertMonthOpen = async (ymd) => {
  const [y, m] = ymd.split('-').map(Number);
  const run = await prisma.payrollRun.findUnique({ where: { month_year: { month: m, year: y } }, select: { lockedAt: true } });
  if (run?.lockedAt) {
    throw new ValidationError(`Payroll for ${ymd.slice(0, 7)} is locked. Reopen the payroll month before changing attendance.`, null, 'MONTH_LOCKED');
  }
};

/**
 * Validate a correction without saving it (also used when an employee submits a request,
 * so problems show up straight away rather than when HR approves).
 * input: { employeeId, date, status, checkIn?, checkOut? }   times are HH:MM in company time
 */
export const checkCorrection = async (input) => {
  const rules = await loadRules();
  if (input.date > todayLocal(rules)) throw new ValidationError('Attendance cannot be set for a future date', null, 'FUTURE_DATE');
  await assertMonthOpen(input.date);

  const employee = await prisma.employee.findUnique({
    where: { id: input.employeeId }, select: { id: true, employeeId: true, hireDate: true, terminationDate: true, employmentStatus: true },
  });
  if (!employee) throw new NotFoundError('Employee not found');
  const day = dayKey(input.date);
  if (day < dayKey(employee.hireDate.toISOString().slice(0, 10)) || (employee.terminationDate && day > employee.terminationDate)) {
    throw new ValidationError('The employee was not employed on that date', null, 'NOT_EMPLOYED');
  }
  if (input.status === 'ABSENT' && (input.checkIn || input.checkOut)) {
    throw new ValidationError('Leave check-in and check-out empty for an absent day', null, 'TIMES_FOR_ABSENT');
  }
  if (input.checkOut && !input.checkIn) throw new ValidationError('Enter a check-in time with the check-out time', null, 'CHECKOUT_WITHOUT_CHECKIN');
  const checkIn = input.checkIn ? zonedToUtc(input.date, input.checkIn, rules.timeZone) : null;
  const checkOut = input.checkOut ? zonedToUtc(input.date, input.checkOut, rules.timeZone) : null;
  if (checkIn && checkOut && checkOut <= checkIn) throw new ValidationError('Check-out must be after check-in', null, 'INVALID_TIMES');
  return { employee, day, checkIn, checkOut };
};

// Save the correction as a MANUAL record and write the audit entry
export const applyCorrection = async (input, req, { via = 'correction' } = {}) => {
  const { employee, day, checkIn, checkOut } = await checkCorrection(input);
  const hoursWorked = checkIn && checkOut ? Math.round(((checkOut - checkIn) / 3600000) * 100) / 100 : null;

  const existing = await prisma.attendance.findUnique({ where: { employeeId_date: { employeeId: employee.id, date: day } } });
  const data = {
    status: input.status, checkIn, checkOut, hoursWorked, notes: null,
    source: 'MANUAL', correctionReason: input.reason, correctedById: req.user.id, correctedAt: new Date(),
  };
  const record = await prisma.attendance.upsert({
    where: { employeeId_date: { employeeId: employee.id, date: day } },
    update: data,
    create: { employeeId: employee.id, date: day, ...data },
  });
  await createAuditLog(req.user.id, existing ? 'UPDATE' : 'CREATE', 'attendance', record.id,
    existing && { date: input.date, status: existing.status, checkIn: existing.checkIn, checkOut: existing.checkOut, source: existing.source },
    { employee: employee.employeeId, date: input.date, status: input.status, checkIn: input.checkIn, checkOut: input.checkOut, reason: input.reason, via }, req);
  return record;
};
