// src/config/permissions.js
//
// Single source of truth for "which role may do which action".
// Routes use requirePermission('<key>') instead of hard-coding role names.
//
// Rules:
//  - The server enforces these; the frontend only uses them to hide/show UI.
//  - "*.own" / "*.self" permissions grant access to the caller's OWN records only;
//    the route handler is responsible for scoping the query to req.user.
//  - Some rules depend on WHO the record belongs to, which a role list cannot express.
//    Those live in src/utils/guards.js:
//      * nobody except an Admin may act on their own attendance, salary, leave balance or exit
//      * only an Admin may change or see the salary of an Admin user's employee record
//  - HR portal (2026-11): HR runs day-to-day HR work but not system settings, roles,
//    permanent deletion or final payroll approval. MANAGER gets team leave approval.

export const ROLES = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'];

const ADMIN = ['ADMIN'];
const ADMIN_HR = ['ADMIN', 'HR'];
const EVERYONE = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'];

export const PERMISSIONS = {
  // Dashboard, reports, audit
  'dashboard.view': ADMIN_HR,
  'reports.view': ADMIN_HR,
  'audit.view': ADMIN_HR,           // HR: their own actions only
  'audit.view.all': ADMIN,          // everyone's actions

  // Employees
  'employees.view': ADMIN_HR,       // list / view any employee
  'employees.view.self': EVERYONE,  // own employee record
  'employees.create': ADMIN_HR,
  'employees.update': ADMIN_HR,
  'employees.deactivate': ADMIN_HR, // deactivate / reactivate / exit
  'employees.delete': ADMIN,        // permanent delete (only records with no history)
  'employees.import': ADMIN_HR,
  'employees.export': ADMIN_HR,

  // Departments & designations
  'departments.view': ADMIN_HR,
  'departments.manage': ADMIN_HR,
  'positions.view': ADMIN_HR,
  'positions.manage': ADMIN_HR,

  // User accounts & roles
  'users.view': ADMIN,              // Users & Roles screen, login history
  'users.manage': ADMIN,            // create accounts, lock/unlock, disable, reset password
  'users.approveLogin': ADMIN_HR,   // approve / revoke an EMPLOYEE's portal login
  'users.assignRole': ADMIN,
  'users.self': EVERYONE,           // own profile & password change

  // Attendance
  'attendance.view': ADMIN_HR,      // everyone's attendance
  'attendance.view.own': EVERYONE,
  'attendance.manage': ADMIN_HR,    // add / correct / revert entries (never your own unless Admin)
  'attendance.checkin.self': EVERYONE,
  'attendance.regularize.self': EVERYONE, // ask HR to fix own attendance (missing check-out, wrong time)

  // Leave
  'leave.view': ADMIN_HR,           // all requests
  'leave.view.own': EVERYONE,
  'leave.request': EVERYONE,
  'profile.update.own': EVERYONE,   // own phone, address, emergency contact, marital status, bio (not name, job, pay or bank)
  'leave.approve': ADMIN_HR,        // final approval (never your own)
  'leave.override': ADMIN,          // decide without the manager step / allow negative balance
  'leave.approve.team': ['ADMIN', 'HR', 'MANAGER'], // first-level approval of your own direct reports' requests
  'leave.policies.view': EVERYONE,
  'leave.policies.manage': ADMIN_HR,
  'leave.balances.view': ADMIN_HR,
  'leave.balances.view.own': EVERYONE,
  'leave.balances.manage': ADMIN_HR,// allocate / adjust with reason (never your own unless Admin)

  // Holidays
  'holidays.view': EVERYONE,
  'holidays.manage': ADMIN_HR,

  // Payroll
  'payroll.view': ADMIN_HR,         // HR: everyone except Admin users' salaries
  'payroll.manage': ADMIN_HR,       // salary structures, run & recalculate payroll, adjustments
  'payroll.submit': ADMIN_HR,       // send a prepared run to Admin for approval
  'payroll.approve': ADMIN,         // final approval & lock, reopen, mark paid
  'payroll.payslip.own': EVERYONE,

  // Manager portal: everything below is limited on the server to the caller's own team
  // (src/utils/team.js). Admin and HR may use them too when they manage people.
  'team.view': ['ADMIN', 'HR', 'MANAGER'],              // team list, limited profiles, team attendance & calendar
  'team.attendance.approve': ['ADMIN', 'HR', 'MANAGER'], // decide the team's attendance correction requests
  'team.reports': ['ADMIN', 'HR', 'MANAGER'],           // team reports
  'team.delegate': ['ADMIN', 'HR', 'MANAGER'],          // nominate a stand-in while on leave

  // Recruitment
  'recruitment.view': ADMIN_HR,
  'recruitment.manage': ADMIN_HR,   // openings, candidates, interviews, hire

  // Settings (HR manages leave types and holidays through their own permissions above)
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
