// src/services/payrollService.js
//
// Monthly payroll: run -> review (adjust bonus / deductions) -> approve & lock -> payslips.
//
// Per employee, for a completed month:
//   basisDays   working days in the month (or calendar days, Settings > Payroll > LOP basis)
//   payableDays basis days inside the employment window (mid-month joiners / leavers)
//   lopDays     unpaid leave days + (if enabled) absent days + 0.5 x half days
//   paidDays    payableDays - lopDays
//   factor      paidDays / basisDays
//   earnings    each salary component x factor;  PF x factor
//   PT / TDS / other deductions: fixed monthly amounts, capped so net pay is never negative
//   + one-off bonus / extra deduction entered while the run is a draft
//
// Approving a run locks the month: attendance corrections and leave changes in that month
// are refused until the run is reopened (with a recorded reason).
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { getSettings } from './settingsStore.js';
import { loadRules, todayLocal, monthlyView } from './attendanceEngine.js';
import { countLeaveDays } from './leaveService.js';
import { assertNotOwnRecord, assertNotAdminRecord } from '../utils/guards.js';

const DAY = 86400000;
const round2 = (n) => Math.round(n * 100) / 100;
const ymdOf = (d) => d.toISOString().slice(0, 10);
const dayKey = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const pad = (n) => String(n).padStart(2, '0');

const monthInfo = (year, month) => {
  const first = `${year}-${pad(month)}-01`;
  const last = ymdOf(new Date(Date.UTC(year, month, 0)));
  return { first, last, ym: `${year}-${pad(month)}`, calendarDays: new Date(Date.UTC(year, month, 0)).getUTCDate() };
};

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};

const EARNINGS = [['basic', 'Basic'], ['hra', 'House rent allowance'], ['conveyance', 'Conveyance'], ['specialAllowance', 'Special allowance'], ['otherAllowances', 'Other allowances']];

// ---------------------------------------------------------------------------
// Calculation (pure: easy to check against a manual calculation)
// ---------------------------------------------------------------------------

export const calculatePay = ({ structure, basisDays, payableDays, lopDays, bonus = 0, extraDeduction = 0 }) => {
  const lop = Math.min(Math.max(lopDays, 0), payableDays);
  const paidDays = Math.max(payableDays - lop, 0);
  const factor = basisDays > 0 ? paidDays / basisDays : 0;

  const earnings = EARNINGS.map(([key, label]) => ({ key, label, full: structure[key], amount: round2(structure[key] * factor) }))
    .filter((e) => e.full > 0);
  if (bonus > 0) earnings.push({ key: 'bonus', label: 'Bonus', full: bonus, amount: round2(bonus) });
  const gross = round2(earnings.reduce((s, e) => s + e.amount, 0));

  // Deductions in priority order; each is capped by what is left so net never goes negative
  let left = gross;
  const take = (key, label, wanted) => {
    const amount = round2(Math.min(Math.max(wanted, 0), left));
    left = round2(left - amount);
    return { key, label, wanted: round2(wanted), amount };
  };
  const deductions = [
    take('providentFund', 'Provident fund', structure.providentFund * factor),
    take('professionalTax', 'Professional tax', paidDays > 0 ? structure.professionalTax : 0),
    take('incomeTax', 'Income tax (TDS)', paidDays > 0 ? structure.incomeTax : 0),
    take('otherDeductions', 'Other deductions', paidDays > 0 ? structure.otherDeductions : 0),
    ...(extraDeduction > 0 ? [take('extraDeduction', 'Additional deduction', extraDeduction)] : []),
  ].filter((d) => d.wanted > 0);
  const totalDeductions = round2(deductions.reduce((s, d) => s + d.amount, 0));

  return {
    basisDays, payableDays, lopDays: lop, paidDays, factor: round2(factor * 10000) / 10000,
    earnings, deductions, gross, totalDeductions, net: round2(gross - totalDeductions),
    capped: deductions.some((d) => d.amount < d.wanted),
  };
};

