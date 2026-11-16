// Manager portal, Phase 8: acceptance sweep (spec Part 5 checklist and Phase 8 test list).
// Manager A tries to reach Manager B's team, people outside any team, and HR/Admin screens,
// including by putting other people's IDs in the address. Also: sensitive data, special cases,
// and dashboard/report figures checked against the raw records.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { api, adminToken, expectStatus, createDepartment, uid, todayLocal, addDays, isWorkingDay, nextWorkingDay, createLeaveType, createPersonWithRole } from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
let admin, mgrA, mgrB, mgrC, a1, a2, b1, orphan, casual, bLeave, bCorrection
const t = todayLocal()
const year = Number(t.slice(0, 4))
const at = (d) => new Date(`${d}T00:00:00Z`)
const SECRET_BANK = `ACC${uid()}`
const SECRET_SALARY = 987654.32

before(async () => {
  admin = await adminToken()
  const dept = await createDepartment(admin, `Accept ${uid()}`)
  mgrA = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  mgrB = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  mgrC = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id }) // nobody reports to C
  a1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgrA.employee.id })
  a2 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgrA.employee.id })
  b1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgrB.employee.id })
  orphan = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id })
  casual = await createLeaveType(admin, { name: `Casual ${uid()}`, daysAllowed: 12 })
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year } }), 200)
  // sensitive data on a team member; must never reach a manager
  await db.employee.update({ where: { id: a1.employee.id }, data: { baseSalary: SECRET_SALARY, bankAccountNumber: SECRET_BANK, taxId: `TAX${SECRET_BANK}`, address: `Secret street ${SECRET_BANK}` } })
  const D = nextWorkingDay(addDays(t, 15))
  bLeave = expectStatus(await api('POST', '/leave', { token: b1.token, body: { policyId: casual.id, startDate: D, endDate: D, reason: 'B team leave' } }), 201).data.request
  bCorrection = expectStatus(await api('POST', '/attendance-requests', { token: b1.token, body: { date: addDays(t, -1), type: 'MISSING_CHECKOUT', checkIn: '09:00', checkOut: '18:00', reason: 'Forgot' } }), 201).data.request
})
after(async () => { await db.$disconnect() })

test('another team and HR/Admin screens are blocked, including edited IDs in the address', async () => {
  const b = b1.employee.id
  const tries = [
    ['GET', `/team/members/${b}`], ['GET', `/team/attendance/members/${b}`], ['GET', `/team/calendar?employeeId=${b}`],
    ['GET', `/employees/${b}`], ['GET', `/employees/${b}/documents`], ['GET', `/employees/${b}/salary/history`],
    ['GET', `/employees/${a1.employee.id}`], ['GET', `/employees/${a1.employee.id}/documents`], ['GET', `/employees/${a1.employee.id}/salary/history`],
    ['GET', `/employees/time/${b1.user.id}`], ['GET', `/attendance/employee/${b}`], ['GET', `/leave/${bLeave.id}`],
    ['POST', `/leave/${bLeave.id}/decision`, { action: 'APPROVE' }], ['POST', `/leave/${bLeave.id}/cancel`, { reason: 'Not mine' }],
    ['POST', `/attendance-requests/${bCorrection.id}/decision`, { action: 'APPROVE' }],
    // HR / Admin screens and actions
    ['GET', '/employees'], ['POST', '/employees', { firstName: 'X', lastName: 'Y', email: `x${uid()}@example.com`, hireDate: t }],
    ['PUT', `/employees/${a1.employee.id}`, { phone: '123456789' }], ['DELETE', `/employees/${a1.employee.id}`],
    ['POST', `/employees/${a1.employee.id}/deactivate`, { reason: 'x' }], ['GET', '/employees/org-chart'], ['GET', '/employees/lifecycle/overview'],
    ['GET', '/settings'], ['PUT', '/settings', { values: { 'approvals.clashThreshold': 9 } }],
    ['GET', '/users'], ['GET', '/audit-logs'], ['GET', '/reports'], ['GET', '/dashboard'],
    ['GET', '/departments'], ['POST', '/departments', { name: `Nope ${uid()}` }], ['GET', '/positions'],
    ['GET', '/leave'], ['GET', '/leave/calendar'], ['GET', '/leave-balances'],
    ['GET', '/attendance/daily'], ['GET', '/attendance/monthly'], ['PUT', '/attendance/correct', { employeeId: a1.employee.id, date: addDays(t, -1), status: 'PRESENT', reason: 'Edit directly' }],
    ['GET', '/attendance-requests'], ['GET', '/payroll/runs'], ['GET', '/recruitment/jobs'],
  ]
  const leaks = []
  for (const [method, path, body] of tries) {
    const r = await api(method, path, { token: mgrA.token, body })
    if (![400, 403, 404].includes(r.status)) leaks.push(`${method} ${path} -> ${r.status}`)
    if (r.status === 400 && method === 'GET') leaks.push(`${method} ${path} -> 400 (expected 403/404)`)
  }
  assert.deepEqual(leaks, [], 'Manager A reached something outside their team')
  // nothing changed by the attempts
  assert.equal((await db.leaveRequest.findUnique({ where: { id: bLeave.id } })).status, 'PENDING')
  assert.equal((await db.attendanceRequest.findUnique({ where: { id: bCorrection.id } })).status, 'PENDING')
  assert.notEqual((await db.employee.findUnique({ where: { id: a1.employee.id } })).phone, '123456789')
})

