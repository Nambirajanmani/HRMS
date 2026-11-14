// HR dashboard blocks: headcount breakdown, joiners / leavers this month, attendance today,
// upcoming events (birthdays, work anniversaries, probation ends, holidays), profile and
// document gaps. Every number comes from live records.
import prisma from '../config/prisma.js';
import { WORKING } from './attendanceEngine.js';

const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (s, n) => { const d = dayKey(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const name = (e) => `${e.firstName} ${e.lastName}`;

// Fields an HR record should have filled in (label shown when missing)
export const PROFILE_FIELDS = [
  ['phone', 'phone'], ['dateOfBirth', 'date of birth'], ['address', 'address'], ['departmentId', 'department'],
  ['positionId', 'designation'], ['emergencyContactName', 'emergency contact'], ['emergencyContactPhone', 'emergency phone'],
];

// Next occurrence of a month/day on or after `today` within `days` (handles 29 Feb in non-leap years)
const nextOccurrence = (date, today, days) => {
  const d = new Date(date);
  const [ty] = today.split('-').map(Number);
  for (const y of [ty, ty + 1]) {
    let m = d.getUTCMonth();
    let dd = d.getUTCDate();
    if (m === 1 && dd === 29 && new Date(Date.UTC(y, 1, 29)).getUTCMonth() !== 1) dd = 28;
    const occ = ymd(new Date(Date.UTC(y, m, dd)));
    if (occ >= today && occ <= addDays(today, days)) return occ;
    m = 0;
  }
  return null;
};

export const hrInsights = async ({ today, todayView, monthStart }) => {
  const monthEnd = addDays(`${ymd(new Date(Date.UTC(Number(monthStart.slice(0, 4)), Number(monthStart.slice(5, 7)), 1)))}`, -1);
  const soon = addDays(today, 30);
  const [working, leavingPlanned, exitedThisMonth, holidays, docsByEmployee] = await Promise.all([
    prisma.employee.findMany({
      where: { employmentStatus: { in: WORKING } },
      select: {
        id: true, employeeId: true, firstName: true, lastName: true, employmentStatus: true, hireDate: true, dateOfBirth: true,
        probationEndDate: true, phone: true, address: true, departmentId: true, positionId: true,
        emergencyContactName: true, emergencyContactPhone: true, department: { select: { name: true } },
      },
    }),
    prisma.employee.findMany({
      where: { employmentStatus: { in: WORKING }, plannedExitDate: { gte: dayKey(monthStart), lte: dayKey(monthEnd) } },
      select: { id: true, employeeId: true, firstName: true, lastName: true, plannedExitDate: true, department: { select: { name: true } } },
      orderBy: { plannedExitDate: 'asc' },
    }),
    prisma.employee.findMany({
      where: { terminationDate: { gte: dayKey(monthStart), lte: dayKey(monthEnd) } },
      select: { id: true, employeeId: true, firstName: true, lastName: true, terminationDate: true, department: { select: { name: true } } },
    }),
    prisma.holiday.findMany({ where: { date: { gte: dayKey(today), lte: dayKey(soon) } }, orderBy: { date: 'asc' }, select: { name: true, date: true } }),
    prisma.document.groupBy({ by: ['employeeId'], _count: { _all: true } }),
  ]);
  const joiners = working.filter((e) => ymd(e.hireDate) >= monthStart && ymd(e.hireDate) <= monthEnd);
  const s = todayView.summary;

  // Upcoming events in the next 30 days
  const events = [];
  for (const e of working) {
    const who = { id: e.id, name: name(e), department: e.department?.name || null };
    if (e.dateOfBirth) {
      const on = nextOccurrence(e.dateOfBirth, today, 30);
      if (on) events.push({ type: 'BIRTHDAY', date: on, ...who });
    }
    const anniversary = nextOccurrence(e.hireDate, today, 30);
    if (anniversary) {
      const years = Number(anniversary.slice(0, 4)) - e.hireDate.getUTCFullYear();
      if (years >= 1) events.push({ type: 'ANNIVERSARY', date: anniversary, years, ...who });
    }
    if (e.employmentStatus === 'PROBATION' && e.probationEndDate && ymd(e.probationEndDate) <= soon) {
      events.push({ type: 'PROBATION_END', date: ymd(e.probationEndDate), overdue: ymd(e.probationEndDate) < today, ...who });
    }
  }
  for (const h of holidays) events.push({ type: 'HOLIDAY', date: ymd(h.date), name: h.name });
  events.sort((a, b) => a.date.localeCompare(b.date) || String(a.type).localeCompare(String(b.type)));

  // Gaps: incomplete profiles and employees with no documents at all
  const hasDocs = new Set(docsByEmployee.map((d) => d.employeeId));
  const incomplete = working
    .map((e) => ({ id: e.id, name: name(e), employeeId: e.employeeId, missing: PROFILE_FIELDS.filter(([k]) => !e[k]).map(([, label]) => label) }))
    .filter((e) => e.missing.length);
  const noDocuments = working.filter((e) => !hasDocs.has(e.id)).map((e) => ({ id: e.id, name: name(e), employeeId: e.employeeId }));

  return {
    headcount: {
      total: working.length,
      active: working.filter((e) => e.employmentStatus === 'ACTIVE').length,
      probation: working.filter((e) => e.employmentStatus === 'PROBATION').length,
      onLeaveToday: s.ON_LEAVE,
    },
    thisMonth: {
      joiners: joiners.map((e) => ({ id: e.id, name: name(e), date: ymd(e.hireDate), department: e.department?.name || null })),
      leaving: [
        ...leavingPlanned.map((e) => ({ id: e.id, name: name(e), date: ymd(e.plannedExitDate), department: e.department?.name || null, status: 'serving notice' })),
        ...exitedThisMonth.map((e) => ({ id: e.id, name: name(e), date: ymd(e.terminationDate), department: e.department?.name || null, status: 'left' })),
      ].sort((a, b) => a.date.localeCompare(b.date)),
    },
    attendanceToday: {
      dayType: todayView.dayType,
      present: s.PRESENT + s.WORK_FROM_HOME, late: s.LATE, halfDay: s.HALF_DAY, absent: s.ABSENT,
      onLeave: s.ON_LEAVE, notCheckedIn: s.NOT_CHECKED_IN, expected: s.total,
    },
    upcoming: events.slice(0, 25),
    gaps: { incompleteProfiles: incomplete.length, incomplete: incomplete.slice(0, 10), noDocuments: noDocuments.length, noDocumentsList: noDocuments.slice(0, 10) },
  };
};
