// Standard reports. Each report returns { columns, rows, summary } so one screen and one CSV
// exporter serve them all. Filters are validated here; the same function feeds the export.
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { getSetting } from './settingsStore.js';
import { loadRules, todayLocal, monthlyView, WORKING } from './attendanceEngine.js';
import { ValidationError, NotFoundError, AuthorizationError } from '../utils/errors.js';

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');
const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const year = z.coerce.number().int().min(2000).max(2100);
const id = z.string().uuid().optional().or(z.literal('').transform(() => undefined));

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};

const dayKey = (d) => new Date(`${d}T00:00:00.000Z`);
const ymdOf = (d) => (d ? d.toISOString().slice(0, 10) : null);
const name = (e) => `${e.firstName} ${e.lastName}`;
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const sum = (rows, k) => round2(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0));
const labelOf = (v) => (v ? String(v).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '');

const today = async () => todayLocal(await loadRules());

// Start of the current financial year (company.financialYearStartMonth)
const financialYearStart = async (ref) => {
  const startMonth = Number(await getSetting('company.financialYearStartMonth')) || 4;
  const [y, m] = ref.split('-').map(Number);
  const fyYear = m >= startMonth ? y : y - 1;
  return `${fyYear}-${String(startMonth).padStart(2, '0')}-01`;
};

const employeeInclude = {
  department: { select: { name: true } },
  position: { select: { title: true } },
  manager: { select: { firstName: true, lastName: true } },
};

// ---------------------------------------------------------------------------

const headcount = {
  title: 'Headcount',
  description: 'Everyone on the books, with department, designation and status.',
  permission: 'reports.view',
  filters: ['departmentId', 'employmentStatus', 'employmentType'],
  async run(input) {
    const f = parse(z.object({
      departmentId: id,
      employmentStatus: z.enum(['WORKING', 'ALL', 'ACTIVE', 'PROBATION', 'ON_LEAVE', 'INACTIVE', 'TERMINATED']).default('WORKING'),
      employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT']).optional().or(z.literal('').transform(() => undefined)),
    }), input);
    const status = f.employmentStatus === 'WORKING' ? { in: WORKING } : f.employmentStatus === 'ALL' ? undefined : f.employmentStatus;
    const employees = await prisma.employee.findMany({
      where: { ...(f.departmentId && { departmentId: f.departmentId }), ...(status && { employmentStatus: status }), ...(f.employmentType && { employmentType: f.employmentType }) },
      include: employeeInclude,
      orderBy: [{ department: { name: 'asc' } }, { firstName: 'asc' }],
    });
    const rows = employees.map((e) => ({
      employeeId: e.employeeId, name: name(e), department: e.department?.name || '', designation: e.position?.title || '',
      employmentType: labelOf(e.employmentType), status: labelOf(e.employmentStatus), hireDate: ymdOf(e.hireDate),
      manager: e.manager ? name(e.manager) : '', email: e.email, phone: e.phone || '',
    }));
    const byStatus = {};
    employees.forEach((e) => { byStatus[labelOf(e.employmentStatus)] = (byStatus[labelOf(e.employmentStatus)] || 0) + 1; });
    return {
      columns: [
        { key: 'employeeId', label: 'Employee ID' }, { key: 'name', label: 'Name' }, { key: 'department', label: 'Department' },
        { key: 'designation', label: 'Designation' }, { key: 'employmentType', label: 'Type' }, { key: 'status', label: 'Status' },
        { key: 'hireDate', label: 'Joined', type: 'date' }, { key: 'manager', label: 'Reports to' }, { key: 'email', label: 'Email' },
        { key: 'phone', label: 'Phone' },
      ],
      rows,
      summary: [{ label: 'Employees', value: rows.length }, ...Object.entries(byStatus).map(([label, value]) => ({ label, value }))],
    };
  },
};