// ---------------------------------------------------------------------------
// Building a run
// ---------------------------------------------------------------------------

const unpaidLeaveDays = async (employeeId, first, last, windowStart, windowEnd, rules) => {
  const leaves = await prisma.leaveRequest.findMany({
    where: {
      employeeId, status: 'APPROVED', policy: { leaveType: 'UNPAID' },
      startDate: { lte: dayKey(last) }, endDate: { gte: dayKey(first) },
    },
    select: { startDate: true, endDate: true },
  });
  let days = 0;
  for (const l of leaves) {
    const s = ymdOf(l.startDate) > windowStart ? ymdOf(l.startDate) : windowStart;
    const e = ymdOf(l.endDate) < windowEnd ? ymdOf(l.endDate) : windowEnd;
    if (s <= e) days += await countLeaveDays(s, e, rules);
  }
  return days;
};

const computeRun = async (year, month, existingAdjustments = new Map()) => {
  const rules = await loadRules();
  const settings = await getSettings(['payroll.lopBasis', 'payroll.lopFromAttendance']);
  const m = monthInfo(year, month);

  const view = await monthlyView(m.ym, {});
  const monthWorkingDays = await countLeaveDays(m.first, m.last, rules); // working days in the whole month
  const basisDays = settings['payroll.lopBasis'] === 'CALENDAR_DAYS' ? m.calendarDays : monthWorkingDays;

  const employeeIds = view.rows.map((r) => r.employee.id);
  const structures = await prisma.salaryStructure.findMany({ where: { employeeId: { in: employeeIds } } });
  const structureBy = new Map(structures.map((s) => [s.employeeId, s]));

  const records = [];
  const warnings = [];
  for (const row of view.rows) {
    const e = row.employee;
    const name = `${e.firstName} ${e.lastName} (${e.employeeId})`;
    const s = structureBy.get(e.id);
    if (!s) { warnings.push({ type: 'NO_SALARY', employeeId: e.id, message: `${name}: no salary structure, not included` }); continue; }
    if (ymdOf(s.effectiveFrom) > m.last) { warnings.push({ type: 'SALARY_NOT_EFFECTIVE', employeeId: e.id, message: `${name}: salary starts after this month, not included` }); continue; }

    const windowStart = ymdOf(e.hireDate) > m.first ? ymdOf(e.hireDate) : m.first;
    const windowEnd = e.terminationDate && ymdOf(e.terminationDate) < m.last ? ymdOf(e.terminationDate) : m.last;
    // From the calendar, not from attendance: working on a weekly off must not raise pay above 100%
    const payableDays = settings['payroll.lopBasis'] === 'CALENDAR_DAYS'
      ? Math.round((dayKey(windowEnd) - dayKey(windowStart)) / DAY) + 1
      : await countLeaveDays(windowStart, windowEnd, rules);

    const unpaid = await unpaidLeaveDays(e.id, m.first, m.last, windowStart, windowEnd, rules);
    const absent = settings['payroll.lopFromAttendance'] ? row.counts.ABSENT + row.counts.HALF_DAY * 0.5 : 0;
    const adj = existingAdjustments.get(e.id) || {};
    const calc = calculatePay({ structure: s, basisDays, payableDays, lopDays: unpaid + absent, bonus: adj.bonus || 0, extraDeduction: adj.extraDeduction || 0 });

    if (settings['payroll.lopFromAttendance'] && row.counts.ABSENT === row.workingDays && row.workingDays > 0) {
      warnings.push({ type: 'NO_ATTENDANCE', employeeId: e.id, message: `${name}: no attendance at all this month, so every working day is unpaid. Check attendance before approving.` });
    }
    if (row.missingCheckOut) warnings.push({ type: 'MISSING_CHECKOUT', employeeId: e.id, message: `${name}: ${row.missingCheckOut} day(s) without a check-out` });
    if (calc.capped) warnings.push({ type: 'DEDUCTIONS_CAPPED', employeeId: e.id, message: `${name}: deductions were reduced so net pay is not negative` });

    records.push({
      employee: e,
      calc: { ...calc, lopFromLeave: unpaid, lopFromAttendance: absent, joined: windowStart !== m.first ? windowStart : null, exited: windowEnd !== m.last ? windowEnd : null },
      adj,
    });
  }
  return { m, basisDays, monthWorkingDays, settings, records, warnings };
};

