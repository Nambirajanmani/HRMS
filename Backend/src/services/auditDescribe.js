// Turns raw audit rows into readable sentences for the dashboard feed and the audit log page.

export const RESOURCE_LABELS = {
  employees: 'employee',
  departments: 'department',
  positions: 'designation',
  users: 'user account',
  attendance: 'attendance',
  leave_requests: 'leave request',
  leave_balances: 'leave balance',
  leave_policies: 'leave type',
  holidays: 'holiday',
  settings: 'settings',
  salary_structures: 'salary structure',
  payroll_runs: 'payroll run',
  payroll_records: 'payslip',
  documents: 'document',
  employee_documents: 'employee document',
  checklists: 'checklist',
  job_postings: 'job opening',
  candidates: 'candidate',
  interviews: 'interview',
  attendance_requests: 'attendance correction request',
  delegations: 'delegation',
  reports: 'report',
  audit_logs: 'audit log',
};

const VERBS = {
  CREATE: 'created',
  UPDATE: 'updated',
  DELETE: 'deleted',
  READ: 'viewed',
  APPROVE: 'approved',
  REJECT: 'rejected',
  LOCK: 'locked',
  UNLOCK: 'unlocked',
  LOGIN: 'signed in',
  LOGOUT: 'signed out',
  PASSWORD_CHANGE: 'changed the password of',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Best human label we can find in the stored values
const subjectOf = (v) => {
  if (!v || typeof v !== 'object') return null;
  if (v.firstName || v.lastName) return [v.firstName, v.lastName].filter(Boolean).join(' ');
  if (v.employeeName) return v.employeeName;
  if (v.name) return v.name;
  if (v.title) return v.title;
  if (v.email) return v.email;
  if (typeof v.month === 'string' && /^\d{4}-\d{2}$/.test(v.month)) {
    const [y, m] = v.month.split('-').map(Number);
    return `${MONTHS[m - 1]} ${y}`;
  }
  if (v.employeeId && typeof v.employeeId === 'string' && !/^[0-9a-f-]{36}$/.test(v.employeeId)) return v.employeeId;
  return null;
};

export const actorName = (user) => {
  if (!user) return 'System';
  const e = user.employee;
  return e ? `${e.firstName} ${e.lastName}` : user.email;
};

// Names for the records the logs point at, looked up in bulk: Map(resourceId -> label)
export const resolveSubjects = async (prisma, logs) => {
  const ids = (resource) => [...new Set(logs.filter((l) => l.resource === resource && l.resourceId).map((l) => l.resourceId))];
  const person = (e) => (e ? `${e.firstName} ${e.lastName}` : null);
  const nameSel = { firstName: true, lastName: true };
  const [employees, users, departments, positions, leave, holidays] = await Promise.all([
    prisma.employee.findMany({ where: { id: { in: [...ids('employees'), ...ids('checklists'), ...ids('salary_structures')] } }, select: { id: true, ...nameSel } }),
    prisma.user.findMany({ where: { id: { in: ids('users') } }, select: { id: true, email: true, employee: { select: nameSel } } }),
    prisma.department.findMany({ where: { id: { in: ids('departments') } }, select: { id: true, name: true } }),
    prisma.position.findMany({ where: { id: { in: ids('positions') } }, select: { id: true, title: true } }),
    prisma.leaveRequest.findMany({ where: { id: { in: ids('leave_requests') } }, select: { id: true, employee: { select: nameSel } } }),
    prisma.holiday.findMany({ where: { id: { in: ids('holidays') } }, select: { id: true, name: true } }),
  ]);
  return new Map([
    ...employees.map((e) => [e.id, person(e)]),
    ...users.map((u) => [u.id, person(u.employee) || u.email]),
    ...departments.map((d) => [d.id, d.name]),
    ...positions.map((p) => [p.id, p.title]),
    ...leave.map((l) => [l.id, `of ${person(l.employee)}`]),
    ...holidays.map((h) => [h.id, h.name]),
  ]);
};

export const describeAudit = (log, subjects = new Map()) => {
  const noun = RESOURCE_LABELS[log.resource] || log.resource.replace(/_/g, ' ');
  const verb = VERBS[log.action] || log.action.toLowerCase();
  if (log.action === 'LOGIN' || log.action === 'LOGOUT') return verb;
  if (log.action === 'PASSWORD_CHANGE' && log.userId && log.userId === log.resourceId) return 'changed their password';
  if (log.resource === 'settings') return `${verb} settings`;
  const subject = subjects.get(log.resourceId) || subjectOf(log.newValues) || subjectOf(log.oldValues);
  return `${verb} ${noun}${subject ? ` ${subject}` : ''}`;
};

// What changed, as [{ field, from, to }] — only fields present in both or added
export const diffAudit = (log) => {
  const before = log.oldValues && typeof log.oldValues === 'object' ? log.oldValues : {};
  const after = log.newValues && typeof log.newValues === 'object' ? log.newValues : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({ field: k, from: before[k] ?? null, to: after[k] ?? null }));
};
