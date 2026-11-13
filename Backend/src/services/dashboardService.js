// Admin dashboard: every number comes from live data; % changes compare against a stated previous period.
import prisma from '../config/prisma.js';
import { loadRules, todayLocal, dailyView, WORKING } from './attendanceEngine.js';
import { describeAudit, actorName, resolveSubjects } from './auditDescribe.js';
import { getSetting } from './settingsStore.js';

const dayKey = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const ymdOf = (d) => d.toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = dayKey(ymd); d.setUTCDate(d.getUTCDate() + n); return ymdOf(d); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (y, m) => `${MONTHS[m - 1]} ${y}`;

// % change, or null when there is nothing to compare against
const change = (value, previous) => (previous ? Math.round(((value - previous) / previous) * 1000) / 10 : null);

// People on the books on a given day (joined on/before it, not yet exited, not deactivated)
const headcountOn = (ymd) => prisma.employee.count({
  where: {
    hireDate: { lte: dayKey(ymd) },
    employmentStatus: { not: 'INACTIVE' },
    OR: [{ terminationDate: null }, { terminationDate: { gte: dayKey(ymd) } }],
  },
});

const attendedOf = (s) => s.PRESENT + s.LATE + s.HALF_DAY + s.WORK_FROM_HOME;

// Most recent working day before `ymd` (skips weekly offs and holidays, looks back at most 10 days)
const previousWorkingDay = async (ymd, rules) => {
  let d = addDays(ymd, -1);
  for (let i = 0; i < 10; i += 1, d = addDays(d, -1)) {
    if (rules.weeklyOff.has(dayKey(d).getUTCDay())) continue;
    // eslint-disable-next-line no-await-in-loop
    const holiday = await prisma.holiday.findFirst({ where: { date: dayKey(d) }, select: { id: true } });
    if (!holiday) return d;
  }
  return addDays(ymd, -1);
};

export const getDashboard = async () => {
  const rules = await loadRules();
  const today = todayLocal(rules);
  const [y, m] = today.split('-').map(Number);
  const monthStart = `${today.slice(0, 7)}-01`;
  const prevMonthEnd = addDays(monthStart, -1);
  const prevMonthStart = `${prevMonthEnd.slice(0, 7)}-01`;
  const sameDayLastMonth = (() => {
    const last = Number(prevMonthEnd.slice(8, 10));
    return `${prevMonthEnd.slice(0, 7)}-${String(Math.min(Number(today.slice(8, 10)), last)).padStart(2, '0')}`;
  })();
  const prevDay = await previousWorkingDay(today, rules);

  const [
    headNow, headPrev, todayView, prevView, pendingLeave, hiresThisMonth, hiresLastMonth,
    exitsThisMonth, lastRuns, deptCounts, departments, recent,
  ] = await Promise.all([
    headcountOn(today),
    headcountOn(prevMonthEnd),
    dailyView(today),
    dailyView(prevDay),
    prisma.leaveRequest.count({ where: { status: 'PENDING' } }),
    prisma.employee.count({ where: { hireDate: { gte: dayKey(monthStart), lte: dayKey(today) } } }),
    prisma.employee.count({ where: { hireDate: { gte: dayKey(prevMonthStart), lte: dayKey(sameDayLastMonth) } } }),
    prisma.employee.count({ where: { terminationDate: { gte: dayKey(monthStart), lte: dayKey(today) } } }),
    prisma.payrollRun.findMany({
      where: { status: { in: ['APPROVED', 'PAID'] } },
      orderBy: [{ year: 'desc' }, { month: 'desc' }], take: 2,
    }),
    prisma.employee.groupBy({ by: ['departmentId'], where: { employmentStatus: { in: WORKING } }, _count: { _all: true } }),
    prisma.department.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.auditLog.findMany({
      where: { action: { notIn: ['READ', 'LOGIN', 'LOGOUT'] } },
      orderBy: { timestamp: 'desc' }, take: 10,
      include: { user: { select: { email: true, employee: { select: { firstName: true, lastName: true } } } } },
    }),
  ]);

  const subjects = await resolveSubjects(prisma, recent);
  const presentNow = attendedOf(todayView.summary);
  const presentPrev = attendedOf(prevView.summary);
  const [run, prevRun] = lastRuns;

  const kpis = {
    employees: {
      value: headNow, previous: headPrev, change: change(headNow, headPrev),
      compareLabel: `vs end of ${monthName(...prevMonthEnd.split('-').slice(0, 2).map(Number))}`,
    },
    presentToday: {
      value: presentNow,
      expected: todayView.summary.total - todayView.summary.ON_LEAVE,
      notCheckedIn: todayView.summary.NOT_CHECKED_IN,
      dayType: todayView.dayType,
      previous: presentPrev,
      change: change(presentNow, presentPrev),
      compareLabel: `vs ${prevDay}`,
    },
    onLeaveToday: { value: todayView.summary.ON_LEAVE },
    pendingLeave: { value: pendingLeave },
    newHires: {
      value: hiresThisMonth, previous: hiresLastMonth, change: change(hiresThisMonth, hiresLastMonth),
      exits: exitsThisMonth, compareLabel: 'vs same period last month',
    },
    payroll: run ? {
      value: run.totalNet, month: monthName(run.year, run.month), status: run.status, employees: run.employeeCount,
      previous: prevRun?.totalNet ?? null, change: prevRun ? change(run.totalNet, prevRun.totalNet) : null,
      compareLabel: prevRun ? `vs ${monthName(prevRun.year, prevRun.month)}` : null,
    } : null,
  };

  const countBy = new Map(deptCounts.map((d) => [d.departmentId, d._count._all]));
  const departmentOverview = departments.map((d) => ({ id: d.id, name: d.name, employees: countBy.get(d.id) || 0 }));
  if (countBy.get(null)) departmentOverview.push({ id: null, name: 'No department', employees: countBy.get(null) });
  departmentOverview.sort((a, b) => b.employees - a.employees);

  return {
    asOf: today,
    timeZone: rules.timeZone,
    currency: await getSetting('company.currency'),
    kpis,
    departmentOverview,
    pending: await pendingItems({ today, prevDay, monthStart, y, m }),
    recentActivity: recent.map((log) => ({
      id: log.id, timestamp: log.timestamp, action: log.action, resource: log.resource,
      actor: actorName(log.user), description: describeAudit(log, subjects),
    })),
  };
};