const recordData = (r, m, runId) => {
  const c = r.calc;
  const sumOf = (keys) => round2(c.earnings.filter((x) => keys.includes(x.key)).reduce((s, x) => s + x.amount, 0));
  const deduction = (key) => c.deductions.find((d) => d.key === key)?.amount || 0;
  return {
    employeeId: r.employee.id,
    payrollRunId: runId,
    payPeriodStart: dayKey(m.first),
    payPeriodEnd: dayKey(m.last),
    baseSalary: sumOf(['basic']),
    allowances: sumOf(['hra', 'conveyance', 'specialAllowance', 'otherAllowances']),
    bonuses: sumOf(['bonus']),
    overtime: 0,
    tax: deduction('incomeTax'),
    deductions: round2(c.totalDeductions - deduction('incomeTax')),
    grossPay: c.gross,
    netPay: c.net,
    workingDays: c.basisDays,
    paidDays: c.paidDays,
    lopDays: c.lopDays,
    breakdown: { ...c, bonus: r.adj.bonus || 0, extraDeduction: r.adj.extraDeduction || 0 },
    adjustmentNote: r.adj.note || null,
    status: 'DRAFT',
  };
};

const totalsOf = (records) => ({
  totalGross: round2(records.reduce((s, r) => s + (r.grossPay || 0), 0)),
  totalDeductions: round2(records.reduce((s, r) => s + (r.grossPay || 0) - r.netPay, 0)),
  totalNet: round2(records.reduce((s, r) => s + r.netPay, 0)),
  employeeCount: records.length,
});

const runYearMonth = z.object({
  year: z.preprocess(Number, z.number().int().min(2000).max(2100)),
  month: z.preprocess(Number, z.number().int().min(1).max(12)),
});

const assertCompleted = async (year, month) => {
  const rules = await loadRules();
  const { last, ym } = monthInfo(year, month);
  if (last >= todayLocal(rules)) {
    throw new ValidationError(`Payroll for ${ym} can be run once the month has ended (from ${ymdOf(new Date(dayKey(last).getTime() + DAY))}).`, null, 'MONTH_NOT_ENDED');
  }
};

/** Create (or recalculate) the draft run for a month. Bonus / deduction adjustments are kept. */
export const runPayroll = async (body, req) => {
  const { year, month } = parse(runYearMonth, body);
  await assertCompleted(year, month);
  const existing = await prisma.payrollRun.findUnique({ where: { month_year: { month, year } }, include: { records: true } });
  if (existing && existing.status !== 'DRAFT') {
    throw new ValidationError(`Payroll for ${monthInfo(year, month).ym} is already ${existing.status.toLowerCase()}. Reopen it to recalculate.`, null, 'RUN_LOCKED');
  }

  const adjustments = new Map((existing?.records || []).map((r) => [r.employeeId, {
    bonus: r.breakdown?.bonus || 0, extraDeduction: r.breakdown?.extraDeduction || 0, note: r.adjustmentNote,
  }]));
  const result = await computeRun(year, month, adjustments);

  const run = await prisma.$transaction(async (tx) => {
    const r = existing
      ? await tx.payrollRun.update({ where: { id: existing.id }, data: { notes: null } })
      : await tx.payrollRun.create({ data: { month, year, status: 'DRAFT' } });
    // Update in place (record IDs stay stable); drop employees no longer in the run
    const data = result.records.map((rec) => recordData(rec, result.m, r.id));
    await tx.payrollRecord.deleteMany({ where: { payrollRunId: r.id, employeeId: { notIn: data.map((d) => d.employeeId) } } });
    for (const d of data) {
      await tx.payrollRecord.upsert({
        where: { payrollRunId_employeeId: { payrollRunId: r.id, employeeId: d.employeeId } },
        update: d,
        create: d,
      });
    }
    return tx.payrollRun.update({ where: { id: r.id }, data: { ...totalsOf(data), notes: JSON.stringify(result.warnings) } });
  });

  await createAuditLog(req.user.id, existing ? 'UPDATE' : 'CREATE', 'payroll_runs', run.id, null,
    { month: result.m.ym, employees: run.employeeCount, totalNet: run.totalNet, recalculated: !!existing }, req);
  return getRun(run.id, viewerOf(req));
};

