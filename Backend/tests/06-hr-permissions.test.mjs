// HR portal, Phase 1: the HR role may do HR work but none of the Admin-only actions,
// never acts on their own records, never touches Admin users' records, and sees only
// their own actions in the audit log. All checked on the server.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import {
  api, adminToken, expectStatus, createEmployee, createDepartment, approveAndLogin, login, uid,
  todayLocal, addDays, createLeaveType, nextWorkingDay,
} from './helpers.mjs'

const X = '00000000-0000-4000-8000-000000000000'
let admin, adminUserId
let hr // { token, user, employee, email, password }
let staff // a normal employee HR works on
let adminEmp // an employee record that belongs to an Admin user

// An employee whose login is then given another role; returns a fresh session in that role
const personWithRole = async (role, overrides = {}) => {
  const e = await createEmployee(admin, overrides)
  const s = await approveAndLogin(admin, e)
  expectStatus(await api('PATCH', `/users/${s.user.id}/role`, { token: admin, body: { role } }), 200, `make ${role}`)
  const again = await login(s.email, s.password, role.toLowerCase()) // role change signs them out; each role has its own portal
  return { token: again.accessToken, user: again.user, employee: e, email: s.email, password: s.password }
}

before(async () => {
  admin = await adminToken()
  adminUserId = expectStatus(await api('GET', '/auth/me', { token: admin }), 200).data.user.id
  const dept = await createDepartment(admin)
  hr = await personWithRole('HR', { departmentId: dept.id })
  staff = await createEmployee(admin, { departmentId: dept.id, baseSalary: 30000 })
  const ad = await personWithRole('ADMIN')
  adminEmp = ad.employee
  // give the Admin's record a salary so we can check HR cannot see it
  expectStatus(await api('PUT', `/employees/${adminEmp.id}/salary`, { token: admin, body: { basic: 90000, hra: 0, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 0, incomeTax: 0, otherDeductions: 0, effectiveFrom: '2025-01-06' } }), 200)
})

test('HR signs in on the Admin/HR portal and gets the HR permission set', async () => {
  const perms = hr.user.permissions
  for (const p of ['employees.create', 'departments.manage', 'attendance.manage', 'leave.approve', 'payroll.manage', 'reports.view', 'users.approveLogin', 'holidays.manage', 'leave.policies.manage']) {
    assert.ok(perms.includes(p), `HR should have ${p}`)
  }
  for (const p of ['settings.view', 'users.view', 'users.manage', 'users.assignRole', 'employees.delete', 'payroll.approve', 'leave.override', 'audit.view.all']) {
    assert.ok(!perms.includes(p), `HR must not have ${p}`)
  }
})

test('HR can do day-to-day HR work', async () => {
  const t = hr.token
  expectStatus(await api('GET', '/dashboard', { token: t }), 200, 'dashboard')
  expectStatus(await api('GET', '/employees', { token: t }), 200, 'employee list')
  const e = expectStatus(await api('POST', '/employees', { token: t, body: { firstName: 'Hired', lastName: `By HR ${uid()}`, email: `hrhire.${uid()}@example.com`, hireDate: '2025-02-03' } }), 201, 'add employee').data.employee
  expectStatus(await api('PUT', `/employees/${e.id}`, { token: t, body: { city: 'Coimbatore' } }), 200, 'edit employee')
  expectStatus(await api('POST', `/employees/${e.id}/approve`, { token: t }), 200, 'approve employee login')
  expectStatus(await api('POST', '/departments', { token: t, body: { name: `HR Dept ${uid()}` } }), 201, 'create department')
  expectStatus(await api('POST', '/positions', { token: t, body: { title: `HR Title ${uid()}` } }), 201, 'create designation')
  expectStatus(await api('GET', `/attendance/daily?date=${todayLocal()}`, { token: t }), 200, 'attendance')
  expectStatus(await api('PUT', '/attendance/correct', { token: t, body: { employeeId: staff.id, date: addDays(todayLocal(), -1), status: 'PRESENT', checkIn: '09:30', checkOut: '18:30', reason: 'Forgot to check in' } }), 200, 'correct someone else')
  expectStatus(await api('GET', '/leave', { token: t }), 200, 'leave list')
  await createLeaveType(t, { name: `HR Leave ${uid()}` })
  expectStatus(await api('POST', '/holidays', { token: t, body: { name: 'HR Holiday', date: '2031-05-01' } }), 201, 'holiday')
  expectStatus(await api('GET', '/payroll/runs', { token: t }), 200, 'payroll runs')
  expectStatus(await api('PUT', `/employees/${staff.id}/salary`, { token: t, body: { basic: 30000, hra: 5000, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 200, incomeTax: 0, otherDeductions: 0, effectiveFrom: '2025-01-06' } }), 200, 'salary structure')
  expectStatus(await api('GET', '/reports/headcount', { token: t }), 200, 'reports')
  expectStatus(await api('GET', '/reports/payroll', { token: t }), 200, 'payroll report')
})