test('only my own team in every list, search and report', async () => {
  const outsiderNames = [b1.employee.lastName, orphan.employee.lastName]
  const from = `${t.slice(0, 7)}-01`
  const paths = [
    '/team/members', '/team/attendance/daily', `/team/attendance/monthly?month=${t.slice(0, 7)}`, `/team/calendar?month=${bLeave.startDate.slice(0, 7)}`,
    '/leave/team', '/leave/team?view=history', '/team/attendance-requests?status=ALL', '/team/dashboard',
    `/team/reports/attendance?from=${from}&to=${t}`, `/team/reports/leave?from=${from}&to=${t}`, `/team/reports/approvals?from=${from}&to=${t}`,
    `/team/reports/availability?from=${t}&to=${addDays(t, 30)}`,
    `/search?q=${encodeURIComponent(b1.employee.lastName)}`, `/search?q=${encodeURIComponent(orphan.employee.lastName)}`,
  ]
  for (const p of paths) {
    const r = expectStatus(await api('GET', p, { token: mgrA.token }), 200, p)
    // search echoes the query text back, so look only at its results
    const text = JSON.stringify(p.startsWith('/search') ? { ...r.data, query: undefined } : r)
    for (const n of outsiderNames) assert.ok(!text.includes(n), `${p} shows someone outside the team`)
  }
  const found = expectStatus(await api('GET', `/search?q=${encodeURIComponent(a1.employee.lastName)}`, { token: mgrA.token }), 200).data.employees
  assert.ok(found.some((e) => e.id === a1.employee.id), 'my own team member is found')
})

test('no salary, bank, tax, address or documents reach a Manager', async () => {
  const paths = ['/team/members', `/team/members/${a1.employee.id}`, '/team/dashboard', `/team/attendance/members/${a1.employee.id}`,
    `/team/reports/attendance?from=${t.slice(0, 7)}-01&to=${t}`, `/team/reports/leave?from=${t.slice(0, 7)}-01&to=${t}`,
    `/search?q=${encodeURIComponent(a1.employee.lastName)}`, '/team/reporting-line']
  for (const p of paths) {
    const text = JSON.stringify(expectStatus(await api('GET', p, { token: mgrA.token }), 200, p))
    assert.ok(!text.includes(SECRET_BANK), `${p} leaks bank/tax/address`)
    assert.ok(!text.includes(String(SECRET_SALARY)), `${p} leaks salary`)
    for (const key of ['"baseSalary"', '"bankAccountNumber"', '"bankName"', '"taxId"', '"documents"']) assert.ok(!text.includes(key), `${p} has ${key}`)
  }
})

