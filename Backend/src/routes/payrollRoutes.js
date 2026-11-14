// src/routes/payrollRoutes.js  (mounted at /api/payroll)
//   GET    /api/payroll/runs?year                     list runs
//   POST   /api/payroll/runs                          { year, month } create or recalculate the draft
//   GET    /api/payroll/runs/:id                      run with records, warnings, department cost
//   POST   /api/payroll/runs/:id/approve              approve & lock the month
//   POST   /api/payroll/runs/:id/reopen               { reason }
//   POST   /api/payroll/runs/:id/mark-paid
//   DELETE /api/payroll/runs/:id                      delete a draft
//   GET    /api/payroll/runs/:id/export?type=bank|summary   CSV
//   PATCH  /api/payroll/records/:id                   { bonus, extraDeduction, note }  (draft only)
//   GET    /api/payroll/records/:id/payslip           Admin: any payslip
//   GET    /api/payroll/payslips/my                   employee: own approved payslips
//   GET    /api/payroll/payslips/my/:id               employee: one own payslip
//   PUT    /api/payroll/employees/:id/bank            bank details for salary transfer
//   GET    /api/payroll/reports/yearly?year
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { ValidationError } from '../utils/errors.js';
import { guardEmployee } from '../utils/guards.js';
import {
  runPayroll, getRun, listRuns, adjustRecord, approveRun, reopenRun, markPaid, deleteDraft, submitRun, rejectRun, publishRun,
  myPayslips, getPayslip, saveBankDetails, yearlyReport,
} from '../services/payrollService.js';

