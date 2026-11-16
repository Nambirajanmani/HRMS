// Manager portal, Phase 6: My Work. A Manager uses the portal as an employee (own attendance,
// leave, payslips, limited personal details) and their own requests never land in their team inbox.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { api, adminToken, expectStatus, createDepartment, uid, todayLocal, addDays, nextWorkingDay, createLeaveType, createPersonWithRole } from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
let admin, boss, mgr, e1, casual
const t = todayLocal()
const year = Number(t.slice(0, 4))

before(async () => {
  admin = await adminToken()
  const dept = await createDepartment(admin, `MyWork ${uid()}`)
  boss = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  mgr = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id, managerId: boss.employee.id })
  e1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  casual = await createLeaveType(admin, { name: `Casual ${uid()}`, daysAllowed: 10 })
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year } }), 200)
})
after(async () => { await db.$disconnect() })

test('own leave goes to HR, not to the manager above or the team inbox', async () => {
  const D = nextWorkingDay(addDays(t, 20))
  const r = expectStatus(await api('POST', '/leave', { token: mgr.token, body: { policyId: casual.id, startDate: D, endDate: D, reason: 'Personal' } }), 201).data.request
  assert.equal(r.stage, 'HR')
  assert.equal(r.approverEmployeeId, null)
  for (const s of [mgr, boss]) {
    const inbox = expectStatus(await api('GET', '/leave/team', { token: s.token }), 200).data.requests
    assert.ok(!inbox.some((x) => x.id === r.id), 'never in a manager inbox')
  }
  const mine = expectStatus(await api('GET', '/leave/my-history', { token: mgr.token }), 200).data.requests
  assert.ok(mine.some((x) => x.id === r.id))
  const teamLeave = expectStatus(await api('POST', '/leave', { token: e1.token, body: { policyId: casual.id, startDate: D, endDate: D, reason: 'Trip' } }), 201).data.request
  const again = expectStatus(await api('GET', '/leave/my-history', { token: mgr.token }), 200).data.requests
  assert.ok(!again.some((x) => x.id === teamLeave.id), 'my history is mine only')
  const bal = expectStatus(await api('GET', '/leave-balances/my', { token: mgr.token }), 200)
  assert.ok(JSON.stringify(bal).includes(casual.name))
})

test('own attendance correction goes to HR and stays out of my team queue', async () => {
  const day = addDays(t, -1)
  const r = expectStatus(await api('POST', '/attendance-requests', { token: mgr.token, body: { date: day, type: 'MISSING_CHECKOUT', checkIn: '09:00', checkOut: '18:00', reason: 'Forgot to check out' } }), 201).data.request
  assert.equal(r.stage, 'HR')
  const queue = expectStatus(await api('GET', '/team/attendance-requests', { token: mgr.token }), 200).data.requests
  assert.ok(!queue.some((x) => x.id === r.id))
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgr.token, body: { action: 'APPROVE' } })).status, 403, 'cannot approve my own')
})

test('own attendance and payslips; nobody else\'s', async () => {
  expectStatus(await api('GET', `/employees/time/${mgr.user.id}`, { token: mgr.token }), 200)
  assert.equal((await api('GET', `/employees/time/${e1.user.id}`, { token: mgr.token })).status, 403)
  const ps = expectStatus(await api('GET', '/payroll/payslips/my', { token: mgr.token }), 200).data.payslips
  assert.ok(Array.isArray(ps))
})

test('limited personal details: contact, address, emergency contact only', async () => {
  const before = expectStatus(await api('GET', '/employees/me/personal', { token: mgr.token }), 200).data.details
  assert.equal(before.id, mgr.employee.id)
  const res = expectStatus(await api('PATCH', '/employees/me/personal', { token: mgr.token, body: { phone: '+91 98765 43210', city: 'Chennai', emergencyContactName: 'A. Kumar', emergencyContactPhone: '9876500000', emergencyContactRelation: 'Brother', maritalStatus: 'MARRIED' } }), 200).data.details
  assert.equal(res.city, 'Chennai')
  assert.equal(res.maritalStatus, 'MARRIED')
  const log = await db.auditLog.findFirst({ where: { resourceId: mgr.employee.id, action: 'UPDATE', userId: mgr.user.id }, orderBy: { timestamp: 'desc' } })
  assert.ok(log, 'audited')
  for (const body of [{ firstName: 'Changed' }, { baseSalary: 999999 }, { bankAccountNumber: '1234' }, { managerId: null }, { email: 'x@example.com' }]) {
    const r = await api('PATCH', '/employees/me/personal', { token: mgr.token, body })
    assert.equal(r.status, 400, `refuses ${Object.keys(body)[0]}`)
    assert.equal(r.body.code, 'FIELD_NOT_ALLOWED')
  }
  assert.equal((await api('PATCH', '/employees/me/personal', { token: mgr.token, body: { phone: 'call me' } })).status, 400)
  const after = await db.employee.findUnique({ where: { id: mgr.employee.id } })
  assert.equal(after.firstName, mgr.employee.firstName)
  assert.equal(after.managerId, boss.employee.id)
  // clearing a field works; employees can use it too
  expectStatus(await api('PATCH', '/employees/me/personal', { token: mgr.token, body: { city: '' } }), 200)
  assert.equal((await db.employee.findUnique({ where: { id: mgr.employee.id } })).city, null)
  expectStatus(await api('PATCH', '/employees/me/personal', { token: e1.token, body: { phone: '044 2345 6789' } }), 200)
})
