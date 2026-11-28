// src/routes/employeeRoutes.js
//
//   GET    /api/employees                        list: search, departmentId, positionId, employmentStatus
//                                               (incl. WORKING), employmentType, hireDateFrom/To, paging
//   GET    /api/employees/export                 CSV of the filtered list
//   POST   /api/employees/import                 { rows: [...], dryRun: true|false }
//   GET    /api/employees/:id                    full profile (salary only with payroll.view)
//   POST   /api/employees                        create (ID generated). Optional { role, createLogin }:
//                                               role EMPLOYEE|MANAGER|HR|ADMIN (non-Employee: Admin only);
//                                               createLogin true also issues a temporary password
//   PUT    /api/employees/:id                    edit
//   POST   /api/employees/:id/deactivate         { reason }
//   POST   /api/employees/:id/reactivate         { reason }
//   POST   /api/employees/:id/exit               { lastWorkingDay, exitType, reason }
//   DELETE /api/employees/:id                    permanent delete, only when there is no history
//   PUT    /api/employees/:id/salary             salary structure
//   GET    /api/employees/:id/documents          list documents
//   POST   /api/employees/:id/documents          upload (multipart: file, title, documentType, ...)
//   GET    /api/employees/:id/documents/:docId/download
//   DELETE /api/employees/:id/documents/:docId
//   POST   /api/employees/:id/approve            enable login, issue temporary password
//   POST   /api/employees/:id/revoke-access      disable login
import express from 'express';
import { authenticate, authorizeEmployee, requirePermission } from '../middleware/auth.js';
import { ValidationError, AuthorizationError } from '../utils/errors.js';
import { can } from '../config/permissions.js';
import {
  listEmployees, getEmployeeProfile, createEmployee, updateEmployee, deactivateEmployee,
  reactivateEmployee, exitEmployee, deleteEmployeePermanently, saveSalaryStructure, salaryHistory, decideSalaryRevision,
  approveEmployee, revokeEmployeeAccess, salaryTotals, LOGIN_ROLES, WORKING_STATUSES,
} from '../services/employeeService.js';
import {
  handleUpload, listDocuments, uploadDocument, getDocumentForDownload, deleteDocument,
} from '../services/employeeDocumentService.js';
import { exportEmployeesCsv, importEmployees } from '../services/employeeImportExportService.js';
import { guardEmployee, redactSalary, canSeeSalaryOf, assertNotOwnRecord, isAdmin } from '../utils/guards.js';
import prisma from '../config/prisma.js';
import { myPersonalDetails, updateMyPersonalDetails } from '../services/selfService.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';

const router = express.Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['ACTIVE', 'PROBATION', 'ON_LEAVE', 'INACTIVE', 'TERMINATED', 'WORKING'];
const TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT'];

const int = (v, d, min, max) => {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? d : Math.min(max, Math.max(min, n));
};

// Validate list/export filters; invalid values are rejected rather than silently ignored
const readFilters = (q) => {
  const f = {};
  const str = (k) => (typeof q[k] === 'string' && q[k].trim() ? q[k].trim() : undefined);
  f.search = str('search');
  for (const k of ['departmentId', 'positionId']) {
    const v = str(k);
    if (v && !UUID.test(v)) throw new ValidationError(`Invalid ${k}`, null, 'INVALID_FILTER');
    f[k] = v;
  }
  const status = str('employmentStatus')?.toUpperCase();
  if (status && !STATUSES.includes(status)) throw new ValidationError('Invalid employment status', null, 'INVALID_FILTER');
  f.employmentStatus = status;
  const type = str('employmentType')?.toUpperCase();
  if (type && !TYPES.includes(type)) throw new ValidationError('Invalid employment type', null, 'INVALID_FILTER');
  f.employmentType = type;
  for (const k of ['hireDateFrom', 'hireDateTo']) {
    const v = str(k);
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ValidationError(`${k} must be YYYY-MM-DD`, null, 'INVALID_FILTER');
    f[k] = v;
  }
  return f;
};

const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

const viewOne = [authenticate, requirePermission('employees.view', 'employees.view.self'), authorizeEmployee];

// ---- list / export / import (static paths before /:id) ----

router.get('/', authenticate, requirePermission('employees.view'), wrap(async (req, res) => {
  const data = await listEmployees({
    page: int(req.query.page, 1, 1, 100000),
    limit: int(req.query.limit, 10, 1, 200),
    ...readFilters(req.query),
  });
  if (Array.isArray(data.employees)) data.employees = data.employees.map((e) => redactSalary(req, e));
  res.json({ status: 'success', data });
}));