const router = express.Router();
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };
const view = requirePermission('payroll.view');
// Only an Admin sees Admin users' pay (records, totals, exports, payslips, yearly figures)
const viewer = (req) => ({ isAdmin: String(req.user.role).toUpperCase() === 'ADMIN' });
const manage = requirePermission('payroll.manage');

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => `﻿${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

router.get('/runs', authenticate, view, wrap(async (req, res) => {
  const year = req.query.year ? parseInt(req.query.year, 10) : undefined;
  res.json({ status: 'success', data: { runs: await listRuns({ year }, viewer(req)) } });
}));

router.post('/runs', authenticate, manage, wrap(async (req, res) => {
  const run = await runPayroll(req.body, req);
  res.status(201).json({ status: 'success', message: `Payroll calculated for ${run.employeeCount} employee(s)`, data: { run } });
}));

router.get('/runs/:id', authenticate, view, wrap(async (req, res) => {
  res.json({ status: 'success', data: { run: await getRun(req.params.id, viewer(req)) } });
}));

// HR: send the prepared month to an Admin
router.post('/runs/:id/submit', authenticate, requirePermission('payroll.submit'), wrap(async (req, res) => {
  const run = await submitRun(req.params.id, req);
  res.json({ status: 'success', message: 'Sent to an Admin for approval', data: { run: await getRun(run.id, viewer(req)) } });
}));

// Admin: send a submitted month back with the reason
router.post('/runs/:id/send-back', authenticate, requirePermission('payroll.approve'), wrap(async (req, res) => {
  const run = await rejectRun(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Sent back for changes', data: { run } });
}));

// After approval: make payslips visible to employees
router.post('/runs/:id/publish', authenticate, requirePermission('payroll.submit'), wrap(async (req, res) => {
  const run = await publishRun(req.params.id, req);
  res.json({ status: 'success', message: 'Payslips published', data: { run: await getRun(run.id, viewer(req)) } });
}));

router.post('/runs/:id/approve', authenticate, requirePermission('payroll.approve'), wrap(async (req, res) => {
  const run = await approveRun(req.params.id, req);
  res.json({ status: 'success', message: 'Payroll approved. The month is locked and payslips are visible to employees.', data: { run } });
}));

router.post('/runs/:id/reopen', authenticate, requirePermission('payroll.approve'), wrap(async (req, res) => {
  const run = await reopenRun(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Payroll reopened as a draft. Payslips are hidden until it is approved again.', data: { run } });
}));

router.post('/runs/:id/mark-paid', authenticate, requirePermission('payroll.approve'), wrap(async (req, res) => {
  const run = await markPaid(req.params.id, req);
  res.json({ status: 'success', message: 'Payroll marked as paid', data: { run } });
}));

router.delete('/runs/:id', authenticate, manage, wrap(async (req, res) => {
  await deleteDraft(req.params.id, req);
  res.json({ status: 'success', message: 'Draft payroll deleted' });
}));

router.get('/runs/:id/export', authenticate, view, wrap(async (req, res) => {
  const run = await getRun(req.params.id, viewer(req));
  const ym = `${run.year}-${String(run.month).padStart(2, '0')}`;
  let rows;
  if (req.query.type === 'bank') {
    if (run.status === 'DRAFT') throw new ValidationError('Approve the payroll before exporting the bank file', null, 'NOT_APPROVED');
    rows = [['Employee ID', 'Name', 'Bank', 'Account number', 'IFSC / Branch', 'Amount', 'Narration']];
    for (const r of run.records) {
      if (r.netPay <= 0) continue;
      rows.push([r.employee.employeeId, `${r.employee.firstName} ${r.employee.lastName}`, r.employee.bankName,
        r.employee.bankAccountNumber, r.employee.bankBranch, r.netPay.toFixed(2), `Salary ${ym}`]);
    }
  } else {
    rows = [['Employee ID', 'Name', 'Department', 'Basis days', 'Paid days', 'LOP days', 'Basic', 'Allowances', 'Bonus',
      'Gross', 'PF', 'Professional tax', 'Income tax', 'Other deductions', 'Total deductions', 'Net pay', 'Note']];
    for (const r of run.records) {
      const d = (key) => r.breakdown?.deductions?.find((x) => x.key === key)?.amount || 0;
      rows.push([r.employee.employeeId, `${r.employee.firstName} ${r.employee.lastName}`, r.employee.department?.name,
        r.workingDays, r.paidDays, r.lopDays, r.baseSalary, r.allowances, r.bonuses, r.grossPay,
        d('providentFund'), d('professionalTax'), d('incomeTax'), d('otherDeductions') + d('extraDeduction'),
        (r.grossPay - r.netPay).toFixed(2), r.netPay, r.adjustmentNote]);
    }
    rows.push([]);
    rows.push(['', 'TOTAL', '', '', '', '', '', '', '', run.totalGross, '', '', '', '', run.totalDeductions, run.totalNet]);
  }
  await createAuditLog(req.user.id, 'READ', 'payroll_runs', run.id, null, { export: req.query.type || 'summary', month: ym }, req);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="payroll-${ym}-${req.query.type === 'bank' ? 'bank' : 'summary'}.csv"`);
  res.send(toCsv(rows));
}));

router.patch('/records/:id', authenticate, manage, wrap(async (req, res) => {
  const record = await adjustRecord(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Adjustment saved', data: { record } });
}));

router.get('/records/:id/payslip', authenticate, view, wrap(async (req, res) => {
  res.json({ status: 'success', data: { payslip: await getPayslip(req.params.id, { isAdmin: true, adminViewer: viewer(req).isAdmin }) } });
}));

router.get('/payslips/my', authenticate, requirePermission('payroll.payslip.own'), wrap(async (req, res) => {
  if (!req.user.employee?.id) return res.json({ status: 'success', data: { payslips: [] } });
  res.json({ status: 'success', data: { payslips: await myPayslips(req.user.employee.id) } });
}));

router.get('/payslips/my/:id', authenticate, requirePermission('payroll.payslip.own'), wrap(async (req, res) => {
  res.json({ status: 'success', data: { payslip: await getPayslip(req.params.id, { requesterEmployeeId: req.user.employee?.id, isAdmin: false }) } });
}));

router.put('/employees/:id/bank', authenticate, manage, guardEmployee({ self: 'change the bank details on' }), wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Bank details saved', data: { bank: await saveBankDetails(req.params.id, req.body, req) } });
}));

router.get('/reports/yearly', authenticate, view, wrap(async (req, res) => {
  const year = parseInt(req.query.year, 10) || new Date().getFullYear();
  res.json({ status: 'success', data: await yearlyReport(year, viewer(req)) });
}));

export default router;
