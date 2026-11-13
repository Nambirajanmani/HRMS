// Functional input checks: empty, very long and invalid values must be refused with a clear 400,
// never accepted silently and never crash the server (500).
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, createDepartment, uid, todayLocal, addDays } from './helpers.mjs'

let admin
const LONG = 'x'.repeat(10000)

before(async () => { admin = await adminToken() })

const expect400 = async (method, path, body, label) => {
  const r = await api(method, path, { token: admin, body })
  assert.equal(r.status, 400, `${label}: expected 400, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`)
  assert.ok(typeof r.body.message === 'string' && r.body.message.length > 0, `${label}: needs a readable message`)
  return r.body
}

test('employee form: required, too long and malformed values', async () => {
  const base = { firstName: 'Val', lastName: 'Idation', email: `val.${uid()}@example.com`, hireDate: '2025-01-06' }
  const empty = await expect400('POST', '/employees', {}, 'empty body')
  assert.ok(Array.isArray(empty.errors) && empty.errors.length >= 1, 'field errors listed')
  await expect400('POST', '/employees', { ...base, firstName: '' }, 'blank first name')
  await expect400('POST', '/employees', { ...base, firstName: 'a'.repeat(51) }, '51-char first name')
  await expect400('POST', '/employees', { ...base, address: LONG }, '10,000-char address')
  await expect400('POST', '/employees', { ...base, email: 'not-an-email' }, 'bad email')
  await expect400('POST', '/employees', { ...base, hireDate: '2025-02-30' }, 'impossible date')
  await expect400('POST', '/employees', { ...base, phone: 'call me maybe' }, 'bad phone')
  await expect400('POST', '/employees', { ...base, baseSalary: -5 }, 'negative salary')
  await expect400('POST', '/employees', { ...base, employmentStatus: 'TERMINATED' }, 'lifecycle status on create')
  await expect400('POST', '/employees', { ...base, departmentId: 'not-a-uuid' }, 'bad department id')
})

test('employee: duplicate email refused; HTML in names is stored as plain text', async () => {
  const e = await createEmployee(admin, { firstName: '<b>Bold</b>' })
  const dup = await api('POST', '/employees', { token: admin, body: { firstName: 'A', lastName: 'B', email: e.email, hireDate: '2025-01-06' } })
  assert.ok([400, 409].includes(dup.status), `duplicate email -> ${dup.status}`)
  const got = expectStatus(await api('GET', `/employees/${e.id}`, { token: admin }), 200).data
  assert.equal((got.employee || got).firstName, '<b>Bold</b>', 'kept verbatim (React escapes it on display)')
})

test('employee: ID is generated and cannot be changed', async () => {
  const e = await createEmployee(admin)
  assert.match(e.employeeId, /^[A-Z]+-\d{3,}$/, `generated id ${e.employeeId}`)
  const r = await api('PUT', `/employees/${e.id}`, { token: admin, body: { employeeId: 'HACKED-1' } })
  const after = expectStatus(await api('GET', `/employees/${e.id}`, { token: admin }), 200).data
  assert.equal((after.employee || after).employeeId, e.employeeId, `employee ID changed (PUT returned ${r.status})`)
})

test('department form: blank, long, duplicate (any case), circular parent', async () => {
  await expect400('POST', '/departments', { name: '' }, 'blank name')
  await expect400('POST', '/departments', { name: 'd'.repeat(101) }, '101-char name')
  await expect400('POST', '/departments', { name: 'Ok', description: LONG }, 'long description')
  const d = await createDepartment(admin, `Finance ${uid()}`)
  const dup = await api('POST', '/departments', { token: admin, body: { name: d.name.toUpperCase() } })
  assert.ok([400, 409].includes(dup.status), `case-insensitive duplicate -> ${dup.status}`)
  const child = expectStatus(await api('POST', '/departments', { token: admin, body: { name: `Child ${uid()}`, parentId: d.id } }), 201).data.department
  const loop = await api('PUT', `/departments/${d.id}`, { token: admin, body: { name: d.name, parentId: child.id } })
  assert.equal(loop.status, 400, `circular parent -> ${loop.status}`)
})

test('designation form: min salary above max is refused', async () => {
  await expect400('POST', '/positions', { title: '' }, 'blank title')
  await expect400('POST', '/positions', { title: `Dev ${uid()}`, minSalary: 50000, maxSalary: 1000 }, 'min > max')
})