// Only an Admin sees the pay of Admin users. Everyone else gets the run without those
// records, with totals, department cost and deductions recalculated from what they can see.
const viewerOf = (req) => ({ isAdmin: String(req?.user?.role || '').toUpperCase() === 'ADMIN' });
const viewerIsAdmin = (viewer) => !viewer || viewer.isAdmin !== false;
const sumRecords = (records) => ({
  totalGross: round2(records.reduce((t, r) => t + (r.grossPay || 0), 0)),
  totalDeductions: round2(records.reduce((t, r) => t + (r.grossPay || 0) - r.netPay, 0)),
  totalNet: round2(records.reduce((t, r) => t + r.netPay, 0)),
  employeeCount: records.length,
});

export const getRun = async (id, viewer = null) => {
  const run = await prisma.payrollRun.findUnique({
    where: { id },
    include: {
      approvedBy: { select: { email: true } },
      records: {
        include: {
          employee: {
            select: {
              id: true, employeeId: true, firstName: true, lastName: true, bankName: true, bankAccountNumber: true, bankBranch: true,
              department: { select: { name: true } }, position: { select: { title: true } }, user: { select: { role: true } },
            },
          },
        },
        orderBy: { employee: { firstName: 'asc' } },
      },
    },
  });
  if (!run) throw new NotFoundError('Payroll run not found');
  let hiddenRecords = 0;
  if (!viewerIsAdmin(viewer)) {
    const visible = run.records.filter((r) => r.employee.user?.role !== 'ADMIN');
    hiddenRecords = run.records.length - visible.length;
    if (hiddenRecords) Object.assign(run, { records: visible }, sumRecords(visible));
  }
  let warnings = [];
  try { warnings = JSON.parse(run.notes || '[]'); } catch { warnings = []; }

  // Department cost
  const byDept = new Map();
  for (const r of run.records) {
    const k = r.employee.department?.name || 'No department';
    const d = byDept.get(k) || { department: k, employees: 0, gross: 0, deductions: 0, net: 0 };
    d.employees += 1; d.gross += r.grossPay || 0; d.deductions += (r.grossPay || 0) - r.netPay; d.net += r.netPay;
    byDept.set(k, d);
  }
  // Deduction totals by type
  const deductionTotals = {};
  for (const r of run.records) for (const d of r.breakdown?.deductions || []) deductionTotals[d.label] = round2((deductionTotals[d.label] || 0) + d.amount);

  return {
    ...run, notes: undefined, warnings,
    departments: [...byDept.values()].map((d) => ({ ...d, gross: round2(d.gross), deductions: round2(d.deductions), net: round2(d.net) })),
    deductionTotals,
    missingBankDetails: run.records.filter((r) => !r.employee.bankAccountNumber).length,
    hiddenRecords, // Admin users' pay, not shown to non-Admins
  };
};

export const listRuns = async ({ year }, viewer = null) => {
  const runs = await prisma.payrollRun.findMany({
    where: year ? { year } : {},
    orderBy: [{ year: 'desc' }, { month: 'desc' }],
    include: { approvedBy: { select: { email: true } } },
  });
  if (viewerIsAdmin(viewer)) return runs;
  const out = [];
  for (const run of runs) {
    const visible = await prisma.payrollRecord.findMany({ where: { payrollRunId: run.id, employee: { OR: [{ user: null }, { user: { role: { not: 'ADMIN' } } }] } }, select: { grossPay: true, netPay: true } });
    out.push({ ...run, ...sumRecords(visible) });
  }
  return out;
};