test('special cases: manager with no team, employee with no manager', async () => {
  const d = expectStatus(await api('GET', '/team/dashboard', { token: mgrC.token }), 200).data
  assert.equal(d.teamSize, 0)
  assert.equal(d.pending.total, 0)
  assert.deepEqual(expectStatus(await api('GET', '/team/members', { token: mgrC.token }), 200).data.members, [])
  assert.deepEqual(expectStatus(await api('GET', `/team/reports/attendance?from=${t.slice(0, 7)}-01&to=${t}`, { token: mgrC.token }), 200).data.rows, [])
  const D = nextWorkingDay(addDays(t, 25))
  const r = expectStatus(await api('POST', '/leave', { token: orphan.token, body: { policyId: casual.id, startDate: D, endDate: D, reason: 'No manager' } }), 201).data.request
  assert.equal(r.stage, 'HR', 'no manager: straight to HR')
  const c = expectStatus(await api('POST', '/attendance-requests', { token: orphan.token, body: { date: addDays(t, -2), type: 'MISSED_CHECKIN', checkIn: '09:00', checkOut: '18:00', reason: 'Card failed' } }), 201).data.request
  assert.equal(c.stage, 'HR')
})

test('regularization: reject needs a comment; the decision is final and recorded', async () => {
  const r = expectStatus(await api('POST', '/attendance-requests', { token: a2.token, body: { date: addDays(t, -3), type: 'WRONG_TIME', checkIn: '09:05', checkOut: '18:00', reason: 'Clock was wrong' } }), 201).data.request
  assert.equal(r.stage, 'MANAGER')
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgrA.token, body: { action: 'REJECT' } })).status, 400)
  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgrA.token, body: { action: 'REJECT', comment: 'Times match the gate log' } }), 200)
  const after = await db.attendanceRequest.findUnique({ where: { id: r.id } })
  assert.equal(after.status, 'REJECTED')
  assert.equal(after.decisionComment, 'Times match the gate log')
  assert.ok(await db.auditLog.findFirst({ where: { resourceId: r.id, userId: mgrA.user.id } }), 'audited')
})

test('dashboard and attendance report match the raw records', async () => {
  // a past month nobody else uses: five months back
  const [y, m] = t.slice(0, 7).split('-').map(Number)
  const month = new Date(Date.UTC(y, m - 1 - 5, 1)).toISOString().slice(0, 7)
  const days = []
  for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) if (isWorkingDay(d)) days.push(d)
  const [p1, p2, late] = days
  for (const [d, status] of [[p1, 'PRESENT'], [p2, 'PRESENT'], [late, 'LATE']]) {
    await db.attendance.create({ data: { employeeId: a1.employee.id, date: at(d), status, hoursWorked: 8, checkIn: new Date(`${d}T03:30:00Z`), checkOut: new Date(`${d}T11:30:00Z`) } })
  }
  const last = addDays(`${new Date(Date.UTC(y, m - 1 - 4, 1)).toISOString().slice(0, 7)}-01`, -1)
  const rep = expectStatus(await api('GET', `/team/reports/attendance?from=${month}-01&to=${last}`, { token: mgrA.token }), 200).data
  const row = rep.rows.find((r) => r.employeeId === a1.employee.id)
  const records = await db.attendance.findMany({ where: { employeeId: a1.employee.id, date: { gte: at(`${month}-01`), lte: at(last) } } })
  assert.equal(row.present, records.filter((r) => r.status === 'PRESENT').length)
  assert.equal(row.late, records.filter((r) => r.status === 'LATE').length)
  assert.equal(row.hours, records.reduce((s, r) => s + r.hoursWorked, 0))
  assert.equal(row.present + row.late + row.absent + row.onLeave + row.halfDay + row.workFromHome, row.workingDays, 'every working day accounted for')

  // dashboard today vs the team's records for today
  const dash = expectStatus(await api('GET', '/team/dashboard', { token: mgrA.token }), 200).data
  assert.equal(dash.teamSize, await db.employee.count({ where: { managerId: mgrA.employee.id, employmentStatus: { in: ['ACTIVE', 'PROBATION', 'ON_LEAVE'] } } }))
  const pendingLeave = await db.leaveRequest.count({ where: { approverEmployeeId: mgrA.employee.id, status: 'PENDING', stage: 'MANAGER' } })
  const pendingAtt = await db.attendanceRequest.count({ where: { approverEmployeeId: mgrA.employee.id, status: 'PENDING', stage: 'MANAGER' } })
  assert.equal(dash.pending.leave, pendingLeave)
  assert.equal(dash.pending.attendance, pendingAtt)
  if (dash.dayType === 'WORKING') {
    const todays = await db.attendance.findMany({ where: { date: at(t), employee: { managerId: mgrA.employee.id } } })
    assert.equal(dash.today.late, todays.filter((r) => r.status === 'LATE').length)
  }
})
