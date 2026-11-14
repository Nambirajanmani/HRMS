// Shared helpers for the HTTP tests (started by tests/run.mjs)
import assert from 'node:assert/strict';

export const BASE = process.env.TEST_BASE_URL;
if (!BASE) throw new Error('Run the tests with "npm test" (tests/run.mjs), not directly.');

let counter = 0;
export const uid = () => `${Date.now().toString(36)}${(counter += 1)}`;

// fetch wrapper: returns { status, body, headers }; body is JSON when possible, else text
export const api = async (method, path, { token, body, raw } = {}) => {
  try {
    return await request(method, path, { token, body, raw })
  } catch (err) {
    throw new Error(`${method} ${path} failed: ${err.message}`)
  }
}

const request = async (method, path, { token, body, raw }) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && !raw && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* CSV or empty */ }
  return { status: res.status, body: parsed, headers: res.headers };
};

// Assert a status code and show the server's message when it differs
export const expectStatus = (res, status, context = '') => {
  assert.equal(res.status, status, `${context} expected HTTP ${status}, got ${res.status}: ${JSON.stringify(res.body).slice(0, 400)}`);
  return res.body;
};

export const login = async (email, password, role = 'admin') => {
  const res = await api('POST', '/auth/login', { body: { email, password, role } });
  expectStatus(res, 200, `login ${email}`);
  return res.body.data;
};

let adminSession;
export const adminToken = async () => {
  adminSession ||= await login(process.env.TEST_ADMIN_EMAIL, process.env.TEST_ADMIN_PASSWORD, 'admin');
  return adminSession.accessToken;
};

// ---- dates (company time zone = Asia/Kolkata by default) ----
export const pad = (n) => String(n).padStart(2, '0');
export const todayLocal = (timeZone = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const weekday = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
export const isWorkingDay = (ymd) => ![0, 6].includes(weekday(ymd)); // default weekly off: Sat, Sun
export const daysBetween = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };

// The calendar month before the current one
export const previousMonth = () => {
  const t = todayLocal();
  const firstThis = `${t.slice(0, 7)}-01`;
  const last = addDays(firstThis, -1);
  const first = `${last.slice(0, 7)}-01`;
  return { year: Number(first.slice(0, 4)), month: Number(first.slice(5, 7)), first, last, ym: first.slice(0, 7) };
};

// Next working day on or after ymd
export const nextWorkingDay = (ymd) => { let d = ymd; while (!isWorkingDay(d)) d = addDays(d, 1); return d; };

// ---- factories ----
export const createDepartment = async (token, name = `Dept ${uid()}`) => {
  const res = await api('POST', '/departments', { token, body: { name } });
  return expectStatus(res, 201, 'create department').data.department;
};

export const createEmployee = async (token, overrides = {}) => {
  const id = uid();
  const res = await api('POST', '/employees', {
    token,
    body: { firstName: 'Test', lastName: `Person ${id}`, email: `emp.${id}@example.com`, hireDate: '2025-01-06', ...overrides },
  });
  expectStatus(res, 201, 'create employee');
  return res.body.data.employee || res.body.data;
};

// Approve login and complete the forced first password change; returns { token, user, password }
export const approveAndLogin = async (token, employee) => {
  const approved = expectStatus(await api('POST', `/employees/${employee.id}/approve`, { token }), 200, 'approve login').data;
  const first = await login(approved.credentials.email, approved.credentials.password, 'employee');
  assert.equal(first.user.mustChangePassword, true, 'new login must be forced to change password');
  const newPassword = `Emp${uid()}9x`;
  const changed = expectStatus(await api('POST', '/auth/change-password', {
    token: first.accessToken, body: { currentPassword: approved.credentials.password, newPassword },
  }), 200, 'first password change').data;
  return { token: changed.accessToken, user: changed.user, password: newPassword, email: approved.credentials.email };
};

export const createLeaveType = async (token, overrides = {}) => {
  const res = await api('POST', '/leave-policies', {
    token, body: { name: `Leave ${uid()}`, leaveType: 'CASUAL', daysAllowed: 12, carryForward: false, isActive: true, ...overrides },
  });
  const body = expectStatus(res, 201, 'create leave type');
  return body.data.policy || body.data;
};

// A person (employee record + approved login) whose role is then changed by the Admin.
// Returns a session in that role; HR/Admin/Manager sign in on the admin portal.
export const createPersonWithRole = async (adminTok, role, overrides = {}) => {
  const e = await createEmployee(adminTok, overrides)
  const s = await approveAndLogin(adminTok, e)
  if (role === 'EMPLOYEE') return { ...s, employee: e }
  expectStatus(await api('PATCH', `/users/${s.user.id}/role`, { token: adminTok, body: { role } }), 200, `make ${role}`)
  const again = await login(s.email, s.password, role === 'EMPLOYEE' ? 'employee' : 'admin')
  return { token: again.accessToken, user: again.user, employee: e, email: s.email, password: s.password }
}