const joinersExits = {
  title: 'Joiners & exits',
  description: 'People who joined or left in a period, and the attrition rate.',
  permission: 'reports.view',
  filters: ['from', 'to', 'departmentId'],
  async defaults() {
    const t = await today();
    return { from: await financialYearStart(t), to: t };
  },
  async run(input) {
    const f = parse(z.object({ from: ymd, to: ymd, departmentId: id }).refine((v) => v.from <= v.to, { message: '"From" must be on or before "To"', path: ['to'] }), input);
    const dept = f.departmentId ? { departmentId: f.departmentId } : {};
    const range = { gte: dayKey(f.from), lte: dayKey(f.to) };
    const [joined, exited, startCount, endCount] = await Promise.all([
      prisma.employee.findMany({ where: { ...dept, hireDate: range }, include: employeeInclude }),
      prisma.employee.findMany({ where: { ...dept, terminationDate: range }, include: employeeInclude }),
      prisma.employee.count({ where: { ...dept, hireDate: { lt: dayKey(f.from) }, OR: [{ terminationDate: null }, { terminationDate: { gte: dayKey(f.from) } }] } }),
      prisma.employee.count({ where: { ...dept, hireDate: { lte: dayKey(f.to) }, OR: [{ terminationDate: null }, { terminationDate: { gt: dayKey(f.to) } }] } }),
    ]);
    const row = (e, movement, date, reason) => ({
      movement, date: ymdOf(date), employeeId: e.employeeId, name: name(e), department: e.department?.name || '',
      designation: e.position?.title || '', employmentType: labelOf(e.employmentType), reason: reason || '',
    });
    const rows = [
      ...joined.map((e) => row(e, 'Joined', e.hireDate)),
      ...exited.map((e) => row(e, 'Exited', e.terminationDate, e.terminationReason)),
    ].sort((a, b) => a.date.localeCompare(b.date));
    const average = (startCount + endCount) / 2;
    return {
      columns: [
        { key: 'date', label: 'Date', type: 'date' }, { key: 'movement', label: 'Movement' }, { key: 'employeeId', label: 'Employee ID' },
        { key: 'name', label: 'Name' }, { key: 'department', label: 'Department' }, { key: 'designation', label: 'Designation' },
        { key: 'employmentType', label: 'Type' }, { key: 'reason', label: 'Exit reason' },
      ],
      rows,
      summary: [
        { label: 'Headcount at start', value: startCount },
        { label: 'Joined', value: joined.length },
        { label: 'Exited', value: exited.length },
        { label: 'Headcount at end', value: endCount },
        { label: 'Attrition rate', value: average ? `${round2((exited.length / average) * 100)}%` : '—', hint: 'exits ÷ average headcount' },
      ],
    };
  },
};

const attendance = {
  title: 'Attendance summary',
  description: 'Present, late, absent and leave days per employee for a month.',
  permission: 'reports.view',
  filters: ['month', 'departmentId'],
  async defaults() { return { month: (await today()).slice(0, 7) }; },
  async run(input) {
    const f = parse(z.object({ month: ym, departmentId: id }), input);
    const view = await monthlyView(f.month, { departmentId: f.departmentId });
    const rows = view.rows.map((r) => ({
      employeeId: r.employee.employeeId, name: name(r.employee), department: r.employee.department?.name || '',
      workingDays: r.workingDays, present: r.counts.PRESENT, late: r.counts.LATE, halfDay: r.counts.HALF_DAY,
      wfh: r.counts.WORK_FROM_HOME, onLeave: r.counts.ON_LEAVE, absent: r.counts.ABSENT, hours: r.hoursWorked,
      attendancePercent: r.attendancePercent, missingCheckOut: r.missingCheckOut, corrections: r.corrections,
    }));
    const withPct = rows.filter((r) => r.attendancePercent !== null);
    return {
      note: view.asOf < view.last ? `Counted up to ${view.asOf}; later days in the month are not included yet.` : null,
      columns: [
        { key: 'employeeId', label: 'Employee ID' }, { key: 'name', label: 'Name' }, { key: 'department', label: 'Department' },
        { key: 'workingDays', label: 'Working days', type: 'number' }, { key: 'present', label: 'Present', type: 'number' },
        { key: 'late', label: 'Late', type: 'number' }, { key: 'halfDay', label: 'Half day', type: 'number' },
        { key: 'wfh', label: 'WFH', type: 'number' }, { key: 'onLeave', label: 'On leave', type: 'number' },
        { key: 'absent', label: 'Absent', type: 'number' }, { key: 'hours', label: 'Hours', type: 'number' },
        { key: 'attendancePercent', label: 'Attendance %', type: 'percent' },
        { key: 'missingCheckOut', label: 'Missing check-outs', type: 'number' }, { key: 'corrections', label: 'Corrections', type: 'number' },
      ],
      rows,
      summary: [
        { label: 'Employees', value: rows.length },
        { label: 'Average attendance', value: withPct.length ? `${round2(withPct.reduce((s, r) => s + r.attendancePercent, 0) / withPct.length)}%` : '—' },
        { label: 'Absent days', value: sum(rows, 'absent') },
        { label: 'Late days', value: sum(rows, 'late') },
        { label: 'Leave days', value: sum(rows, 'onLeave') },
      ],
    };
  },
};

