// Rules that depend on WHOSE record is being touched (a role list alone cannot express them).
//
//  1. Self-action: only an Admin may act on their own attendance, salary, bank details,
//     leave balance, deactivation or exit. Everyone else must ask an Admin.
//  2. Admin records: only an Admin may change, or see the salary of, an employee record
//     that belongs to an Admin user.
import prisma from '../config/prisma.js';
import { can } from '../config/permissions.js';
import { AuthorizationError } from './errors.js';

export const isAdmin = (req) => String(req.user?.role || '').toUpperCase() === 'ADMIN';

const SALARY_FIELDS = ['baseSalary', 'bankAccountNumber', 'bankName', 'bankBranch', 'taxId'];

export const assertNotOwnRecord = (req, employeeId, what) => {
  if (!isAdmin(req) && employeeId && req.user.employee?.id === employeeId) {
    throw new AuthorizationError(`You cannot ${what} your own record. Ask an Admin to do it.`, null, 'SELF_ACTION');
  }
};

const targetOf = (employeeId) => prisma.employee.findUnique({
  where: { id: employeeId },
  select: { id: true, userId: true, user: { select: { role: true } } },
});

export const assertNotAdminRecord = async (req, employeeId) => {
  if (isAdmin(req) || !employeeId) return;
  const target = await targetOf(employeeId);
  if (target?.user?.role === 'ADMIN') {
    throw new AuthorizationError('This employee record belongs to an Admin user and can only be changed by an Admin.', null, 'ADMIN_RECORD');
  }
};

/**
 * Express middleware for /employees/:id/... actions.
 *   guardEmployee()                         Admin users' records are Admin-only
 *   guardEmployee({ self: 'change the salary on' })   also refuses the caller's own record
 */
export const guardEmployee = ({ self = null, param = 'id' } = {}) => async (req, res, next) => {
  try {
    const employeeId = req.params[param];
    if (self) assertNotOwnRecord(req, employeeId, self);
    await assertNotAdminRecord(req, employeeId);
    next();
  } catch (err) {
    next(err);
  }
};

// May the caller see salary and bank details of an employee whose login has this role?
export const canSeeSalaryOf = (req, targetUserRole) =>
  can(req.user.role, 'payroll.view') && (isAdmin(req) || targetUserRole !== 'ADMIN');

// Remove salary / bank fields from an employee object the caller may not see
export const redactSalary = (req, employee) => {
  if (!employee) return employee;
  const own = req.user.employee?.id === employee.id;
  if (own || canSeeSalaryOf(req, employee.user?.role)) return employee;
  const copy = { ...employee };
  for (const f of SALARY_FIELDS) if (f in copy) copy[f] = null;
  delete copy.salaryStructure;
  delete copy.salaryTotals;
  delete copy.recentPayroll;
  copy.salaryHidden = true;
  return copy;
};