const assertDraft = (run) => {
  if (run.status === 'SUBMITTED') throw new ValidationError('This payroll is with an Admin for approval. Ask the Admin to send it back to make changes.', null, 'RUN_SUBMITTED');
  if (run.status !== 'DRAFT') throw new ValidationError('This payroll is locked. Reopen it to make changes.', null, 'RUN_LOCKED');
};

const adjustmentSchema = z.object({
  bonus: z.preprocess((v) => (v === '' || v == null ? 0 : Number(v)), z.number().min(0, 'Bonus cannot be negative').max(10000000)),
  extraDeduction: z.preprocess((v) => (v === '' || v == null ? 0 : Number(v)), z.number().min(0, 'Deduction cannot be negative').max(10000000)),
  note: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().max(300).optional()),
});

/** One-off bonus / extra deduction on a draft record (e.g. festival bonus, advance recovery). */
export const adjustRecord = async (recordId, body, req) => {
  const input = parse(adjustmentSchema, body);
  if ((input.bonus > 0 || input.extraDeduction > 0) && !input.note) {
    throw new ValidationError('Add a note explaining the bonus or deduction', null, 'NOTE_REQUIRED');
  }
  const record = await prisma.payrollRecord.findUnique({ where: { id: recordId }, include: { payrollRun: true, employee: { select: { employeeId: true } } } });
  if (record) {
    assertNotOwnRecord(req, record.employeeId, 'add a bonus or deduction to');
    await assertNotAdminRecord(req, record.employeeId);
  }
  if (!record) throw new NotFoundError('Payroll record not found');
  assertDraft(record.payrollRun);

  const structure = await prisma.salaryStructure.findUnique({ where: { employeeId: record.employeeId } });
  if (!structure) throw new ValidationError('Employee has no salary structure', null, 'NO_SALARY');
  const b = record.breakdown;
  const calc = calculatePay({ structure, basisDays: b.basisDays, payableDays: b.payableDays, lopDays: b.lopDays, bonus: input.bonus, extraDeduction: input.extraDeduction });
  const m = monthInfo(record.payrollRun.year, record.payrollRun.month);
  const data = recordData({
    employee: { id: record.employeeId },
    calc: { ...calc, lopFromLeave: b.lopFromLeave, lopFromAttendance: b.lopFromAttendance, joined: b.joined, exited: b.exited },
    adj: input,
  }, m, record.payrollRunId);

  const updated = await prisma.payrollRecord.update({ where: { id: recordId }, data });
  const all = await prisma.payrollRecord.findMany({ where: { payrollRunId: record.payrollRunId } });
  await prisma.payrollRun.update({ where: { id: record.payrollRunId }, data: totalsOf(all) });
  await createAuditLog(req.user.id, 'UPDATE', 'payroll_records', recordId,
    { bonus: b.bonus, extraDeduction: b.extraDeduction, net: record.netPay },
    { employee: record.employee.employeeId, month: m.ym, ...input, net: updated.netPay }, req);
  return updated;
};

export const approveRun = async (id, req) => {
  const run = await prisma.payrollRun.findUnique({ where: { id }, include: { _count: { select: { records: true } } } });
  if (!run) throw new NotFoundError('Payroll run not found');
  if (!['DRAFT', 'SUBMITTED'].includes(run.status)) assertDraft(run);
  if (!run._count.records) throw new ValidationError('There is nobody to pay in this run', null, 'EMPTY_RUN');
  const now = new Date();
  await prisma.$transaction([
    prisma.payrollRun.update({ where: { id }, data: { status: 'APPROVED', approvedById: req.user.id, approvedAt: now, lockedAt: now, reviewComment: null, reviewedAt: now } }),
    prisma.payrollRecord.updateMany({ where: { payrollRunId: id }, data: { status: 'APPROVED', processedAt: now } }),
  ]);
  await createAuditLog(req.user.id, 'APPROVE', 'payroll_runs', id, { status: 'DRAFT' },
    { status: 'APPROVED', month: `${run.year}-${pad(run.month)}`, totalNet: run.totalNet, employees: run.employeeCount }, req);
  if (run.submittedById && run.submittedById !== req.user.id) {
    await notifyUsers([run.submittedById], `Payroll for ${monthLabel(run)} was approved. You can now publish the payslips.`, '/payroll');
  }
  return getRun(id, viewerOf(req));
};