const leave = {
  title: 'Leave balances & usage',
  description: 'Allocated, used, pending and remaining leave per employee and leave type for a year.',
  permission: 'reports.view',
  filters: ['year', 'departmentId', 'policyId'],
  async defaults() { return { year: Number((await today()).slice(0, 4)) }; },
  async run(input) {
    const f = parse(z.object({ year, departmentId: id, policyId: id }), input);
    const employeeFilter = f.departmentId ? { employee: { departmentId: f.departmentId } } : {};
    const [balances, pending] = await Promise.all([
      prisma.leaveBalance.findMany({
        where: { year: f.year, ...(f.policyId && { policyId: f.policyId }), ...employeeFilter },
        include: { policy: { select: { name: true } }, employee: { select: { employeeId: true, firstName: true, lastName: true, department: { select: { name: true } } } } },
        orderBy: [{ employee: { firstName: 'asc' } }, { policy: { name: 'asc' } }],
      }),
      prisma.leaveRequest.groupBy({
        by: ['employeeId', 'policyId'],
        where: { status: 'PENDING', startDate: { gte: dayKey(`${f.year}-01-01`), lte: dayKey(`${f.year}-12-31`) }, ...(f.policyId && { policyId: f.policyId }), ...employeeFilter },
        _sum: { days: true },
      }),
    ]);
    const pendingBy = new Map(pending.map((p) => [`${p.employeeId}|${p.policyId}`, p._sum.days || 0]));
    const rows = balances.map((b) => ({
      employeeId: b.employee.employeeId, name: name(b.employee), department: b.employee.department?.name || '', leaveType: b.policy.name,
      allocated: b.allocated, carryForward: b.carryForward, used: b.used, pending: pendingBy.get(`${b.employeeId}|${b.policyId}`) || 0, remaining: b.remaining,
    }));
    const byType = {};
    rows.forEach((r) => { byType[r.leaveType] = (byType[r.leaveType] || 0) + r.used; });
    return {
      note: rows.length === 0 ? 'No balances exist for this year yet. Allocate them under Leave › Balances.' : null,
      columns: [
        { key: 'employeeId', label: 'Employee ID' }, { key: 'name', label: 'Name' }, { key: 'department', label: 'Department' },
        { key: 'leaveType', label: 'Leave type' }, { key: 'allocated', label: 'Allocated', type: 'number' },
        { key: 'carryForward', label: 'Carried forward', type: 'number' }, { key: 'used', label: 'Used', type: 'number' },
        { key: 'pending', label: 'Pending', type: 'number' }, { key: 'remaining', label: 'Remaining', type: 'number' },
      ],
      rows,
      summary: [
        { label: 'Days used', value: sum(rows, 'used') },
        { label: 'Days pending', value: sum(rows, 'pending') },
        ...Object.entries(byType).map(([label, value]) => ({ label: `${label} used`, value })),
      ],
    };
  },
};

const payroll = {
  title: 'Payroll register',
  description: 'Approved and paid salaries per employee and month.',
  permission: 'payroll.view',
  filters: ['year', 'month', 'departmentId'],
  async defaults() { return { year: Number((await today()).slice(0, 4)) }; },
  async run(input, viewer = {}) {
    const f = parse(z.object({
      year,
      month: z.coerce.number().int().min(1).max(12).optional().or(z.literal('').transform(() => undefined)),
      departmentId: id,
    }), input);
    const records = await prisma.payrollRecord.findMany({
      where: {
        payrollRun: { year: f.year, ...(f.month && { month: f.month }), status: { in: ['APPROVED', 'PAID'] } },
        ...(f.departmentId && { employee: { departmentId: f.departmentId } }),
        // Only an Admin sees Admin users' pay
        ...(!viewer.isAdmin && { NOT: { employee: { user: { role: 'ADMIN' } } } }),
      },
      include: {
        payrollRun: { select: { month: true, year: true, status: true } },
        employee: { select: { employeeId: true, firstName: true, lastName: true, department: { select: { name: true } } } },
      },
      orderBy: [{ payPeriodStart: 'asc' }, { employee: { firstName: 'asc' } }],
    });
    const rows = records.map((r) => ({
      month: `${r.payrollRun.year}-${String(r.payrollRun.month).padStart(2, '0')}`,
      employeeId: r.employee.employeeId, name: name(r.employee), department: r.employee.department?.name || '',
      paidDays: r.paidDays, lopDays: r.lopDays || 0, gross: r.grossPay || 0, bonus: r.bonuses || 0,
      deductions: round2((r.grossPay || 0) - r.netPay), net: r.netPay, status: labelOf(r.payrollRun.status),
    }));
    return {
      note: 'Only approved or paid months are included; drafts can still change.',
      columns: [
        { key: 'month', label: 'Month' }, { key: 'employeeId', label: 'Employee ID' }, { key: 'name', label: 'Name' },
        { key: 'department', label: 'Department' }, { key: 'paidDays', label: 'Paid days', type: 'number' },
        { key: 'lopDays', label: 'LOP days', type: 'number' }, { key: 'gross', label: 'Gross', type: 'money' },
        { key: 'bonus', label: 'Bonus', type: 'money' }, { key: 'deductions', label: 'Deductions', type: 'money' },
        { key: 'net', label: 'Net pay', type: 'money' }, { key: 'status', label: 'Status' },
      ],
      rows,
      summary: [
        { label: 'Payslips', value: rows.length },
        { label: 'Gross', value: sum(rows, 'gross'), type: 'money' },
        { label: 'Deductions', value: sum(rows, 'deductions'), type: 'money' },
        { label: 'Net pay', value: sum(rows, 'net'), type: 'money' },
      ],
    };
  },
};