test('HR is refused every Admin-only action, even by calling the API directly', async () => {
  const t = hr.token
  const wrong = []
  for (const [m, p, body] of [
    ['GET', '/settings'], ['PUT', '/settings', { values: { 'company.name': 'Hacked' } }], ['GET', '/settings/permissions'],
    ['GET', '/users'], ['GET', '/users/login-history'], ['POST', '/users', { email: `x.${uid()}@example.com`, role: 'ADMIN' }],
    ['PATCH', `/users/${adminUserId}/role`, { role: 'EMPLOYEE' }], ['POST', `/users/${adminUserId}/disable`, { reason: 'Trying it' }],
    ['POST', `/users/${adminUserId}/reset-password`], ['POST', `/users/${adminUserId}/lock`, { reason: 'Trying it' }],
    ['DELETE', `/employees/${staff.id}`],
    ['POST', `/payroll/runs/${X}/approve`], ['POST', `/payroll/runs/${X}/reopen`, { reason: 'Trying it' }], ['POST', `/payroll/runs/${X}/mark-paid`],
  ]) {
    const r = await api(m, p, { token: t, body })
    if (r.status !== 403) wrong.push(`${m} ${p} -> ${r.status}`)
  }
  assert.deepEqual(wrong, [])
  // Admin account untouched
  const me = expectStatus(await api('GET', '/auth/me', { token: admin }), 200).data.user
  assert.equal(me.role, 'ADMIN')
})

test('HR cannot act on their own records', async () => {
  const t = hr.token
  const own = hr.employee.id
  const yesterday = addDays(todayLocal(), -1)
  const checks = [
    ['PUT', '/attendance/correct', { employeeId: own, date: yesterday, status: 'PRESENT', checkIn: '09:30', checkOut: '18:30', reason: 'My own day' }, 'correct own attendance'],
    ['POST', '/attendance/revert', { employeeId: own, date: yesterday, reason: 'My own day' }, 'revert own attendance'],
    ['PUT', `/employees/${own}/salary`, { basic: 99999, hra: 0, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 0, incomeTax: 0, otherDeductions: 0, effectiveFrom: '2025-01-06' }, 'own salary structure'],
    ['PUT', `/employees/${own}`, { baseSalary: 999999 }, 'own salary field'],
    ['PUT', `/payroll/employees/${own}/bank`, { bankName: 'Mine', bankAccountNumber: '111122223333' }, 'own bank details'],
    ['POST', `/employees/${own}/deactivate`, { reason: 'Taking a break' }, 'deactivate self'],
    ['POST', `/employees/${own}/exit`, { lastWorkingDay: todayLocal(), reason: 'Leaving' }, 'exit self'],
    ['POST', `/employees/${own}/approve`, undefined, 'approve own login'],
  ]
  for (const [m, p, body, label] of checks) {
    const r = await api(m, p, { token: t, body })
    assert.equal(r.status, 403, `${label}: expected 403, got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`)
  }
  // Own leave balance and own leave decision
  const policy = await createLeaveType(admin, { name: `Own ${uid()}`, daysAllowed: 10 })
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year: Number(todayLocal().slice(0, 4)), employeeIds: [own] } }), 200)
  const bal = expectStatus(await api('GET', `/leave-balances?employeeId=${own}`, { token: admin }), 200).data.balances.find((b) => b.policyId === policy.id)
  assert.equal((await api('POST', `/leave-balances/${bal.id}/adjust`, { token: t, body: { delta: 5, reason: 'For myself' } })).status, 403, 'adjust own balance')
  const start = nextWorkingDay(addDays(todayLocal(), 20))
  const reqOwn = expectStatus(await api('POST', '/leave', { token: t, body: { policyId: policy.id, startDate: start, endDate: start, reason: 'Own leave' } }), 201, 'HR applies for own leave').data.request
  assert.equal((await api('POST', `/leave/${reqOwn.id}/decision`, { token: t, body: { action: 'APPROVE' } })).status, 403, 'approve own leave')
  // ...which an Admin can decide
  expectStatus(await api('POST', `/leave/${reqOwn.id}/decision`, { token: admin, body: { action: 'APPROVE' } }), 200, 'Admin decides HR leave')
})