const monthLabel = (run) => new Date(Date.UTC(run.year, run.month - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const notifyUsers = async (userIds, message, link) => {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length) await prisma.notification.createMany({ data: ids.map((userId) => ({ userId, message, type: 'PAYROLL', link })) });
};

// HR: send a prepared draft to an Admin for approval
export const submitRun = async (id, req) => {
  const run = await prisma.payrollRun.findUnique({ where: { id }, include: { _count: { select: { records: true } } } });
  if (!run) throw new NotFoundError('Payroll run not found');
  if (run.status !== 'DRAFT') throw new ValidationError(`This payroll is already ${run.status.toLowerCase()}`, null, 'NOT_DRAFT');
  if (!run._count.records) throw new ValidationError('There is nobody to pay in this run', null, 'EMPTY_RUN');
  const now = new Date();
  await prisma.$transaction([
    prisma.payrollRun.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: now, submittedById: req.user.id, reviewComment: null } }),
    prisma.payrollRecord.updateMany({ where: { payrollRunId: id }, data: { status: 'PROCESSED' } }),
  ]);
  await createAuditLog(req.user.id, 'UPDATE', 'payroll_runs', id, { status: 'DRAFT' }, { status: 'SUBMITTED', month: `${run.year}-${pad(run.month)}` }, req);
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true, id: { not: req.user.id } }, select: { id: true } });
  await notifyUsers(admins.map((a) => a.id), `Payroll for ${monthLabel(run)} was submitted for your approval`, '/payroll');
  return getRun(id, viewerOf(req));
};

// Admin: send a submitted run back to HR with the reason
export const rejectRun = async (id, body, req) => {
  const { comment } = parse(z.object({ comment: z.string({ required_error: 'Explain what needs changing' }).trim().min(5, 'Explain what needs changing').max(500) }), body);
  const run = await prisma.payrollRun.findUnique({ where: { id } });
  if (!run) throw new NotFoundError('Payroll run not found');
  if (run.status !== 'SUBMITTED') throw new ValidationError('Only a submitted payroll can be sent back', null, 'NOT_SUBMITTED');
  const now = new Date();
  await prisma.$transaction([
    prisma.payrollRun.update({ where: { id }, data: { status: 'DRAFT', reviewComment: comment, reviewedAt: now } }),
    prisma.payrollRecord.updateMany({ where: { payrollRunId: id }, data: { status: 'DRAFT' } }),
  ]);
  await createAuditLog(req.user.id, 'REJECT', 'payroll_runs', id, { status: 'SUBMITTED' }, { status: 'DRAFT', comment, month: `${run.year}-${pad(run.month)}` }, req);
  await notifyUsers([run.submittedById], `Payroll for ${monthLabel(run)} was sent back: ${comment}`, '/payroll');
  return getRun(id, viewerOf(req));
};

// After approval: make the payslips visible to employees and tell them
export const publishRun = async (id, req) => {
  const run = await prisma.payrollRun.findUnique({ where: { id } });
  if (!run) throw new NotFoundError('Payroll run not found');
  if (!['APPROVED', 'PAID'].includes(run.status)) throw new ValidationError('Payslips can only be published after an Admin approves the payroll', null, 'NOT_APPROVED');
  if (run.publishedAt) throw new ValidationError('These payslips are already published', null, 'ALREADY_PUBLISHED');
  await prisma.payrollRun.update({ where: { id }, data: { publishedAt: new Date(), publishedById: req.user.id } });
  await createAuditLog(req.user.id, 'UPDATE', 'payroll_runs', id, { publishedAt: null }, { published: true, month: `${run.year}-${pad(run.month)}` }, req);
  const recs = await prisma.payrollRecord.findMany({ where: { payrollRunId: id }, select: { employee: { select: { userId: true } } } });
  await notifyUsers(recs.map((r) => r.employee.userId), `Your payslip for ${monthLabel(run)} is ready`, '/user/payslips');
  return getRun(id, viewerOf(req));
};

