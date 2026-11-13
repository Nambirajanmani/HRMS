// src/services/employeeImportExportService.js
//
// Export: CSV of the (filtered) employee list. Opens directly in Excel / Google Sheets.
// Import: rows parsed from a CSV by the browser are sent as JSON. A dry run validates every
// row and reports problems per row; the real import is all-or-nothing on validation
// (nothing is created if any row is invalid). Imported employees get locked logins,
// exactly like employees added by hand.
import prisma from '../config/prisma.js';
import { ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { buildListWhere, validateNewEmployee, createEmployee, WORKING_STATUSES } from './employeeService.js';

export const MAX_IMPORT_ROWS = 500;

export const IMPORT_COLUMNS = [
  'firstName', 'lastName', 'email', 'phone', 'hireDate', 'employmentType', 'employmentStatus',
  'department', 'designation', 'managerEmail', 'dateOfBirth', 'gender', 'maritalStatus',
  'address', 'city', 'state', 'country', 'zipCode',
  'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation',
];

const EXPORT_COLUMNS = [
  ['Employee ID', (e) => e.employeeId],
  ['First name', (e) => e.firstName],
  ['Last name', (e) => e.lastName],
  ['Email', (e) => e.email],
  ['Phone', (e) => e.phone],
  ['Department', (e) => e.department?.name],
  ['Designation', (e) => e.position?.title],
  ['Manager', (e) => (e.manager ? `${e.manager.firstName} ${e.manager.lastName}` : '')],
  ['Employment type', (e) => e.employmentType],
  ['Status', (e) => e.employmentStatus],
  ['Joining date', (e) => e.hireDate?.toISOString().slice(0, 10)],
  ['Exit date', (e) => e.terminationDate?.toISOString().slice(0, 10)],
  ['Date of birth', (e) => e.dateOfBirth?.toISOString().slice(0, 10)],
  ['Gender', (e) => e.gender],
  ['City', (e) => e.city],
  ['State', (e) => e.state],
  ['Country', (e) => e.country],
  ['Portal login', (e) => (e.user?.isActive ? 'Approved' : 'Not approved')],
];

// Quote for CSV and neutralise spreadsheet formulas (a cell starting with = + - @ would execute in Excel)
const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const exportEmployeesCsv = async (filters, req) => {
  const employees = await prisma.employee.findMany({
    where: buildListWhere(filters),
    orderBy: { employeeId: 'asc' },
    include: {
      department: { select: { name: true } },
      position: { select: { title: true } },
      manager: { select: { firstName: true, lastName: true } },
      user: { select: { isActive: true } },
    },
  });
  const lines = [
    EXPORT_COLUMNS.map(([h]) => csvCell(h)).join(','),
    ...employees.map((e) => EXPORT_COLUMNS.map(([, get]) => csvCell(get(e))).join(',')),
  ];
  await createAuditLog(req.user.id, 'READ', 'employees', null, null, { export: 'csv', rows: employees.length, filters }, req);
  // BOM so Excel opens UTF-8 names correctly
  return { csv: `﻿${lines.join('\r\n')}\r\n`, count: employees.length };
};

const lc = (s) => String(s || '').trim().toLowerCase();

/**
 * Turn spreadsheet rows (names, emails) into the IDs the employee service expects.
 */
const resolveRows = async (rows) => {
  const [departments, positions, managers] = await Promise.all([
    prisma.department.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    prisma.position.findMany({ where: { isActive: true }, select: { id: true, title: true, departmentId: true } }),
    prisma.employee.findMany({ where: { employmentStatus: { in: WORKING_STATUSES } }, select: { id: true, email: true } }),
  ]);
  const deptByName = new Map(departments.map((d) => [lc(d.name), d]));
  const managerByEmail = new Map(managers.map((m) => [lc(m.email), m]));

  return rows.map((raw) => {
    const errors = [];
    const row = Object.fromEntries(Object.entries(raw || {}).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
    const data = { ...row };
    delete data.department; delete data.designation; delete data.managerEmail;
    for (const k of ['employmentType', 'employmentStatus', 'gender', 'maritalStatus']) {
      if (data[k]) data[k] = String(data[k]).toUpperCase().replace(/[\s-]+/g, '_');
    }

    if (row.department) {
      const d = deptByName.get(lc(row.department));
      if (d) data.departmentId = d.id;
      else errors.push(`Department "${row.department}" not found`);
    }
    if (row.designation) {
      const matches = positions.filter((p) => lc(p.title) === lc(row.designation));
      const p = matches.find((m) => m.departmentId === data.departmentId) || matches[0];
      if (p) data.positionId = p.id;
      else errors.push(`Designation "${row.designation}" not found`);
    }
    if (row.managerEmail) {
      const m = managerByEmail.get(lc(row.managerEmail));
      if (m) data.managerId = m.id;
      else errors.push(`Manager "${row.managerEmail}" is not a current employee`);
    }
    return { data, errors };
  });
};

export const importEmployees = async (rows, { dryRun = true } = {}, req) => {
  if (!Array.isArray(rows) || rows.length === 0) throw new ValidationError('The file has no rows', null, 'EMPTY_IMPORT');
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new ValidationError(`Import at most ${MAX_IMPORT_ROWS} rows at a time`, null, 'TOO_MANY_ROWS');
  }

  const resolved = await resolveRows(rows);
  const seenEmails = new Map();
  const results = [];

  for (let i = 0; i < resolved.length; i += 1) {
    const { data, errors } = resolved[i];
    const rowNumber = i + 2; // +1 for header, +1 for 1-based numbering as shown in Excel
    const email = lc(data.email);
    if (email) {
      if (seenEmails.has(email)) errors.push(`Same email as row ${seenEmails.get(email)}`);
      else seenEmails.set(email, rowNumber);
    }
    {
      // Run the field rules even when a name lookup failed, so every problem in the row shows at once
      try {
        await validateNewEmployee(data);
      } catch (err) {
        if (err instanceof ValidationError) {
          errors.push(...(Array.isArray(err.details) && err.details.length ? err.details.map((d) => `${d.field ? `${d.field}: ` : ''}${d.message}`) : [err.message]));
        } else throw err;
      }
    }
    results.push({ row: rowNumber, name: `${data.firstName || ''} ${data.lastName || ''}`.trim(), email: data.email, errors });
  }

  const invalid = results.filter((r) => r.errors.length);
  if (dryRun || invalid.length) {
    return { dryRun: true, total: results.length, valid: results.length - invalid.length, invalid: invalid.length, results, created: [] };
  }

  const created = [];
  for (let i = 0; i < resolved.length; i += 1) {
    const employee = await createEmployee(resolved[i].data, req);
    created.push({ row: i + 2, id: employee.id, employeeId: employee.employeeId, name: `${employee.firstName} ${employee.lastName}` });
  }
  await createAuditLog(req.user.id, 'CREATE', 'employees', null, null, { import: 'csv', created: created.length }, req);
  return { dryRun: false, total: results.length, valid: results.length, invalid: 0, results, created };
};
