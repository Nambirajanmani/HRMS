// src/services/attendanceEngine.js
//
// Turns check-ins into daily attendance and builds daily / monthly views.
//
// Stored rows (attendance table):
//   AUTO   one per employee per day with check-ins; recalculated from time entries by syncDay()
//   MANUAL an Admin correction with a reason; never overwritten by syncDay()
// Derived when viewing (not stored): ABSENT, ON_LEAVE, HOLIDAY, WEEKLY_OFF, NOT_CHECKED_IN (today),
// so reports always match the raw data without a nightly job.
//
// Dates: an attendance "day" is a calendar date in the company time zone (Settings > Company),
// stored as UTC midnight of that date (same convention as holidays).
import prisma from '../config/prisma.js';
import { getSettings } from './settingsStore.js';
import { like } from '../utils/dbText.js';

export const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
export const STORED_STATUSES = ['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'WORK_FROM_HOME'];

// ---------------------------------------------------------------------------
// Time zone helpers (Intl only, no extra libraries)
// ---------------------------------------------------------------------------

const partsIn = (date, timeZone) => {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(fmt.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
};

/** 'YYYY-MM-DD' of an instant in the company time zone */
export const localDate = (date, timeZone) => {
  const p = partsIn(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};

/** minutes since local midnight */
export const localMinutes = (date, timeZone) => {
  const p = partsIn(date, timeZone);
  return p.hour * 60 + p.minute + p.second / 60;
};

/** UTC instant for a local wall-clock time on a local date */
export const zonedToUtc = (ymd, hhmm, timeZone) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // offset of the zone at that moment = what the zone shows minus true UTC
  const p = partsIn(new Date(guess), timeZone);
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(guess - (shown - guess));
};

export const dayKey = (ymd) => new Date(`${ymd}T00:00:00.000Z`); // stored date value
const keyOf = (date) => date.toISOString().slice(0, 10);
const addDays = (ymd, n) => keyOf(new Date(dayKey(ymd).getTime() + n * 86400000));

export const loadRules = async () => {
  const s = await getSettings([
    'company.timezone', 'attendance.workStart', 'attendance.workEnd', 'attendance.lateAfterMinutes',
    'attendance.halfDayBelowHours', 'attendance.absentBelowHours', 'attendance.weeklyOffDays',
  ]);
  const [sh, sm] = s['attendance.workStart'].split(':').map(Number);
  return {
    timeZone: s['company.timezone'],
    workStart: s['attendance.workStart'],
    workEnd: s['attendance.workEnd'],
    lateAfterMinute: sh * 60 + sm + s['attendance.lateAfterMinutes'],
    halfDayBelowHours: s['attendance.halfDayBelowHours'],
    absentBelowHours: s['attendance.absentBelowHours'],
    weeklyOff: new Set(s['attendance.weeklyOffDays']),
  };
};

export const todayLocal = (rules) => localDate(new Date(), rules.timeZone);

// ---------------------------------------------------------------------------
// Status from check-ins
// ---------------------------------------------------------------------------

/**
 * entries: time entries of one day. Hours = sum of closed intervals.
 * An open entry (no check-out) on a past day = "missing check-out".
 */
export const summarizeEntries = (entries, rules, isToday) => {
  const sorted = [...entries].sort((a, b) => a.checkIn - b.checkIn);
  const firstIn = sorted[0].checkIn;
  // A check-out on a later day, or a session over 16 hours, is a forgotten check-out, not a shift
  const MAX_SESSION_MS = 16 * 3600000;
  const valid = (e) => e.checkOut
    && e.checkOut - e.checkIn <= MAX_SESSION_MS
    && localDate(e.checkOut, rules.timeZone) === localDate(e.checkIn, rules.timeZone);
  const closed = sorted.filter(valid);
  const lastOut = closed.length ? closed.reduce((m, e) => (e.checkOut > m ? e.checkOut : m), closed[0].checkOut) : null;
  const open = sorted.some((e) => !valid(e));
  const hours = closed.reduce((h, e) => h + (e.checkOut - e.checkIn) / 3600000, 0);
  const late = localMinutes(firstIn, rules.timeZone) > rules.lateAfterMinute;

  let status;
  if (open && isToday) status = late ? 'LATE' : 'PRESENT';           // still at work: judge by arrival
  else if (!closed.length) status = late ? 'LATE' : 'PRESENT';       // never checked out: arrival only, flagged
  else if (hours < rules.absentBelowHours) status = 'ABSENT';
  else if (hours < rules.halfDayBelowHours) status = 'HALF_DAY';
  else status = late ? 'LATE' : 'PRESENT';

  return {
    checkIn: firstIn,
    checkOut: open ? null : lastOut,
    hoursWorked: Math.round(hours * 100) / 100,
    status,
    missingCheckOut: open && !isToday,
  };
};

/** Recalculate one employee-day from time entries (no-op for Admin corrections). */
export const syncDay = async (employeeId, ymd, rules = null) => {
  const r = rules || await loadRules();
  const date = dayKey(ymd);
  const existing = await prisma.attendance.findUnique({ where: { employeeId_date: { employeeId, date } } });
  if (existing?.source === 'MANUAL') return existing;

  const from = zonedToUtc(ymd, '00:00', r.timeZone);
  const to = zonedToUtc(addDays(ymd, 1), '00:00', r.timeZone);
  const entries = await prisma.timeEntry.findMany({ where: { employeeId, checkIn: { gte: from, lt: to } } });

  if (!entries.length) {
    if (existing) await prisma.attendance.delete({ where: { id: existing.id } });
    return null;
  }
  const s = summarizeEntries(entries, r, ymd === todayLocal(r));
  const data = {
    checkIn: s.checkIn, checkOut: s.checkOut, hoursWorked: s.hoursWorked, status: s.status,
    notes: s.missingCheckOut ? 'No check-out recorded' : null, source: 'AUTO',
  };
  return prisma.attendance.upsert({
    where: { employeeId_date: { employeeId, date } },
    update: data,
    create: { employeeId, date, ...data },
  });
};

/** Recalculate every day that has time entries (used once to backfill, and after rule changes). */
export const resyncAll = async ({ fromYmd } = {}) => {
  const rules = await loadRules();
  const entries = await prisma.timeEntry.findMany({
    where: fromYmd ? { checkIn: { gte: zonedToUtc(fromYmd, '00:00', rules.timeZone) } } : {},
    select: { employeeId: true, checkIn: true },
  });
  const pairs = new Set(entries.map((e) => `${e.employeeId}|${localDate(e.checkIn, rules.timeZone)}`));
  for (const p of pairs) {
    const [employeeId, ymd] = p.split('|');
    await syncDay(employeeId, ymd, rules);
  }
  return pairs.size;
};

// ---------------------------------------------------------------------------
// Calendar context: holidays, weekly offs, approved leave
// ---------------------------------------------------------------------------

const loadContext = async (fromYmd, toYmd, employeeIds) => {
  const from = dayKey(fromYmd);
  const to = dayKey(toYmd);
  const [holidays, leaves] = await Promise.all([
    prisma.holiday.findMany({ where: { date: { gte: from, lte: to }, isOptional: false }, select: { date: true, name: true } }),
    prisma.leaveRequest.findMany({
      where: { status: 'APPROVED', employeeId: { in: employeeIds }, startDate: { lte: new Date(to.getTime() + 86399999) }, endDate: { gte: from } },
      select: { employeeId: true, startDate: true, endDate: true, policy: { select: { name: true } } },
    }),
  ]);
  const holidayByDay = new Map(holidays.map((h) => [keyOf(h.date), h.name]));
  // leave dates are stored as instants; compare by calendar date (UTC date part)
  const leaveOn = (employeeId, ymd) => leaves.find((l) => l.employeeId === employeeId && keyOf(l.startDate) <= ymd && keyOf(l.endDate) >= ymd);
  return { holidayByDay, leaveOn };
};

const employedOn = (e, ymd) => keyOf(e.hireDate) <= ymd && (!e.terminationDate || keyOf(e.terminationDate) >= ymd);

/**
 * Final status for an employee on a day.
 * Stored record wins; otherwise leave > holiday > weekly off > (today: not yet) > absent.
 */
const resolveDay = (employee, ymd, record, ctx, rules, today) => {
  if (record) return { status: record.status, record };
  const leave = ctx.leaveOn(employee.id, ymd);
  if (leave) return { status: 'ON_LEAVE', leave: leave.policy?.name };
  const holiday = ctx.holidayByDay.get(ymd);
  if (holiday) return { status: 'HOLIDAY', holiday };
  if (rules.weeklyOff.has(dayKey(ymd).getUTCDay())) return { status: 'WEEKLY_OFF' };
  if (ymd > today) return { status: 'UPCOMING' };
  if (ymd === today) return { status: 'NOT_CHECKED_IN' };
  return { status: 'ABSENT' };
};

const employeeWhere = ({ departmentId, employeeId, employeeIds, search }) => ({
  ...(departmentId && { departmentId }),
  ...(employeeId && { id: employeeId }),
  ...(employeeIds && { id: { in: employeeIds } }), // team views
  // current employees, plus people who exited (shown only for days they were employed)
  employmentStatus: { in: [...WORKING, 'TERMINATED'] },
  ...(search && {
    OR: [
      { firstName: like(search) }, { lastName: like(search) },
      { employeeId: like(search) }, { email: like(search) },
    ],
  }),
});

const employeeSelect = {
  id: true, employeeId: true, firstName: true, lastName: true, hireDate: true, terminationDate: true,
  employmentStatus: true, department: { select: { id: true, name: true } }, position: { select: { title: true } },
};

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export const SUMMARY_KEYS = ['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ABSENT', 'ON_LEAVE', 'NOT_CHECKED_IN'];

export const dailyView = async (ymd, filters = {}) => {
  const rules = await loadRules();
  const today = todayLocal(rules);
  const employees = (await prisma.employee.findMany({
    where: employeeWhere(filters), select: employeeSelect, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  })).filter((e) => employedOn(e, ymd));

  const ids = employees.map((e) => e.id);
  const [records, ctx] = await Promise.all([
    prisma.attendance.findMany({ where: { date: dayKey(ymd), employeeId: { in: ids } } }),
    loadContext(ymd, ymd, ids),
  ]);
  const recordBy = new Map(records.map((r) => [r.employeeId, r]));

  let rows = employees.map((e) => {
    const resolved = resolveDay(e, ymd, recordBy.get(e.id), ctx, rules, today);
    const rec = resolved.record;
    return {
      employee: e,
      date: ymd,
      status: resolved.status,
      checkIn: rec?.checkIn || null,
      checkOut: rec?.checkOut || null,
      hoursWorked: rec?.hoursWorked ?? null,
      source: rec?.source || null,
      notes: rec?.notes || null,
      correctionReason: rec?.correctionReason || null,
      leave: resolved.leave || null,
      holiday: resolved.holiday || null,
    };
  });

  const summary = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, 0]));
  rows.forEach((r) => { if (r.status in summary) summary[r.status] += 1; });
  summary.total = rows.length;

  if (filters.status) rows = rows.filter((r) => r.status === filters.status);
  const dayType = ctx.holidayByDay.get(ymd) ? 'HOLIDAY' : rules.weeklyOff.has(dayKey(ymd).getUTCDay()) ? 'WEEKLY_OFF' : 'WORKING';

  return {
    date: ymd, dayType, holiday: ctx.holidayByDay.get(ymd) || null, summary, rows,
    rules: { workStart: rules.workStart, workEnd: rules.workEnd, timeZone: rules.timeZone },
  };
};