export const reopenRun = async (id, body, req) => {
  const { reason } = parse(z.object({ reason: z.string({ required_error: 'A reason is required' }).trim().min(5, 'Explain why the payroll is being reopened').max(300) }), body);
  const run = await prisma.payrollRun.findUnique({ where: { id } });
  if (!run) throw new NotFoundError('Payroll run not found');
  if (run.status === 'DRAFT') throw new ValidationError('This payroll is not locked', null, 'NO_CHANGE');
  if (run.status === 'SUBMITTED') throw new ValidationError('This payroll is waiting for approval; send it back instead', null, 'USE_SEND_BACK');
  if (run.status === 'PAID') throw new ValidationError('A paid payroll cannot be reopened', null, 'ALREADY_PAID');
  await prisma.$transaction([
    prisma.payrollRun.update({ where: { id }, data: { status: 'DRAFT', lockedAt: null, approvedAt: null, approvedById: null, publishedAt: null, publishedById: null, submittedAt: null } }),
    prisma.payrollRecord.updateMany({ where: { payrollRunId: id }, data: { status: 'DRAFT', processedAt: null } }),
  ]);
  await createAuditLog(req.user.id, 'UNLOCK', 'payroll_runs', id, { status: run.status, approvedAt: run.approvedAt }, { status: 'DRAFT', reason }, req);
  return getRun(id, viewerOf(req));
};

export const markPaid = async (id, req) => {
  const run = await prisma.payrollRun.findUnique({ where: { id } });
  if (!run) throw new NotFoundError('Payroll run not found');
  if (run.status !== 'APPROVED') throw new ValidationError('Approve the payroll before marking it paid', null, 'NOT_APPROVED');
  const now = new Date();
  await prisma.$transaction([
    prisma.payrollRun.update({ where: { id }, data: { status: 'PAID' } }),
    prisma.payrollRecord.updateMany({ where: { payrollRunId: id }, data: { status: 'PAID', paidAt: now } }),
  ]);
  await createAuditLog(req.user.id, 'UPDATE', 'payroll_runs', id, { status: 'APPROVED' }, { status: 'PAID' }, req);
  return getRun(id, viewerOf(req));
};

export const deleteDraft = async (id, req) => {
  const run = await prisma.payrollRun.findUnique({ where: { id } });
  if (!run) throw new NotFoundError('Payroll run not found');
  assertDraft(run);
  await prisma.payrollRun.delete({ where: { id } }); // records cascade
  await createAuditLog(req.user.id, 'DELETE', 'payroll_runs', id, { month: `${run.year}-${pad(run.month)}`, totalNet: run.totalNet }, null, req);
};

// ---------------------------------------------------------------------------
// Payslips
// ---------------------------------------------------------------------------

const payslipInclude = {
  payrollRun: { select: { month: true, year: true, status: true, approvedAt: true, publishedAt: true } },
  employee: {
    select: {
      id: true, employeeId: true, firstName: true, lastName: true, hireDate: true, bankName: true, bankAccountNumber: true,
      taxId: true, department: { select: { name: true } }, position: { select: { title: true } },
    },
  },
};

const maskAccount = (n) => (n ? `${'•'.repeat(Math.max(n.length - 4, 0))}${n.slice(-4)}` : null);

const presentPayslip = (r, company) => ({
  ...r,
  employee: { ...r.employee, bankAccountNumber: maskAccount(r.employee.bankAccountNumber) },
  company,
});