router.get('/export', authenticate, requirePermission('employees.export'), wrap(async (req, res) => {
  const { csv } = await exportEmployeesCsv(readFilters(req.query), req);
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="employees-${stamp}.csv"`);
  res.send(csv);
}));

router.post('/import', authenticate, requirePermission('employees.import'), wrap(async (req, res) => {
  const result = await importEmployees(req.body?.rows, { dryRun: req.body?.dryRun !== false }, req);
  const status = !result.dryRun ? 201 : result.invalid ? 400 : 200;
  res.status(status).json({
    status: result.invalid ? 'error' : 'success',
    message: !result.dryRun
      ? `Imported ${result.created.length} employee(s)`
      : result.invalid
        ? `${result.invalid} of ${result.total} row(s) have problems. Nothing was imported.`
        : `All ${result.total} row(s) are valid and ready to import`,
    data: result,
  });
}));

// ---- single employee ----

// Self-service: my own limited personal details (before '/:id' so "me" is not read as an id)
router.get('/me/personal', authenticate, requirePermission('profile.update.own'), wrap(async (req, res) => {
  res.json({ status: 'success', data: { details: await myPersonalDetails(req) } });
}));
router.patch('/me/personal', authenticate, requirePermission('profile.update.own'), wrap(async (req, res) => {
  res.json({ status: 'success', message: 'Your details were updated', data: { details: await updateMyPersonalDetails(req.body, req) } });
}));

router.get('/:id', ...viewOne, wrap(async (req, res) => {
  const target = await prisma.employee.findUnique({ where: { id: req.params.id }, select: { user: { select: { role: true } } } });
  const includeSalary = canSeeSalaryOf(req, target?.user?.role);
  const employee = await getEmployeeProfile(req.params.id, { includeSalary });
  if (employee.salaryStructure) employee.salaryTotals = salaryTotals(employee.salaryStructure);
  // HR viewing salary data is sensitive: record it
  if (includeSalary && !isAdmin(req) && req.user.employee?.id !== req.params.id) {
    await createAuditLog(req.user.id, 'READ', 'salary_structures', req.params.id, null, { viewed: 'employee profile salary' }, req);
  }
  // Shape kept as { data: employee } for existing pages
  res.json({ status: 'success', data: redactSalary(req, employee) });
}));

router.post('/', authenticate, requirePermission('employees.create'), wrap(async (req, res) => {
  const { allowDuplicateName, employeeId, role, createLogin, ...body } = req.body || {}; // employeeId is always generated
  const loginRole = role ? String(role).toUpperCase() : 'EMPLOYEE';
  if (!LOGIN_ROLES.includes(loginRole)) throw new ValidationError('Choose a valid role', null, 'INVALID_ROLE');
  if (loginRole !== 'EMPLOYEE' && !can(req.user.role, 'users.assignRole')) {
    throw new AuthorizationError('Only an Admin can give a Manager, HR or Admin role.', null, 'ADMIN_APPROVAL_REQUIRED');
  }
  const wantsLogin = createLogin === true;
  if (wantsLogin) {
    if (!can(req.user.role, 'users.approveLogin')) throw new AuthorizationError('You cannot issue logins.', null, 'FORBIDDEN');
    if (body.employmentStatus && !WORKING_STATUSES.includes(body.employmentStatus)) {
      throw new ValidationError('Only current employees can be given a login. Untick "Create login now" or change the status.', null, 'NOT_WORKING');
    }
  }

  const employee = await createEmployee(body, req, { allowDuplicateName: allowDuplicateName === true, role: loginRole });

  // The employee is saved either way; if issuing the login fails it can be approved later from their profile
  let login = null;
  let loginError = null;
  if (wantsLogin) {
    try {
      login = await approveEmployee(employee.id, req);
    } catch (err) {
      loginError = err.message;
    }
  }
  res.status(201).json({
    status: 'success',
    message: login
      ? `Employee ${employee.employeeId} created with a ${loginRole.toLowerCase()} login.`
      : loginError
        ? `Employee ${employee.employeeId} created, but the login was not issued: ${loginError}`
        : `Employee ${employee.employeeId} created. Approve their login to give portal access.`,
    data: { employee, role: loginRole, credentials: login?.credentials || null, emailSent: !!login?.emailSent, loginError },
  });
}));

router.put('/:id', authenticate, requirePermission('employees.update'), guardEmployee(), wrap(async (req, res) => {
  if (req.body && 'baseSalary' in req.body) assertNotOwnRecord(req, req.params.id, 'change the salary on');
  const { allowDuplicateName, ...body } = req.body || {};
  const employee = await updateEmployee(req.params.id, body, req, { allowDuplicateName: allowDuplicateName === true });
  res.json({ status: 'success', message: 'Employee updated', data: employee });
}));

router.post('/:id/deactivate', authenticate, requirePermission('employees.deactivate'), guardEmployee({ self: 'deactivate, reactivate or exit' }), wrap(async (req, res) => {
  const employee = await deactivateEmployee(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Employee deactivated and login disabled', data: { employee } });
}));

router.post('/:id/reactivate', authenticate, requirePermission('employees.deactivate'), guardEmployee({ self: 'deactivate, reactivate or exit' }), wrap(async (req, res) => {
  const employee = await reactivateEmployee(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Employee reactivated. Use "Approve login" to give them portal access again.', data: { employee } });
}));

router.post('/:id/exit', authenticate, requirePermission('employees.deactivate'), guardEmployee({ self: 'deactivate, reactivate or exit' }), wrap(async (req, res) => {
  const employee = await exitEmployee(req.params.id, req.body, req);
  res.json({ status: 'success', message: 'Exit recorded and login disabled', data: { employee } });
}));

router.delete('/:id', authenticate, requirePermission('employees.delete'), wrap(async (req, res) => {
  await deleteEmployeePermanently(req.params.id, req);
  res.json({ status: 'success', message: 'Employee record deleted permanently' });
}));

router.put('/:id/salary', authenticate, requirePermission('payroll.manage'), guardEmployee({ self: 'change the salary on' }), wrap(async (req, res) => {
  const data = await saveSalaryStructure(req.params.id, req.body, req);
  res.json({ status: 'success', message: data.pendingApproval ? 'Sent to an Admin for approval (HR staff salary)' : 'Salary structure saved', data });
}));

// Salary history (every change, with its effective date)
router.get('/:id/salary/history', authenticate, requirePermission('payroll.view'), guardEmployee(), wrap(async (req, res) => {
  res.json({ status: 'success', data: { history: await salaryHistory(req.params.id) } });
}));

// Admin: approve / reject a pending salary change for an HR staff member
router.post('/:id/salary/revisions/:revisionId/decision', authenticate, requirePermission('payroll.approve'), wrap(async (req, res) => {
  const revision = await decideSalaryRevision(req.params.id, req.params.revisionId, req.body, req);
  res.json({ status: 'success', message: `Salary change ${revision.status === 'APPLIED' ? 'approved' : 'rejected'}`, data: { revision } });
}));

// ---- documents ----

router.get('/:id/documents', ...viewOne, wrap(async (req, res) => {
  res.json({ status: 'success', data: { documents: await listDocuments(req.params.id) } });
}));

router.post('/:id/documents', authenticate, requirePermission('employees.update'), guardEmployee(), handleUpload, wrap(async (req, res) => {
  const document = await uploadDocument(req.params.id, req.file, req.body, req);
  res.status(201).json({ status: 'success', message: 'Document uploaded', data: { document } });
}));

router.get('/:id/documents/:docId/download', ...viewOne, wrap(async (req, res) => {
  const { doc, stream } = await getDocumentForDownload(req.params.id, req.params.docId);
  res.setHeader('Content-Type', doc.mimeType);
  res.setHeader('Content-Length', doc.fileSize);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.fileName)}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`);
  stream.pipe(res);
}));

router.delete('/:id/documents/:docId', authenticate, requirePermission('employees.update'), guardEmployee(), wrap(async (req, res) => {
  await deleteDocument(req.params.id, req.params.docId, req);
  res.json({ status: 'success', message: 'Document deleted' });
}));

// ---- login ----

router.post('/:id/approve', authenticate, requirePermission('users.approveLogin'), guardEmployee({ self: 'approve the login on' }), wrap(async (req, res) => {
  const result = await approveEmployee(req.params.id, req);
  res.json({
    status: 'success',
    message: result.emailSent
      ? 'Login approved. The details were emailed to the employee.'
      : 'Login approved. Share the login details below with the employee.',
    data: result,
  });
}));

router.post('/:id/revoke-access', authenticate, requirePermission('users.approveLogin'), guardEmployee({ self: 'revoke the login on' }), wrap(async (req, res) => {
  await revokeEmployeeAccess(req.params.id, req);
  res.json({ status: 'success', message: 'Portal access revoked' });
}));

export default router;