const monthBounds = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  const first = `${ym}-01`;
  const last = keyOf(new Date(Date.UTC(y, m, 0)));
  return { first, last };
};

export const monthlyView = async (ym, filters = {}) => {
  const { first, last } = monthBounds(ym);
  return { month: ym, ...(await rangeView(first, last, filters)) };
};

// Any date range (team reports, dashboard trend). Also returns a per-day roll-up in `trend`.
export const rangeView = async (first, last, filters = {}) => {
  const rules = await loadRules();
  const today = todayLocal(rules);
  const employees = (await prisma.employee.findMany({
    where: employeeWhere(filters), select: employeeSelect, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  })).filter((e) => keyOf(e.hireDate) <= last && (!e.terminationDate || keyOf(e.terminationDate) >= first));

  const ids = employees.map((e) => e.id);
  const [records, ctx] = await Promise.all([
    prisma.attendance.findMany({ where: { employeeId: { in: ids }, date: { gte: dayKey(first), lte: dayKey(last) } } }),
    loadContext(first, last, ids),
  ]);
  const recordBy = new Map(records.map((r) => [`${r.employeeId}|${keyOf(r.date)}`, r]));

  const days = [];
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  const trendBy = new Map(days.map((d) => [d, { date: d, attended: 0, late: 0, absent: 0, onLeave: 0, expected: 0 }]));

  const rows = employees.map((e) => {
    const counts = { PRESENT: 0, LATE: 0, HALF_DAY: 0, WORK_FROM_HOME: 0, ABSENT: 0, ON_LEAVE: 0, HOLIDAY: 0, WEEKLY_OFF: 0 };
    let workingDays = 0;
    let hours = 0;
    let corrections = 0;
    let missingCheckOut = 0;
    for (const d of days) {
      if (!employedOn(e, d) || d > today) continue;
      const rec = recordBy.get(`${e.id}|${d}`);
      const { status } = resolveDay(e, d, rec, ctx, rules, today);
      if (status === 'NOT_CHECKED_IN' || status === 'UPCOMING') continue;
      if (status in counts) counts[status] += 1;
      if (!['HOLIDAY', 'WEEKLY_OFF'].includes(status)) {
        workingDays += 1;
        const t = trendBy.get(d);
        t.expected += 1;
        if (['PRESENT', 'LATE', 'WORK_FROM_HOME', 'HALF_DAY'].includes(status)) t.attended += 1;
        if (status === 'LATE') t.late += 1;
        if (status === 'ABSENT') t.absent += 1;
        if (status === 'ON_LEAVE') t.onLeave += 1;
      }
      hours += rec?.hoursWorked || 0;
      if (rec?.source === 'MANUAL') corrections += 1;
      if (rec?.notes === 'No check-out recorded') missingCheckOut += 1;
    }
    // Paid days: present + late + WFH count 1, half day 0.5; approved leave is paid (unpaid leave handled in payroll)
    const attendedDays = counts.PRESENT + counts.LATE + counts.WORK_FROM_HOME + counts.HALF_DAY * 0.5;
    return {
      employee: e, counts, workingDays, attendedDays, hoursWorked: Math.round(hours * 10) / 10,
      attendancePercent: workingDays ? Math.round(((attendedDays + counts.ON_LEAVE) / workingDays) * 1000) / 10 : null,
      corrections, missingCheckOut,
    };
  });

  // Department roll-up
  const byDept = new Map();
  for (const r of rows) {
    const key = r.employee.department?.name || 'No department';
    const agg = byDept.get(key) || { department: key, employees: 0, workingDays: 0, attendedDays: 0, absent: 0, late: 0, onLeave: 0 };
    agg.employees += 1;
    agg.workingDays += r.workingDays;
    agg.attendedDays += r.attendedDays;
    agg.absent += r.counts.ABSENT;
    agg.late += r.counts.LATE;
    agg.onLeave += r.counts.ON_LEAVE;
    byDept.set(key, agg);
  }
  const departments = [...byDept.values()].map((d) => ({
    ...d, attendancePercent: d.workingDays ? Math.round(((d.attendedDays + d.onLeave) / d.workingDays) * 1000) / 10 : null,
  }));

  const trend = [...trendBy.values()].filter((t) => t.expected > 0);
  return { first, last, asOf: today < last ? today : last, timeZone: rules.timeZone, rows, departments, trend };
};

export const employeeMonthView = async (employeeId, ym) => {
  const rules = await loadRules();
  const today = todayLocal(rules);
  const { first, last } = monthBounds(ym);
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: employeeSelect });
  if (!employee) return null;
  const [records, ctx] = await Promise.all([
    prisma.attendance.findMany({ where: { employeeId, date: { gte: dayKey(first), lte: dayKey(last) } } }),
    loadContext(first, last, [employeeId]),
  ]);
  const recordBy = new Map(records.map((r) => [keyOf(r.date), r]));
  const days = [];
  for (let d = first; d <= last; d = addDays(d, 1)) {
    if (!employedOn(employee, d)) { days.push({ date: d, status: 'NOT_EMPLOYED' }); continue; }
    const rec = recordBy.get(d);
    const resolved = resolveDay(employee, d, rec, ctx, rules, today);
    days.push({
      date: d, status: resolved.status, checkIn: rec?.checkIn || null, checkOut: rec?.checkOut || null,
      hoursWorked: rec?.hoursWorked ?? null, source: rec?.source || null, notes: rec?.notes || null,
      correctionReason: rec?.correctionReason || null, leave: resolved.leave || null, holiday: resolved.holiday || null,
    });
  }
  return { employee, month: ym, days };
};