// Things waiting for an Admin. Only non-zero items are returned.
const pendingItems = async ({ today, prevDay, monthStart, y, m }) => {
  const prevMonth = m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
  const working = { employmentStatus: { in: WORKING } };
  const [
    leave, accounts, drafts, prevRun, noSalary, noBank, probation, missingCheckOut,
  ] = await Promise.all([
    prisma.leaveRequest.count({ where: { status: 'PENDING' } }),
    prisma.user.count({ where: { isActive: false, lastLoginAt: null, employee: working } }),
    prisma.payrollRun.count({ where: { status: 'DRAFT' } }),
    prisma.payrollRun.findUnique({ where: { month_year: prevMonth }, select: { id: true } }),
    prisma.employee.count({ where: { ...working, salaryStructure: null } }),
    prisma.employee.count({ where: { ...working, salaryStructure: { isNot: null }, OR: [{ bankAccountNumber: null }, { bankAccountNumber: '' }] } }),
    prisma.employee.count({
      where: { employmentStatus: 'PROBATION', probationEndDate: { gte: dayKey(today), lte: dayKey(addDays(today, 14)) } },
    }),
    prisma.attendance.count({ where: { date: dayKey(prevDay), notes: 'No check-out recorded' } }),
  ]);
  const anyEmployees = await prisma.employee.count({ where: { ...working, hireDate: { lt: dayKey(monthStart) } } });

  return [
    { key: 'leave', label: 'Leave requests waiting for a decision', count: leave, link: '/leave' },
    { key: 'accounts', label: 'Employees waiting for login approval', count: accounts, link: '/employees' },
    { key: 'payrollDraft', label: 'Payroll runs not yet approved', count: drafts, link: '/payroll' },
    {
      key: 'payrollMissing', label: `Payroll for ${monthName(prevMonth.year, prevMonth.month)} has not been run`,
      count: !prevRun && anyEmployees ? 1 : 0, link: '/payroll',
    },
    { key: 'noSalary', label: 'Employees without a salary structure', count: noSalary, link: '/employees' },
    { key: 'noBank', label: 'Employees with salary but no bank account', count: noBank, link: '/employees' },
    { key: 'probation', label: 'Probations ending in the next 14 days', count: probation, link: '/employees?employmentStatus=PROBATION' },
    { key: 'missingCheckOut', label: `Missing check-outs on ${prevDay}`, count: missingCheckOut, link: '/attendance' },
  ].filter((i) => i.count > 0);
};
