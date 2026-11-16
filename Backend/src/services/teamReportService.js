// Manager portal, Phase 5: the team dashboard and the four team reports
// (attendance, leave, approvals with turnaround, availability). Everything is limited to the
// caller's team (src/utils/team.js); nothing here returns salary, bank or document data.
import prisma from '../config/prisma.js';
import { ValidationError } from '../utils/errors.js';
import { myTeamIds } from '../utils/team.js';
import { loadRules, todayLocal, dailyView, rangeView } from './attendanceEngine.js';

const DAY = 86400000;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const addDays = (s, n) => ymd(new Date(dayKey(s).getTime() + n * DAY));
const name = (e) => (e ? `${e.firstName} ${e.lastName}` : null);
const hoursBetween = (a, b) => Math.round(((new Date(b) - new Date(a)) / 3600000) * 10) / 10;
const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && dayKey(v).toISOString().startsWith(v);
const personSelect = { id: true, employeeId: true, firstName: true, lastName: true, position: { select: { title: true } } };

// Default range: this month so far. At most a year.
export const resolveRange = async ({ from, to } = {}) => {
  const t = todayLocal(await loadRules());
  const f = from || `${t.slice(0, 7)}-01`;
  const l = to || t;
  if (!isDay(f) || !isDay(l)) throw new ValidationError('Dates must be YYYY-MM-DD', null, 'INVALID_DATE');
  if (l < f) throw new ValidationError('The end date must be on or after the start date', null, 'INVALID_RANGE');
  if ((dayKey(l) - dayKey(f)) / DAY > 366) throw new ValidationError('Choose a range of one year or less', null, 'RANGE_TOO_LONG');
  return { from: f, to: l, today: t };
};

// Next occurrence (within `days` from today) of a yearly date such as a birthday
const nextYearly = (date, today, days) => {
  if (!date) return null;
  const md = ymd(date).slice(5);
  for (const y of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]) {
    let candidate = `${y}-${md}`;
    if (md === '02-29' && !isDay(candidate)) candidate = `${y}-02-28`;
    if (candidate >= today && candidate <= addDays(today, days)) return candidate;
  }
  return null;
};