const EXIT_LABEL = { RESIGNATION: 'Resignation', TERMINATION: 'Termination', RETIREMENT: 'Retirement', END_OF_CONTRACT: 'End of contract', OTHER: 'Other' };
// "RESIGNATION: moving city" (older exits) or exitType + reason (offboarding)
const exitParts = (e) => {
  const m = /^([A-Z_]+):\s*(.*)$/.exec(e.terminationReason || '');
  const type = e.exitType || (m ? m[1] : null);
  return { type: EXIT_LABEL[type] || (type ? labelOf(type) : 'Not recorded'), reason: m ? m[2] : (e.terminationReason || '') };
};

const attrition = {
  title: 'Attrition',
  description: 'Exits by month, department and reason, with the monthly attrition rate.',
  permission: 'reports.view',
  filters: ['from', 'to', 'departmentId'],
  async defaults() {
    const t = await today();
    return { from: await financialYearStart(t), to: t };
  },
  async run(input) {
    const f = parse(z.object({ from: ymd, to: ymd, departmentId: id }).refine((v) => v.from <= v.to, { message: '"From" must be on or before "To"', path: ['to'] }), input);
    const dept = f.departmentId ? { departmentId: f.departmentId } : {};
    const exits = await prisma.employee.findMany({
      where: { ...dept, terminationDate: { gte: dayKey(f.from), lte: dayKey(f.to) } },
      include: employeeInclude,
      orderBy: { terminationDate: 'asc' },
    });
    const rows = exits.map((e) => {
      const { type, reason } = exitParts(e);
      const months = Math.max(0, Math.round((e.terminationDate - e.hireDate) / (30.44 * 86400000)));
      return {
        month: ymdOf(e.terminationDate).slice(0, 7), date: ymdOf(e.terminationDate), employeeId: e.employeeId, name: name(e),
        department: e.department?.name || '', designation: e.position?.title || '', exitType: type, reason, tenureMonths: months,
      };
    });
    // Monthly rate: exits in the month / headcount at the start of that month
    const months = [];
    for (let m = f.from.slice(0, 7); m <= f.to.slice(0, 7);) {
      months.push(m);
      const [yy, mm] = m.split('-').map(Number);
      m = `${mm === 12 ? yy + 1 : yy}-${String(mm === 12 ? 1 : mm + 1).padStart(2, '0')}`;
    }
    const monthly = [];
    for (const m of months) {
      const start = dayKey(`${m}-01`);
      const head = await prisma.employee.count({ where: { ...dept, hireDate: { lt: start }, OR: [{ terminationDate: null }, { terminationDate: { gte: start } }] } });
      const n = rows.filter((r) => r.month === m).length;
      monthly.push({ m, n, rate: head ? round2((n / head) * 100) : null });
    }
    const byType = {};
    rows.forEach((r) => { byType[r.exitType] = (byType[r.exitType] || 0) + 1; });
    const startHead = await prisma.employee.count({ where: { ...dept, hireDate: { lt: dayKey(f.from) }, OR: [{ terminationDate: null }, { terminationDate: { gte: dayKey(f.from) } }] } });
    return {
      note: monthly.length ? `Monthly attrition: ${monthly.map((x) => `${x.m} ${x.n} exit(s)${x.rate === null ? '' : ` (${x.rate}%)`}`).join(' · ')}` : null,
      columns: [
        { key: 'date', label: 'Exit date', type: 'date' }, { key: 'employeeId', label: 'Employee ID' }, { key: 'name', label: 'Name' },
        { key: 'department', label: 'Department' }, { key: 'designation', label: 'Designation' }, { key: 'exitType', label: 'Exit type' },
        { key: 'reason', label: 'Reason' }, { key: 'tenureMonths', label: 'Tenure (months)', type: 'number' },
      ],
      rows,
      summary: [
        { label: 'Exits', value: rows.length },
        { label: 'Attrition rate', value: startHead ? `${round2((rows.length / startHead) * 100)}%` : '—', hint: 'exits ÷ headcount at the start of the period' },
        { label: 'Average tenure (months)', value: rows.length ? round2(rows.reduce((t, r) => t + r.tenureMonths, 0) / rows.length) : '—' },
        ...Object.entries(byType).map(([label, value]) => ({ label, value })),
      ],
    };
  },
};

