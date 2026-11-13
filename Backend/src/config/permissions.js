// src/config/permissions.js
//
// Single source of truth for "which role may do which action".
// Routes use requirePermission('<key>') instead of hard-coding role names,
// so enabling the HR and Manager portals later is a matter of editing this file.
//
// Rules:
//  - The server enforces these; the frontend only uses them to hide/show UI.
//  - "*.own" / "*.self" permissions grant access to the caller's OWN records only;
//    the route handler is responsible for scoping the query to req.user.
//  - Admin-only for now. HR / MANAGER get entries when their portals are built.

export const ROLES = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'];

const ADMIN = ['ADMIN'];
const EVERYONE = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'];

export const PERMISSIONS = {
  // Dashboard, reports, audit
  'dashboard.view': ADMIN,
  'reports.view': ADMIN,
  'audit.view': ADMIN,

  // Employees
  'employees.view': ADMIN,          // list / view any employee
  'employees.view.self': EVERYONE,  // own employee record
  'employees.create': ADMIN,
  'employees.update': ADMIN,
  'employees.deactivate': ADMIN,    // deactivate / reactivate / exit
  'employees.import': ADMIN,
  'employees.export': ADMIN,

  // Departments & designations
  'departments.view': ADMIN,
  'departments.manage': ADMIN,
  'positions.view': ADMIN,
  'positions.manage': ADMIN,

  // User accounts & roles
  'users.view': ADMIN,
  'users.manage': ADMIN,            // create, lock/unlock, disable, reset password, approve login
  'users.assignRole': ADMIN,
  'users.self': EVERYONE,           // own profile & password change

  // Attendance
  'attendance.view': ADMIN,         // everyone's attendance
  'attendance.view.own': EVERYONE,
  'attendance.manage': ADMIN,       // add / correct / delete entries
  'attendance.checkin.self': EVERYONE,

  // Leave
  'leave.view': ADMIN,              // all requests
  'leave.view.own': EVERYONE,
  'leave.request': EVERYONE,
  'leave.approve': ADMIN,           // approve / reject / override
  'leave.policies.view': EVERYONE,
  'leave.policies.manage': ADMIN,
  'leave.balances.view': ADMIN,
  'leave.balances.view.own': EVERYONE,
  'leave.balances.manage': ADMIN,   // allocate / adjust with reason

  // Holidays
  'holidays.view': EVERYONE,
  'holidays.manage': ADMIN,

  // Payroll (Admin only until the HR portal exists)
  'payroll.view': ADMIN,
  'payroll.manage': ADMIN,          // salary structures, run payroll
  'payroll.approve': ADMIN,         // approve & lock a month
  'payroll.payslip.own': EVERYONE,

  // Settings
  'settings.view': ADMIN,
  'settings.manage': ADMIN,

  // Notifications
  'notifications.own': EVERYONE,
};

export const can = (role, permission) => {
  const allowed = PERMISSIONS[permission];
  if (!allowed) return false; // unknown permission = deny
  return allowed.includes(String(role || '').toUpperCase());
};

export const permissionsForRole = (role) =>
  Object.keys(PERMISSIONS).filter((p) => can(role, p));