test('HR cannot change, or see the salary of, an Admin user\'s record', async () => {
  const t = hr.token
  for (const [m, p, body] of [
    ['PUT', `/employees/${adminEmp.id}`, { city: 'Nowhere' }],
    ['POST', `/employees/${adminEmp.id}/deactivate`, { reason: 'Trying it' }],
    ['PUT', `/employees/${adminEmp.id}/salary`, { basic: 1, hra: 0, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 0, incomeTax: 0, otherDeductions: 0, effectiveFrom: '2025-01-06' }],
    ['PUT', `/payroll/employees/${adminEmp.id}/bank`, { bankName: 'X' }],
    ['POST', `/employees/${adminEmp.id}/revoke-access`],
  ]) {
    assert.equal((await api(m, p, { token: t, body })).status, 403, `${m} ${p}`)
  }
  const prof = expectStatus(await api('GET', `/employees/${adminEmp.id}`, { token: t }), 200).data
  assert.equal(prof.salaryHidden, true)
  assert.equal(prof.salaryStructure, undefined)
  assert.equal(prof.baseSalary, null)
  const list = expectStatus(await api('GET', '/employees?limit=200', { token: t }), 200).data.employees
  assert.equal(list.find((e) => e.id === adminEmp.id)?.baseSalary, null, 'salary hidden in the list too')
  // ...but HR does see ordinary employees' salary, and that view is logged
  const s = expectStatus(await api('GET', `/employees/${staff.id}`, { token: t }), 200).data
  assert.ok(s.salaryStructure, 'HR sees a normal employee\'s salary')
  const logs = expectStatus(await api('GET', `/audit-logs?resource=salary_structures&includeReads=true`, { token: t }), 200).data.logs
  assert.ok(logs.some((l) => l.action === 'READ' && l.resourceId === staff.id), 'HR salary view recorded')
  // Admin still sees everything
  assert.ok(expectStatus(await api('GET', `/employees/${adminEmp.id}`, { token: admin }), 200).data.salaryStructure)
})

test('HR sees only their own actions in the audit log; filters cannot widen it', async () => {
  const t = hr.token
  const mine = expectStatus(await api('GET', '/audit-logs?limit=100', { token: t }), 200).data.logs
  assert.ok(mine.length > 0)
  assert.ok(mine.every((l) => l.userId === hr.user.id), 'only HR\'s own entries')
  const asked = expectStatus(await api('GET', `/audit-logs?userId=${adminUserId}&limit=100`, { token: t }), 200).data.logs
  assert.ok(asked.every((l) => l.userId === hr.user.id), 'userId filter cannot show someone else')
  const adminEntry = expectStatus(await api('GET', `/audit-logs?userId=${adminUserId}&limit=1`, { token: admin }), 200).data.logs[0]
  assert.equal((await api('GET', `/audit-logs/${adminEntry.id}`, { token: t })).status, 404, 'cannot open an Admin entry')
  const meta = expectStatus(await api('GET', '/audit-logs/meta', { token: t }), 200).data
  assert.ok(meta.users.every((u) => u.id === hr.user.id))
  const csv = await api('GET', '/audit-logs/export', { token: t })
  assert.equal(csv.status, 200)
  assert.ok(!String(csv.body).includes(process.env.TEST_ADMIN_EMAIL), 'export has no Admin actions')
  const dash = expectStatus(await api('GET', '/dashboard', { token: t }), 200).data
  const hrName = `${hr.employee.firstName} ${hr.employee.lastName}`
  assert.ok(dash.recentActivity.every((a) => a.actor === hrName), 'dashboard activity is HR\'s own')
})

test('HR cannot override leave decisions or allow negative balances', async () => {
  const policy = await createLeaveType(admin, { name: `Ovr ${uid()}`, daysAllowed: 1 })
  const s = await approveAndLogin(admin, await createEmployee(admin))
  const start = nextWorkingDay(addDays(todayLocal(), 30))
  const r = expectStatus(await api('POST', '/leave', { token: s.token, body: { policyId: policy.id, startDate: start, endDate: start, reason: 'Trip' } }), 201).data.request
  expectStatus(await api('POST', `/leave/${r.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } }), 200, 'HR approves normally')
  assert.equal((await api('POST', `/leave/${r.id}/decision`, { token: hr.token, body: { action: 'REJECT', comment: 'Changed my mind' } })).status, 403, 'HR override refused')
  expectStatus(await api('POST', `/leave/${r.id}/decision`, { token: admin, body: { action: 'REJECT', comment: 'Admin override' } }), 200, 'Admin may override')
})