const probationDocuments = {
  title: 'Probation & documents',
  description: 'Probations ending soon or overdue, documents expiring or expired, and employees with no documents.',
  permission: 'reports.view',
  filters: ['days', 'departmentId'],
  async defaults() { return { days: 30 }; },
  async run(input) {
    const f = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30), departmentId: id }), input);
    const t = await today();
    const until = dayKey(new Date(dayKey(t).getTime() + f.days * 86400000).toISOString().slice(0, 10));
    const dept = f.departmentId ? { departmentId: f.departmentId } : {};
    const working = { employmentStatus: { in: WORKING } };
    const [probation, docs, noDocs] = await Promise.all([
      prisma.employee.findMany({ where: { ...dept, employmentStatus: 'PROBATION', probationEndDate: { lte: until } }, include: employeeInclude, orderBy: { probationEndDate: 'asc' } }),
      prisma.document.findMany({
        where: { expiresAt: { lte: until }, employee: { ...working, ...dept } },
        select: { title: true, expiresAt: true, employee: { include: employeeInclude } }, orderBy: { expiresAt: 'asc' },
      }),
      prisma.employee.findMany({ where: { ...working, ...dept, documents: { none: {} } }, include: employeeInclude, orderBy: { firstName: 'asc' } }),
    ]);
    const base = (e) => ({ employeeId: e.employeeId, name: name(e), department: e.department?.name || '', manager: e.manager ? name(e.manager) : '' });
    const rows = [
      ...probation.map((e) => ({ item: ymdOf(e.probationEndDate) < t ? 'Probation overdue' : 'Probation ending', date: ymdOf(e.probationEndDate), detail: `Joined ${ymdOf(e.hireDate)}`, ...base(e) })),
      ...docs.map((d) => ({ item: ymdOf(d.expiresAt) < t ? 'Document expired' : 'Document expiring', date: ymdOf(d.expiresAt), detail: d.title, ...base(d.employee) })),
      ...noDocs.map((e) => ({ item: 'No documents on file', date: null, detail: '', ...base(e) })),
    ];
    return {
      columns: [
        { key: 'item', label: 'Item' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'employeeId', label: 'Employee ID' },
        { key: 'name', label: 'Name' }, { key: 'department', label: 'Department' }, { key: 'manager', label: 'Reports to' }, { key: 'detail', label: 'Detail' },
      ],
      rows,
      summary: [
        { label: 'Probations ending / overdue', value: probation.length },
        { label: 'Documents expiring / expired', value: docs.length },
        { label: 'Employees with no documents', value: noDocs.length },
      ],
    };
  },
};

export const REPORTS = { headcount, 'joiners-exits': joinersExits, attrition, attendance, leave, payroll, 'probation-documents': probationDocuments };

const getReport = (key, permissions) => {
  const report = REPORTS[key];
  if (!report) throw new NotFoundError('Report not found');
  if (!permissions.includes(report.permission)) throw new AuthorizationError('You do not have access to this report');
  return report;
};

export const listReports = async (permissions) => Promise.all(
  Object.entries(REPORTS)
    .filter(([, r]) => permissions.includes(r.permission))
    .map(async ([key, r]) => ({ key, title: r.title, description: r.description, filters: r.filters, defaults: r.defaults ? await r.defaults() : {} })),
);

export const runReport = async (key, filters, permissions, viewer = {}) => {
  const report = getReport(key, permissions);
  const merged = { ...(report.defaults ? await report.defaults() : {}), ...Object.fromEntries(Object.entries(filters || {}).filter(([, v]) => v !== '' && v !== undefined)) };
  const result = await report.run(merged, viewer);
  const currency = await getSetting('company.currency');
  return { key, title: report.title, filters: merged, currency, generatedAt: new Date().toISOString(), ...result };
};

// Rows for CSV: header, data rows, blank line, summary
export const reportCsvRows = (result) => [
  result.columns.map((c) => c.label),
  ...result.rows.map((r) => result.columns.map((c) => r[c.key])),
  [],
  ...result.summary.map((s) => [s.label, s.value]),
];