test('settings: invalid values and unknown keys are refused, valid ones saved', async () => {
  await expect400('PUT', '/settings', {}, 'no values object')
  await expect400('PUT', '/settings', { values: { 'security.passwordMinLength': 3 } }, 'password length below 8')
  await expect400('PUT', '/settings', { values: { 'attendance.workStart': '25:99' } }, 'bad time')
  await expect400('PUT', '/settings', { values: { 'attendance.weeklyOffDays': [0, 1, 2, 3, 4, 5, 6] } }, 'no working days')
  const unknown = await api('PUT', '/settings', { token: admin, body: { values: { 'made.up': 1 } } })
  assert.equal(unknown.status, 400, `unknown key -> ${unknown.status}`)
  expectStatus(await api('PUT', '/settings', { token: admin, body: { values: { 'company.name': 'Test Company Ltd' } } }), 200, 'valid setting')
})

test('holidays: bad date, blank name, duplicate date', async () => {
  await expect400('POST', '/holidays', { name: '', date: '2030-01-01' }, 'blank name')
  await expect400('POST', '/holidays', { name: 'X', date: '2030-13-01' }, 'bad date')
  expectStatus(await api('POST', '/holidays', { token: admin, body: { name: 'Founders Day', date: '2030-03-04' } }), 201)
  const dup = await api('POST', '/holidays', { token: admin, body: { name: 'Again', date: '2030-03-04' } })
  assert.ok([400, 409].includes(dup.status), `duplicate holiday date -> ${dup.status}`)
})

test('leave request: dates and reason are checked', async () => {
  const e = await createEmployee(admin)
  const types = expectStatus(await api('POST', '/leave-policies', { token: admin, body: { name: `Casual ${uid()}`, leaveType: 'CASUAL', daysAllowed: 5 } }), 201).data
  const policyId = (types.policy || types).id
  const start = addDays(todayLocal(), 10)
  const base = { employeeId: e.id, policyId, startDate: start, endDate: addDays(start, 1), reason: 'Family event' }
  await expect400('POST', '/leave', { ...base, endDate: addDays(start, -1) }, 'end before start')
  await expect400('POST', '/leave', { ...base, reason: '' }, 'missing reason')
  await expect400('POST', '/leave', { ...base, startDate: 'tomorrow' }, 'bad date')
  // (more than 30 days back is allowed for Admins by design; the Employee limit is checked in the workflow tests)
  await expect400('POST', '/leave', { ...base, endDate: addDays(start, 40) }, 'more days than the balance')
})

test('attendance correction: reason required, no future dates', async () => {
  const e = await createEmployee(admin)
  const day = addDays(todayLocal(), -1)
  await expect400('PUT', '/attendance/correct', { employeeId: e.id, date: day, status: 'PRESENT', checkIn: '09:30', checkOut: '18:00' }, 'no reason')
  await expect400('PUT', '/attendance/correct', { employeeId: e.id, date: addDays(todayLocal(), 2), status: 'PRESENT', reason: 'Forgot to check in' }, 'future date')
  await expect400('PUT', '/attendance/correct', { employeeId: e.id, date: day, status: 'PRESENT', checkIn: '18:00', checkOut: '09:00', reason: 'Forgot' }, 'check-out before check-in')
  await expect400('PUT', '/attendance/correct', { employeeId: e.id, date: '2024-01-02', status: 'PRESENT', reason: 'Before joining' }, 'before joining date')
})

test('payroll: current month and invalid months are refused', async () => {
  const t = todayLocal()
  await expect400('POST', '/payroll/runs', { year: Number(t.slice(0, 4)), month: Number(t.slice(5, 7)) }, 'month not finished')
  await expect400('POST', '/payroll/runs', { year: 2026, month: 13 }, 'month 13')
  await expect400('POST', '/payroll/runs', {}, 'missing year/month')
})

test('user accounts: invalid role and bad email', async () => {
  await expect400('POST', '/users', { email: 'nope', role: 'ADMIN' }, 'bad email')
  await expect400('POST', '/users', { email: `x.${uid()}@example.com`, role: 'SUPERUSER' }, 'unknown role')
})

test('robustness: malformed JSON, bad ids and unknown routes never return 500', async () => {
  const bad = await api('POST', '/departments', { token: admin, body: '{"name": ', raw: true })
  assert.ok(bad.status >= 400 && bad.status < 500, `malformed JSON -> ${bad.status}`)
  for (const path of ['/employees/not-a-uuid', '/departments/123', '/positions/abc', '/payroll/runs/zzz', '/leave/xyz', '/audit-logs/1']) {
    const r = await api('GET', path, { token: admin })
    assert.ok(r.status >= 400 && r.status < 500, `${path} -> ${r.status}`)
  }
  assert.equal((await api('GET', '/does-not-exist', { token: admin })).status, 404)
  const huge = await api('GET', `/employees?search=${'a'.repeat(5000)}`, { token: admin })
  assert.ok(huge.status < 500, `very long search -> ${huge.status}`)
})
