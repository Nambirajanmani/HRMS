// HR portal, Phase 9: one continuous HR workflow, done by HR with an Admin only where the
// rules require one (final payroll approval):
//   onboard -> login -> attendance (+ correction request) -> leave (manager then HR) ->
//   payroll (HR prepares, Admin approves, HR publishes) -> payslip -> offboarding -> exit
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import {
  api, adminToken, expectStatus, createDepartment, uid, todayLocal, addDays, nextWorkingDay, isWorkingDay, daysBetween,
  login, createPersonWithRole, createLeaveType,
} from './helpers.mjs'

let admin, hr, mgr, dept, emp, empSession, policy, run
const t = todayLocal()
// a completed month nobody else uses: three months back
const firstThis = `${t.slice(0, 7)}-01`
let m = firstThis
for (let i = 0; i < 3; i += 1) m = `${addDays(m, -1).slice(0, 7)}-01`
const PM = { year: Number(m.slice(0, 4)), month: Number(m.slice(5, 7)), first: m, last: addDays(`${addDays(m, 40).slice(0, 7)}-01`, -1) }

before(async () => {
  admin = await adminToken()
  expectStatus(await api('PUT', '/settings', { token: admin, body: { values: { 'payroll.lopFromAttendance': true } } }), 200)
  dept = await createDepartment(admin, `HR flow ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  mgr = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  policy = await createLeaveType(hr.token, { name: `Casual ${uid()}`, daysAllowed: 12 })
})
after(async () => { await api('PUT', '/settings', { token: admin, body: { values: { 'payroll.lopFromAttendance': true } } }) })

test('1. HR onboards a new employee and gives them a login', async () => {
  const t1 = hr.token
  emp = expectStatus(await api('POST', '/employees', {
    token: t1,
    body: { firstName: 'Flow', lastName: `Person ${uid()}`, email: `hrflow.${uid()}@example.com`, hireDate: PM.first, departmentId: dept.id, managerId: mgr.employee.id, employmentStatus: 'PROBATION', phone: '+919800000000' },
  }), 201).data.employee
  expectStatus(await api('PUT', `/employees/${emp.id}/salary`, { token: t1, body: { basic: 22000, hra: 8000, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 200, incomeTax: 0, otherDeductions: 0, effectiveFrom: PM.first } }), 200)
  expectStatus(await api('PUT', `/payroll/employees/${emp.id}/bank`, { token: t1, body: { bankName: 'Test Bank', bankAccountNumber: '998877665544', bankBranch: 'TEST0001' } }), 200)
  const approved = expectStatus(await api('POST', `/employees/${emp.id}/approve`, { token: t1 }), 200).data.credentials
  const first = await login(approved.email, approved.password, 'employee')
  const pw = `Flow${uid()}9z`
  const changed = expectStatus(await api('POST', '/auth/change-password', { token: first.accessToken, body: { currentPassword: approved.password, newPassword: pw } }), 200).data
  empSession = { token: changed.accessToken, user: changed.user }

  let c = expectStatus(await api('GET', `/employees/${emp.id}/checklists`, { token: t1 }), 200).data.onboarding
  for (const item of c.items.filter((i) => !i.auto && i.status === 'PENDING')) {
    c = expectStatus(await api('PATCH', `/employees/${emp.id}/checklists/items/${item.id}`, { token: t1, body: { status: 'DONE' } }), 200).data.onboarding
  }
  assert.equal(c.complete, true, 'onboarding complete without Admin help')
})

test('2. attendance for the month; the employee asks for one correction and HR approves it', async () => {
  const days = daysBetween(PM.first, PM.last).filter(isWorkingDay)
  // HR records the month: present every working day except one absence
  for (const d of days.slice(1)) {
    expectStatus(await api('PUT', '/attendance/correct', { token: hr.token, body: { employeeId: emp.id, date: d, status: 'PRESENT', checkIn: '09:30', checkOut: '18:30', reason: 'Month entered from register' } }), 200)
  }
  // the first working day was missed; the employee's request is outside the 30-day window, so HR fixes it directly
  const old = await api('POST', '/attendance-requests', { token: empSession.token, body: { date: days[0], type: 'MISSED_CHECKIN', checkIn: '09:30', checkOut: '18:30', reason: 'Forgot to check in on my first day' } })
  assert.equal(old.status, 400, 'older than the request window')
  expectStatus(await api('PUT', '/attendance/correct', { token: hr.token, body: { employeeId: emp.id, date: days[0], status: 'ABSENT', reason: 'Did not attend (confirmed with manager)' } }), 200)
  // a recent day through the request flow
  const recent = addDays(t, -1)
  const r = expectStatus(await api('POST', '/attendance-requests', { token: empSession.token, body: { date: recent, type: 'MISSING_CHECKOUT', checkIn: '09:15', checkOut: '18:05', reason: 'Left in a hurry, forgot to check out' } }), 201).data.request
  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } }), 200)
  const logs = expectStatus(await api('GET', `/audit-logs?resource=attendance&limit=100`, { token: hr.token }), 200).data.logs
  assert.ok(logs.length >= days.length, 'every fix logged against HR')
})

test('3. leave: employee -> manager -> HR, balance correct', async () => {
  expectStatus(await api('POST', '/leave-balances/allocate', { token: hr.token, body: { year: Number(t.slice(0, 4)) } }), 200)
  let day = nextWorkingDay(addDays(t, 8))
  if (day.slice(0, 4) !== t.slice(0, 4)) day = nextWorkingDay(addDays(t, 1))
  const req = expectStatus(await api('POST', '/leave', { token: empSession.token, body: { policyId: policy.id, startDate: day, endDate: day, reason: 'Family function' } }), 201).data.request
  assert.equal(req.stage, 'MANAGER')
  assert.equal((await api('POST', `/leave/${req.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } })).status, 403, 'HR waits for the manager')
  expectStatus(await api('POST', `/leave/${req.id}/decision`, { token: mgr.token, body: { action: 'APPROVE' } }), 200)
  expectStatus(await api('POST', `/leave/${req.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } }), 200)
  const bal = expectStatus(await api('GET', `/leave-balances?employeeId=${emp.id}&year=${day.slice(0, 4)}`, { token: hr.token }), 200).data.balances.find((b) => b.policyId === policy.id)
  assert.equal(bal.used, 1)
})

test('4. payroll: HR prepares and submits, Admin approves, HR publishes; payslip matches the manual calculation', async () => {
  run = expectStatus(await api('POST', '/payroll/runs', { token: hr.token, body: { year: PM.year, month: PM.month } }), 201).data.run
  const rec = (await api('GET', `/payroll/runs/${run.id}`, { token: hr.token })).body.data.run.records.find((r) => r.employeeId === emp.id)
  const W = daysBetween(PM.first, PM.last).filter(isWorkingDay).length
  const f = (W - 1) / W // one absent day
  const round = (n) => Math.round(n * 100) / 100
  const gross = round(round(22000 * f) + round(8000 * f))
  assert.equal(rec.workingDays, W)
  assert.equal(rec.lopDays, 1)
  assert.equal(rec.grossPay, gross)
  assert.equal(rec.netPay, round(gross - 200))

  expectStatus(await api('POST', `/payroll/runs/${run.id}/submit`, { token: hr.token }), 200)
  assert.equal((await api('POST', `/payroll/runs/${run.id}/approve`, { token: hr.token })).status, 403, 'HR cannot release payroll')
  expectStatus(await api('POST', `/payroll/runs/${run.id}/approve`, { token: admin }), 200)
  expectStatus(await api('POST', `/payroll/runs/${run.id}/publish`, { token: hr.token }), 200)
  const slips = expectStatus(await api('GET', '/payroll/payslips/my', { token: empSession.token }), 200).data.payslips
  const slip = slips.find((p) => p.payrollRunId === run.id)
  assert.ok(slip, 'employee sees the payslip')
  assert.equal(slip.netPay, round(gross - 200))
})

test('5. offboarding and exit, by HR', async () => {
  expectStatus(await api('POST', `/employees/${emp.id}/offboarding`, { token: hr.token, body: { resignationDate: addDays(t, -30), lastWorkingDay: t, reason: 'Moving abroad', exitType: 'RESIGNATION' } }), 201)
  let c = expectStatus(await api('GET', `/employees/${emp.id}/checklists`, { token: hr.token }), 200).data.offboarding
  for (const item of c.items.filter((i) => !i.auto && i.status === 'PENDING')) {
    c = expectStatus(await api('PATCH', `/employees/${emp.id}/checklists/items/${item.id}`, { token: hr.token, body: { status: 'DONE' } }), 200).data.offboarding
  }
  const future = expectStatus(await api('GET', `/leave?employeeId=${emp.id}&status=APPROVED`, { token: hr.token }), 200).data.requests.filter((x) => x.startDate.slice(0, 10) > t)
  assert.ok(future.length >= 1, 'has approved leave after the last day')
  expectStatus(await api('POST', `/employees/${emp.id}/exit`, { token: hr.token, body: { lastWorkingDay: t, reason: 'Moving abroad', exitType: 'RESIGNATION' } }), 200)
  const prof = expectStatus(await api('GET', `/employees/${emp.id}`, { token: hr.token }), 200).data
  assert.equal(prof.employmentStatus, 'TERMINATED')
  // future leave was cancelled automatically and the day returned to the balance
  const after = expectStatus(await api('GET', `/leave?employeeId=${emp.id}&status=CANCELLED`, { token: hr.token }), 200).data.requests
  assert.ok(future.every((f) => after.some((a) => a.id === f.id)), 'future leave cancelled on exit')
  const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
  const bal = await db.leaveBalance.findFirst({ where: { employeeId: emp.id, policyId: policy.id, year: Number(future[0].startDate.slice(0, 4)) } })
  await db.$disconnect()
  assert.equal(bal.used, 0, 'balance restored')
  assert.notEqual((await api('POST', '/auth/login', { body: { email: empSession.user.email, password: 'whatever1', role: 'employee' } })).status, 200)
  const attr = expectStatus(await api('GET', `/reports/attrition?from=${t.slice(0, 7)}-01&to=${t}&departmentId=${dept.id}`, { token: hr.token }), 200).data
  assert.ok(attr.rows.some((r) => r.employeeId === emp.employeeId), 'exit shows in the attrition report')
})