export const teamDashboard = async (req) => {
  const me = req.user.employee?.id || null;
  const ids = await myTeamIds(req);
  const t = todayLocal(await loadRules());
  const in14 = addDays(t, 14);
  const [today, leavePending, cancellations, attendancePending, upcoming, people, trendView] = await Promise.all([
    dailyView(t, { employeeIds: ids }),
    me ? prisma.leaveRequest.count({ where: { approverEmployeeId: me, status: 'PENDING', stage: 'MANAGER' } }) : 0,
    prisma.leaveRequest.count({ where: { employeeId: { in: ids }, status: 'APPROVED', cancelRequestedAt: { not: null } } }),
    me ? prisma.attendanceRequest.count({ where: { approverEmployeeId: me, status: 'PENDING', stage: 'MANAGER' } }) : 0,
    prisma.leaveRequest.findMany({
      where: { employeeId: { in: ids }, status: { in: ['APPROVED', 'PENDING'] }, startDate: { lte: dayKey(in14) }, endDate: { gte: dayKey(t) } },
      select: { id: true, startDate: true, endDate: true, days: true, status: true, employee: { select: personSelect }, policy: { select: { name: true } } },
      orderBy: { startDate: 'asc' }, take: 50,
    }),
    prisma.employee.findMany({ where: { id: { in: ids } }, select: { ...personSelect, dateOfBirth: true, hireDate: true, probationEndDate: true, employmentStatus: true } }),
    rangeView(`${t.slice(0, 7)}-01`, t, { employeeIds: ids }),
  ]);

  const events = [];
  for (const p of people) {
    const bday = nextYearly(p.dateOfBirth, t, 30);
    if (bday) events.push({ type: 'BIRTHDAY', date: bday, employeeId: p.id, name: name(p) });
    const anniv = nextYearly(p.hireDate, t, 30);
    const years = anniv ? Number(anniv.slice(0, 4)) - Number(ymd(p.hireDate).slice(0, 4)) : 0;
    if (anniv && years >= 1) events.push({ type: 'ANNIVERSARY', date: anniv, years, employeeId: p.id, name: name(p) });
    if (p.employmentStatus === 'PROBATION' && p.probationEndDate && ymd(p.probationEndDate) <= addDays(t, 30)) {
      events.push({ type: 'PROBATION_END', date: ymd(p.probationEndDate), overdue: ymd(p.probationEndDate) < t, employeeId: p.id, name: name(p) });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date));

  const trend = trendView.trend.map((d) => ({
    ...d, percent: d.expected ? Math.round(((d.attended + d.onLeave) / d.expected) * 1000) / 10 : null,
  }));
  const s = today.summary;
  return {
    date: t,
    dayType: today.dayType,
    teamSize: ids.length,
    today: {
      present: s.PRESENT + s.WORK_FROM_HOME + s.HALF_DAY, late: s.LATE, absent: s.ABSENT, onLeave: s.ON_LEAVE,
      notCheckedIn: s.NOT_CHECKED_IN, workFromHome: s.WORK_FROM_HOME, halfDay: s.HALF_DAY,
    },
    pending: { leave: leavePending, cancellations, attendance: attendancePending, total: leavePending + cancellations + attendancePending },
    upcomingLeave: upcoming.map((l) => ({ id: l.id, name: name(l.employee), employeeId: l.employee.id, policy: l.policy.name, from: ymd(l.startDate), to: ymd(l.endDate), days: l.days, status: l.status })),
    events,
    trend,
    monthToDate: {
      percent: (() => {
        const tot = trend.reduce((a, d) => ({ e: a.e + d.expected, x: a.x + d.attended + d.onLeave }), { e: 0, x: 0 });
        return tot.e ? Math.round((tot.x / tot.e) * 1000) / 10 : null;
      })(),
      late: trend.reduce((a, d) => a + d.late, 0),
      absent: trend.reduce((a, d) => a + d.absent, 0),
    },
  };
};

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const attendanceReport = async (req, range) => {
  const view = await rangeView(range.from, range.to, { employeeIds: await myTeamIds(req, { includeExited: true }) });
  return {
    ...range,
    rows: view.rows.map((r) => ({
      employeeId: r.employee.id, code: r.employee.employeeId, name: name(r.employee), title: r.employee.position?.title || null,
      workingDays: r.workingDays, present: r.counts.PRESENT, late: r.counts.LATE, halfDay: r.counts.HALF_DAY,
      workFromHome: r.counts.WORK_FROM_HOME, absent: r.counts.ABSENT, onLeave: r.counts.ON_LEAVE,
      hours: r.hoursWorked, attendancePercent: r.attendancePercent, missingCheckOut: r.missingCheckOut,
    })),
    trend: view.trend,
  };
};

// Approved leave overlapping the range (days counted inside the range by the request's own day count
// pro-rated to calendar overlap), plus balances for the year the range ends in
export const leaveReport = async (req, range) => {
  const ids = await myTeamIds(req, { includeExited: true });
  const year = Number(range.to.slice(0, 4));
  const [people, leaves, balances] = await Promise.all([
    prisma.employee.findMany({ where: { id: { in: ids } }, select: personSelect, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] }),
    prisma.leaveRequest.findMany({
      where: { employeeId: { in: ids }, status: 'APPROVED', startDate: { lte: dayKey(range.to) }, endDate: { gte: dayKey(range.from) } },
      select: { employeeId: true, startDate: true, endDate: true, days: true, policy: { select: { id: true, name: true } } },
    }),
    prisma.leaveBalance.findMany({ where: { employeeId: { in: ids }, year }, select: { employeeId: true, allocated: true, carryForward: true, used: true, remaining: true, policy: { select: { id: true, name: true } } } }),
  ]);
  const types = new Map();
  const taken = new Map(); // `${employeeId}|${policyId}` -> days
  for (const l of leaves) {
    types.set(l.policy.id, l.policy.name);
    const s = ymd(l.startDate) < range.from ? range.from : ymd(l.startDate);
    const e = ymd(l.endDate) > range.to ? range.to : ymd(l.endDate);
    const span = (dayKey(ymd(l.endDate)) - dayKey(ymd(l.startDate))) / DAY + 1;
    const inside = (dayKey(e) - dayKey(s)) / DAY + 1;
    const days = span === inside ? l.days : Math.round((l.days * inside / span) * 2) / 2;
    const k = `${l.employeeId}|${l.policy.id}`;
    taken.set(k, (taken.get(k) || 0) + days);
  }
  for (const b of balances) types.set(b.policy.id, b.policy.name);
  const typeList = [...types.entries()].map(([id, n]) => ({ id, name: n })).sort((a, b) => a.name.localeCompare(b.name));
  const rows = people.map((p) => {
    const byType = typeList.map((ty) => {
      const b = balances.find((x) => x.employeeId === p.id && x.policy.id === ty.id);
      return { policyId: ty.id, taken: taken.get(`${p.id}|${ty.id}`) || 0, remaining: b ? b.remaining : null, allocated: b ? b.allocated + b.carryForward : null };
    });
    return { employeeId: p.id, code: p.employeeId, name: name(p), title: p.position?.title || null, totalTaken: byType.reduce((s, x) => s + x.taken, 0), byType };
  });
  return { ...range, year, types: typeList, rows };
};

