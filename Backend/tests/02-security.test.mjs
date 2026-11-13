// Security: Admin screens and actions must be refused on the SERVER for logged-out users and Employees.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, approveAndLogin, login, uid, createDepartment } from './helpers.mjs'

const X = '00000000-0000-4000-8000-000000000000' // any well-formed id

// Every Admin-only endpoint (method, path). Employees must get 403; logged-out callers 401.
const ADMIN_ENDPOINTS = [
  ['GET', '/dashboard'], ['GET', '/reports'], ['GET', '/reports/headcount'], ['GET', '/reports/payroll/export'],
  ['GET', '/audit-logs'], ['GET', '/audit-logs/meta'], ['GET', '/audit-logs/export'], ['GET', `/audit-logs/${X}`],
  ['GET', '/employees'], ['GET', '/employees/export'], ['POST', '/employees/import'], ['POST', '/employees'],
  ['PUT', `/employees/${X}`], ['POST', `/employees/${X}/deactivate`], ['POST', `/employees/${X}/reactivate`],
  ['POST', `/employees/${X}/exit`], ['DELETE', `/employees/${X}`], ['PUT', `/employees/${X}/salary`],
  ['POST', `/employees/${X}/documents`], ['DELETE', `/employees/${X}/documents/${X}`],
  ['POST', `/employees/${X}/approve`], ['POST', `/employees/${X}/revoke-access`],
  ['GET', '/departments'], ['POST', '/departments'], ['PUT', `/departments/${X}`], ['PATCH', `/departments/${X}/status`],
  ['POST', `/departments/${X}/move-employees`], ['DELETE', `/departments/${X}`],
  ['GET', '/positions'], ['POST', '/positions'], ['PUT', `/positions/${X}`], ['DELETE', `/positions/${X}`],
  ['GET', '/users'], ['GET', '/users/login-history'], ['POST', '/users'], ['PATCH', `/users/${X}/role`],
  ['POST', `/users/${X}/reset-password`], ['POST', `/users/${X}/lock`], ['POST', `/users/${X}/unlock`],
  ['POST', `/users/${X}/disable`], ['POST', `/users/${X}/enable`],
  ['GET', '/attendance/daily'], ['GET', '/attendance/monthly'], ['PUT', '/attendance/correct'], ['POST', '/attendance/revert'],
  ['POST', '/attendance/resync'], ['GET', '/attendance/export'],
  ['GET', '/leave'], ['GET', '/leave/calendar'], ['POST', `/leave/${X}/decision`],
  ['GET', '/leave-balances'], ['POST', '/leave-balances/allocate'], ['POST', `/leave-balances/${X}/adjust`],
  ['POST', '/leave-policies'], ['PUT', `/leave-policies/${X}`], ['DELETE', `/leave-policies/${X}`],
  ['GET', '/settings'], ['PUT', '/settings'], ['GET', '/settings/permissions'],
  ['POST', '/holidays'], ['PUT', `/holidays/${X}`], ['DELETE', `/holidays/${X}`], ['POST', '/holidays/copy'],
  ['GET', '/payroll/runs'], ['POST', '/payroll/runs'], ['GET', `/payroll/runs/${X}`], ['POST', `/payroll/runs/${X}/approve`],
  ['POST', `/payroll/runs/${X}/reopen`], ['POST', `/payroll/runs/${X}/mark-paid`], ['DELETE', `/payroll/runs/${X}`],
  ['GET', `/payroll/runs/${X}/export`], ['PATCH', `/payroll/records/${X}`], ['GET', `/payroll/records/${X}/payslip`],
  ['PUT', `/payroll/employees/${X}/bank`], ['GET', '/payroll/reports/yearly'],
]

let admin
let empA // { token, user, ... } plus employee record
let empB

before(async () => {
  admin = await adminToken()
  const dept = await createDepartment(admin)
  const a = await createEmployee(admin, { departmentId: dept.id })
  const b = await createEmployee(admin, { departmentId: dept.id })
  empA = { ...(await approveAndLogin(admin, a)), employee: a }
  empB = { ...(await approveAndLogin(admin, b)), employee: b }
})

test('logged-out callers get 401 on every Admin endpoint', async () => {
  const wrong = []
  for (const [m, p] of ADMIN_ENDPOINTS) {
    const r = await api(m, p, { body: m === 'GET' ? undefined : {} })
    if (r.status !== 401) wrong.push(`${m} ${p} -> ${r.status}`)
  }
  assert.deepEqual(wrong, [])
})

test('Employees get 403 on every Admin endpoint', async () => {
  const wrong = []
  for (const [m, p] of ADMIN_ENDPOINTS) {
    const r = await api(m, p, { token: empA.token, body: m === 'GET' ? undefined : {} })
    if (r.status !== 403) wrong.push(`${m} ${p} -> ${r.status}`)
  }
  assert.deepEqual(wrong, [])
})

test('a forged or tampered token is rejected', async () => {
  const parts = empA.token.split('.')
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString())
  payload.role = 'ADMIN'
  const forged = [parts[0], Buffer.from(JSON.stringify(payload)).toString('base64url'), parts[2]].join('.')
  expectStatus(await api('GET', '/dashboard', { token: forged }), 401, 'forged role')
  expectStatus(await api('GET', '/auth/me', { token: 'not-a-token' }), 401, 'garbage token')
})