const companyInfo = async () => {
  const s = await getSettings(['company.name', 'company.address', 'company.logoUrl', 'company.currency']);
  return { name: s['company.name'], address: s['company.address'], logoUrl: s['company.logoUrl'], currency: s['company.currency'] };
};

/** Payslips are only visible once the run is approved. */
export const myPayslips = async (employeeId) => {
  const records = await prisma.payrollRecord.findMany({
    where: { employeeId, status: { in: ['APPROVED', 'PAID'] }, payrollRun: { publishedAt: { not: null } } },
    include: payslipInclude,
    orderBy: { payPeriodStart: 'desc' },
  });
  const company = await companyInfo();
  return records.map((r) => presentPayslip(r, company));
};

// isAdmin = payroll staff (Admin/HR) opening any payslip; adminViewer = the caller is an Admin user
export const getPayslip = async (recordId, { requesterEmployeeId, isAdmin, adminViewer = true }) => {
  const r = await prisma.payrollRecord.findUnique({ where: { id: recordId }, include: payslipInclude });
  if (!r) throw new NotFoundError('Payslip not found');
  if (isAdmin) {
    if (!adminViewer) {
      const owner = await prisma.employee.findUnique({ where: { id: r.employeeId }, select: { user: { select: { role: true } } } });
      if (owner?.user?.role === 'ADMIN') throw new NotFoundError('Payslip not found');
    }
  } else if (r.employeeId !== requesterEmployeeId || !['APPROVED', 'PAID'].includes(r.status) || !r.payrollRun?.publishedAt) {
    throw new NotFoundError('Payslip not found');
  }
  return presentPayslip(r, await companyInfo());
};

// ---------------------------------------------------------------------------
// Bank details & reports
// ---------------------------------------------------------------------------

const bankSchema = z.object({
  bankName: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(100).nullable().optional()),
  bankAccountNumber: z.preprocess((v) => (v === '' ? null : typeof v === 'string' ? v.replace(/\s/g, '') : v),
    z.string().regex(/^\d{6,18}$/, 'Account number must be 6 to 18 digits').nullable().optional()),
  bankBranch: z.preprocess((v) => (v === '' ? null : typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().max(50).nullable().optional()),
  taxId: z.preprocess((v) => (v === '' ? null : typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().max(20).nullable().optional()),
});

export const saveBankDetails = async (employeeId, body, req) => {
  const input = parse(bankSchema, body);
  const existing = await prisma.employee.findUnique({ where: { id: employeeId }, select: { bankName: true, bankAccountNumber: true, bankBranch: true, taxId: true, employeeId: true } });
  if (!existing) throw new NotFoundError('Employee not found');
  const updated = await prisma.employee.update({
    where: { id: employeeId }, data: { ...input, updatedById: req.user.id },
    select: { bankName: true, bankAccountNumber: true, bankBranch: true, taxId: true },
  });
  await createAuditLog(req.user.id, 'UPDATE', 'employees', employeeId,
    { bankName: existing.bankName, bankAccountNumber: maskAccount(existing.bankAccountNumber), bankBranch: existing.bankBranch, taxId: existing.taxId },
    { bankName: updated.bankName, bankAccountNumber: maskAccount(updated.bankAccountNumber), bankBranch: updated.bankBranch, taxId: updated.taxId, employee: existing.employeeId }, req);
  return updated;
};

export const yearlyReport = async (year, viewer = null) => {
  const runs = await listRuns({ year }, viewer);
  runs.sort((a, b) => a.month - b.month);
  return {
    year,
    months: runs.map((r) => ({ id: r.id, month: r.month, status: r.status, employees: r.employeeCount, gross: r.totalGross, deductions: r.totalDeductions, net: r.totalNet })),
    totals: {
      gross: round2(runs.reduce((s, r) => s + r.totalGross, 0)),
      deductions: round2(runs.reduce((s, r) => s + r.totalDeductions, 0)),
      net: round2(runs.reduce((s, r) => s + r.totalNet, 0)),
    },
  };
};