// Requests from the team raised in the range: outcome, who decided, and how long it took me
export const approvalsReport = async (req, range) => {
  const ids = await myTeamIds(req, { includeExited: true });
  const me = req.user.employee?.id || null;
  const where = { employeeId: { in: ids }, createdAt: { gte: dayKey(range.from), lt: dayKey(addDays(range.to, 1)) } };
  const [leaves, corrections] = await Promise.all([
    prisma.leaveRequest.findMany({
      where, orderBy: { createdAt: 'desc' },
      select: {
        id: true, createdAt: true, startDate: true, endDate: true, days: true, status: true, stage: true, approverEmployeeId: true,
        managerDecision: true, managerDecidedAt: true, managerDecidedByUserId: true, escalatedAt: true, approvedAt: true, rejectedAt: true,
        employee: { select: personSelect }, policy: { select: { name: true } },
      },
    }),
    prisma.attendanceRequest.findMany({
      where, orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, date: true, type: true, status: true, stage: true, approverEmployeeId: true, decidedAt: true, decidedById: true, escalatedAt: true, employee: { select: personSelect } },
    }),
  ]);
  const rows = [
    ...leaves.map((l) => {
      const mine = l.managerDecidedByUserId === req.user.id;
      return {
        kind: 'LEAVE', id: l.id, name: name(l.employee), detail: `${l.policy.name} ${ymd(l.startDate)} → ${ymd(l.endDate)} (${l.days}d)`,
        raised: l.createdAt, status: l.status === 'PENDING' ? (l.stage === 'MANAGER' ? 'WAITING_FOR_ME' : 'WITH_HR') : l.status,
        myDecision: mine ? l.managerDecision : null, decidedAt: mine ? l.managerDecidedAt : null,
        turnaroundHours: mine && l.managerDecidedAt ? hoursBetween(l.createdAt, l.managerDecidedAt) : null,
        escalated: !!l.escalatedAt,
        waitingForMe: l.status === 'PENDING' && l.stage === 'MANAGER' && l.approverEmployeeId === me,
      };
    }),
    ...corrections.map((c) => {
      const mine = c.decidedById === req.user.id;
      return {
        kind: 'ATTENDANCE', id: c.id, name: name(c.employee), detail: `${c.type.replace(/_/g, ' ').toLowerCase()} on ${ymd(c.date)}`,
        raised: c.createdAt, status: c.status === 'PENDING' ? (c.stage === 'MANAGER' ? 'WAITING_FOR_ME' : 'WITH_HR') : c.status,
        myDecision: mine ? c.status : null, decidedAt: mine ? c.decidedAt : null,
        turnaroundHours: mine && c.decidedAt ? hoursBetween(c.createdAt, c.decidedAt) : null,
        escalated: !!c.escalatedAt,
        waitingForMe: c.status === 'PENDING' && c.stage === 'MANAGER' && c.approverEmployeeId === me,
      };
    }),
  ].sort((a, b) => new Date(b.raised) - new Date(a.raised));
  const decidedByMe = rows.filter((r) => r.myDecision);
  const summary = {
    total: rows.length,
    approvedByMe: decidedByMe.filter((r) => r.myDecision === 'APPROVED').length,
    rejectedByMe: decidedByMe.filter((r) => r.myDecision === 'REJECTED').length,
    waitingForMe: rows.filter((r) => r.waitingForMe).length,
    escalated: rows.filter((r) => r.escalated).length,
    averageTurnaroundHours: avg(decidedByMe.map((r) => r.turnaroundHours).filter((h) => h != null)),
  };
  return { ...range, summary, rows };
};