test('an Employee can only see their own records', async () => {
  const other = empB.employee.id
  expectStatus(await api('GET', `/employees/${empA.employee.id}`, { token: empA.token }), 200, 'own record')
  assert.ok([403, 404].includes((await api('GET', `/employees/${other}`, { token: empA.token })).status), 'other employee record')
  assert.ok([403, 404].includes((await api('GET', `/attendance/employee/${other}`, { token: empA.token })).status), 'other attendance')
  assert.ok([403, 404].includes((await api('GET', `/users/${empB.user.id}`, { token: empA.token })).status), 'other account')
  assert.ok([403, 404].includes((await api('GET', `/employees/${other}/documents`, { token: empA.token })).status), 'other documents')
  expectStatus(await api('POST', `/employees/time/checkin/${empB.user.id}`, { token: empA.token }), 403, 'check in someone else')
})

test('own profile view hides salary and bank fields', async () => {
  const me = expectStatus(await api('GET', `/users/${empA.user.id}`, { token: empA.token }), 200).data
  const text = JSON.stringify(me)
  assert.ok(!/bankAccountNumber|baseSalary|password/.test(text), 'sensitive fields must not be returned')
})

test('portals are separate: Admin cannot use the employee login and vice versa', async () => {
  const r1 = await api('POST', '/auth/login', { body: { email: process.env.TEST_ADMIN_EMAIL, password: process.env.TEST_ADMIN_PASSWORD, role: 'employee' } })
  assert.notEqual(r1.status, 200)
  const r2 = await api('POST', '/auth/login', { body: { email: empA.email, password: empA.password, role: 'admin' } })
  assert.notEqual(r2.status, 200)
})

test('self-registration cannot grant a role and needs Admin approval', async () => {
  const email = `self.${uid()}@example.com`
  const r = await api('POST', '/auth/register', { body: { email, password: 'Selfreg123', role: 'ADMIN', firstName: 'Self', lastName: 'Reg' } })
  assert.ok([200, 201].includes(r.status), `register: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`)
  const loginAsEmp = await api('POST', '/auth/login', { body: { email, password: 'Selfreg123', role: 'employee' } })
  assert.notEqual(loginAsEmp.status, 200, 'unapproved account must not log in')
  const loginAsAdmin = await api('POST', '/auth/login', { body: { email, password: 'Selfreg123', role: 'admin' } })
  assert.notEqual(loginAsAdmin.status, 200, 'requested ADMIN role must be ignored')
})

test('a new login must change its password before using anything else', async () => {
  const e = await createEmployee(admin)
  const approved = expectStatus(await api('POST', `/employees/${e.id}/approve`, { token: admin }), 200).data
  const s = await login(approved.credentials.email, approved.credentials.password, 'employee')
  expectStatus(await api('GET', '/leave/my-history', { token: s.accessToken }), 403, 'blocked until password change')
  expectStatus(await api('GET', '/auth/me', { token: s.accessToken }), 200, '/me still allowed')
  const weak = await api('POST', '/auth/change-password', { token: s.accessToken, body: { currentPassword: approved.credentials.password, newPassword: 'short' } })
  expectStatus(weak, 400, 'weak password')
})

test('repeated wrong passwords lock the account; Admin can unlock it', async () => {
  for (let i = 0; i < 5; i += 1) await api('POST', '/auth/login', { body: { email: empB.email, password: 'wrong-password-1', role: 'employee' } })
  const locked = await api('POST', '/auth/login', { body: { email: empB.email, password: empB.password, role: 'employee' } })
  assert.notEqual(locked.status, 200, 'correct password must be refused while locked')
  expectStatus(await api('POST', `/users/${empB.user.id}/unlock`, { token: admin }), 200, 'unlock')
  await login(empB.email, empB.password, 'employee')
})

test('refresh tokens rotate and cannot be reused; logout revokes them', async () => {
  const s = await login(empA.email, empA.password, 'employee')
  const r1 = expectStatus(await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } }), 200, 'first refresh')
  const reuse = await api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } })
  assert.equal(reuse.status, 401, 'old refresh token must not work again')
  const newRefresh = r1.data.refreshToken
  expectStatus(await api('POST', '/auth/logout', { token: r1.data.accessToken, body: { refreshToken: newRefresh } }), 200)
  assert.equal((await api('POST', '/auth/refresh', { body: { refreshToken: newRefresh } })).status, 401, 'revoked after logout')
})

test('the audit log cannot be edited or deleted through the API', async () => {
  const list = expectStatus(await api('GET', '/audit-logs?limit=1', { token: admin }), 200).data.logs
  const id = list[0].id
  for (const m of ['PUT', 'PATCH', 'DELETE']) {
    assert.equal((await api(m, `/audit-logs/${id}`, { token: admin, body: {} })).status, 404, `${m} audit entry`)
  }
  assert.equal((await api('DELETE', '/audit-logs/cleanup', { token: admin })).status, 404)
})

test('notifications are private to their owner', async () => {
  const mine = expectStatus(await api('GET', '/notifications', { token: empA.token }), 200).data
  assert.ok(Array.isArray(mine.notifications))
  const adminList = expectStatus(await api('GET', '/notifications?limit=1', { token: admin }), 200).data.notifications
  if (adminList[0]) {
    expectStatus(await api('PATCH', `/notifications/${adminList[0].id}/read`, { token: empA.token }), 404, "someone else's notification")
  }
})