// Who is available on which day (working days only), and upcoming absences
export const availabilityReport = async (req, range) => {
  if ((dayKey(range.to) - dayKey(range.from)) / DAY > 62) throw new ValidationError('Choose up to two months for availability', null, 'RANGE_TOO_LONG');
  const ids = await myTeamIds(req);
  const rules = await loadRules();
  const [people, leaves, holidays] = await Promise.all([
    prisma.employee.findMany({ where: { id: { in: ids } }, select: personSelect, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] }),
    prisma.leaveRequest.findMany({
      where: { employeeId: { in: ids }, status: { in: ['APPROVED', 'PENDING'] }, startDate: { lte: dayKey(range.to) }, endDate: { gte: dayKey(range.from) } },
      select: { employeeId: true, startDate: true, endDate: true, status: true, days: true, policy: { select: { name: true } } },
      orderBy: { startDate: 'asc' },
    }),
    prisma.holiday.findMany({ where: { date: { gte: dayKey(range.from), lte: dayKey(range.to) }, isOptional: false }, select: { date: true, name: true } }),
  ]);
  const holidayOn = new Map(holidays.map((h) => [ymd(h.date), h.name]));
  const days = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
    const off = holidayOn.get(d) || (rules.weeklyOff.has(dayKey(d).getUTCDay()) ? 'Weekly off' : null);
    if (off) { days.push({ date: d, off }); continue; }
    const away = leaves.filter((l) => ymd(l.startDate) <= d && ymd(l.endDate) >= d);
    days.push({
      date: d,
      available: people.length - new Set(away.map((a) => a.employeeId)).size,
      away: away.map((a) => ({ employeeId: a.employeeId, name: name(people.find((p) => p.id === a.employeeId)), status: a.status, type: a.policy.name })),
    });
  }
  return {
    ...range, teamSize: people.length, days,
    absences: leaves.map((l) => ({ name: name(people.find((p) => p.id === l.employeeId)), type: l.policy.name, from: ymd(l.startDate), to: ymd(l.endDate), days: l.days, status: l.status })),
  };
};

// CSV rows for each report
export const reportCsv = (type, data) => {
  if (type === 'attendance') {
    return [['Employee ID', 'Name', 'Working days', 'Present', 'Late', 'Half day', 'Work from home', 'Absent', 'On leave', 'Hours', 'Attendance %', 'Missing check-outs'],
      ...data.rows.map((r) => [r.code, r.name, r.workingDays, r.present, r.late, r.halfDay, r.workFromHome, r.absent, r.onLeave, r.hours, r.attendancePercent, r.missingCheckOut])];
  }
  if (type === 'leave') {
    return [['Employee ID', 'Name', 'Total taken', ...data.types.flatMap((t) => [`${t.name} taken`, `${t.name} remaining`])],
      ...data.rows.map((r) => [r.code, r.name, r.totalTaken, ...r.byType.flatMap((b) => [b.taken, b.remaining ?? ''])])];
  }
  if (type === 'approvals') {
    return [['Type', 'Employee', 'Request', 'Raised', 'Status', 'My decision', 'Decided at', 'Turnaround (hours)', 'Escalated'],
      ...data.rows.map((r) => [r.kind, r.name, r.detail, new Date(r.raised).toISOString(), r.status, r.myDecision || '', r.decidedAt ? new Date(r.decidedAt).toISOString() : '', r.turnaroundHours ?? '', r.escalated ? 'Yes' : 'No'])];
  }
  return [['Date', 'Available', 'Away'],
    ...data.days.map((d) => [d.date, d.off ? d.off : d.available, d.off ? '' : d.away.map((a) => `${a.name} (${a.type}${a.status === 'PENDING' ? ', pending' : ''})`).join('; ')])];
};
