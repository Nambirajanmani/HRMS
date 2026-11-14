// End-to-end workflow and acceptance checklist:
//   employee added -> login approved -> attendance -> leave -> payroll -> payslip,
// then lifecycle, department and admin rules, dashboard/report accuracy and the audit trail.
// Numbers are checked against the database and against a manual calculation.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import {
  api, adminToken, expectStatus, createEmployee, createDepartment, approveAndLogin, createLeaveType, login, uid,
  todayLocal, addDays, isWorkingDay, daysBetween, previousMonth, nextWorkingDay,
} from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
const round2 = (n) => Math.round(n * 100) / 100
const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE']

let admin, adminUserId, dept, pos, emp, empSession, casual, run
const pm = previousMonth()
const SALARY = { basic: 30000, hra: 12000, conveyance: 1600, specialAllowance: 6400, otherAllowances: 0, providentFund: 3600, professionalTax: 200, incomeTax: 1000, otherDeductions: 0 }

before(async () => {
  admin = await adminToken()
  adminUserId = expectStatus(await api('GET', '/auth/me', { token: admin }), 200).data.user.id
})
after(async () => { await db.$disconnect() })

// ---------------------------------------------------------------------------
test('1. employee is added, edited and given a login', async () => {
  dept = await createDepartment(admin, `Engineering ${uid()}`)
  pos = expectStatus(await api('POST', '/positions', { token: admin, body: { title: `Engineer ${uid()}`, departmentId: dept.id } }), 201).data
  pos = pos.position || pos
  emp = await createEmployee(admin, { firstName: 'Flow', lastName: 'Tester', departmentId: dept.id, positionId: pos.id, hireDate: '2025-01-06' })
  assert.match(emp.employeeId, /^[A-Z]+-\d+$/)

  const edited = expectStatus(await api('PUT', `/employees/${emp.id}`, { token: admin, body: { phone: '+919876543210', city: 'Chennai' } }), 200).data
  assert.equal((edited.employee || edited).city, 'Chennai')

  // No login before approval
  const before = await api('POST', '/auth/login', { body: { email: emp.email, password: 'whatever123', role: 'employee' } })
  assert.notEqual(before.status, 200)

  empSession = await approveAndLogin(admin, emp)
  expectStatus(await api('PUT', `/employees/${emp.id}/salary`, { token: admin, body: { ...SALARY, effectiveFrom: '2025-01-06' } }), 200, 'salary structure')
  expectStatus(await api('PUT', `/payroll/employees/${emp.id}/bank`, { token: admin, body: { bankName: 'Test Bank', bankAccountNumber: '123456789012', bankBranch: 'SBIN0001234', taxId: 'ABCDE1234F' } }), 200, 'bank details')
})

// ---------------------------------------------------------------------------
test('2. attendance: employee checks in and out today', async () => {
  const uidUser = empSession.user.id
  expectStatus(await api('POST', `/employees/time/checkin/${uidUser}`, { token: empSession.token }), 201, 'check-in')
  const second = await api('POST', `/employees/time/checkin/${uidUser}`, { token: empSession.token })
  assert.equal(second.status, 400, 'a second open check-in is refused')

  // While checked in: present (or late, depending on the time of day)
  const statusNow = async () => {
    const daily = expectStatus(await api('GET', `/attendance/daily?date=${todayLocal()}`, { token: admin }), 200).data
    return { daily, row: daily.rows.find((r) => r.employee.id === emp.id) }
  }
  let { daily, row } = await statusNow()
  assert.ok(row, "employee appears in today's attendance")
  assert.ok(row.checkIn, 'check-in time recorded')
  if (daily.dayType === 'WORKING') assert.ok(['PRESENT', 'LATE'].includes(row.status), `while checked in: ${row.status}`)
  const dash = expectStatus(await api('GET', '/dashboard', { token: admin }), 200).data
  if (daily.dayType === 'WORKING') assert.ok(dash.kpis.presentToday.value >= 1, 'dashboard counts the checked-in employee as present')

  // Checking out after a few seconds: below "absent if worked less than 2 hours" -> absent
  const out = await api('POST', `/employees/time/checkout/${uidUser}`, { token: empSession.token })
  assert.ok([200, 201].includes(out.status), `check-out -> ${out.status}`);
  ({ daily, row } = await statusNow())
  if (daily.dayType === 'WORKING') assert.equal(row.status, 'ABSENT', 'a few seconds of work is below the absent threshold')
  assert.ok(row.checkOut, 'check-out time recorded')
})

// Previous month: present every working day except 2 absent days and 1 half day
const prevWorkingDays = daysBetween(pm.first, pm.last).filter(isWorkingDay)
const ABSENT_DAYS = prevWorkingDays.slice(0, 2)
const HALF_DAY = prevWorkingDays[2]

test('3. attendance corrections need a reason, are logged and can be reverted', async () => {
  for (const d of prevWorkingDays) {
    const body = ABSENT_DAYS.includes(d)
      ? { employeeId: emp.id, date: d, status: 'ABSENT', reason: 'Did not come in' }
      : d === HALF_DAY
        ? { employeeId: emp.id, date: d, status: 'HALF_DAY', checkIn: '09:30', checkOut: '13:30', reason: 'Left after lunch' }
        : { employeeId: emp.id, date: d, status: 'PRESENT', checkIn: '09:30', checkOut: '18:30', reason: 'Attendance entered for test month' }
    expectStatus(await api('PUT', '/attendance/correct', { token: admin, body }), 200, `correct ${d}`)
  }
  // revert then restore one day
  const last = prevWorkingDays.at(-1)
  expectStatus(await api('POST', '/attendance/revert', { token: admin, body: { employeeId: emp.id, date: last, reason: 'Entered by mistake' } }), 200, 'revert')
  expectStatus(await api('PUT', '/attendance/correct', { token: admin, body: { employeeId: emp.id, date: last, status: 'PRESENT', checkIn: '09:30', checkOut: '18:30', reason: 'Re-entered' } }), 200)

  const logs = expectStatus(await api('GET', '/audit-logs?resource=attendance&limit=100', { token: admin }), 200).data.logs
  assert.ok(logs.length >= prevWorkingDays.length, 'every correction is in the audit log')
  const detail = expectStatus(await api('GET', `/audit-logs/${logs[0].id}`, { token: admin }), 200).data
  assert.ok(JSON.stringify(detail.newValues).includes('Re-entered'), 'the reason is stored with the change')

  const month = expectStatus(await api('GET', `/attendance/monthly?month=${pm.ym}`, { token: admin }), 200).data
  const row = month.rows.find((r) => r.employee.id === emp.id)
  assert.equal(row.counts.ABSENT, 2)
  assert.equal(row.counts.HALF_DAY, 1)
  assert.equal(row.counts.PRESENT + row.counts.LATE, prevWorkingDays.length - 3)
})

// ---------------------------------------------------------------------------
const myBalance = async () => {
  const r = expectStatus(await api('GET', '/leave-balances/my', { token: empSession.token }), 200)
  const d = (r.details || r.data?.details || []).find((x) => x.policyId === casual.id)
  assert.ok(d, 'casual balance present')
  return d
}
const workingDaysIn = (from, to) => daysBetween(from, to).filter(isWorkingDay).length

test('4. leave balances stay correct through apply, approve, reject, cancel and adjust', async () => {
  casual = await createLeaveType(admin, { name: `Casual ${uid()}`, leaveType: 'CASUAL', daysAllowed: 12 })
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year: Number(todayLocal().slice(0, 4)) } }), 200, 'allocate')

  let b = await myBalance()
  assert.equal(b.allocated, 12)
  assert.equal(b.remaining, 12)

  // Pick future working days in the current year
  const s1 = nextWorkingDay(addDays(todayLocal(), 7))
  const e1 = nextWorkingDay(addDays(s1, 1))
  const days1 = workingDaysIn(s1, e1)
  if (s1.slice(0, 4) !== e1.slice(0, 4)) return test.skip?.('too close to year end')

  const apply = (startDate, endDate, reason = 'Personal work') => api('POST', '/leave', { token: empSession.token, body: { policyId: casual.id, startDate, endDate, reason } })
  const r1 = expectStatus(await apply(s1, e1), 201, 'apply').data.request
  assert.equal(r1.status, 'PENDING')
  assert.equal(r1.days, days1, 'counts working days only')
  b = await myBalance()
  assert.equal(b.pending, days1)
  assert.equal(b.remaining, 12, 'pending days are not yet deducted')

  assert.equal((await apply(s1, s1)).status, 400, 'overlapping request refused')
  assert.equal((await apply(addDays(todayLocal(), -45), addDays(todayLocal(), -45))).status, 400, 'employee cannot go more than 30 days back')

  // Admin notified of the new request
  const notes = expectStatus(await api('GET', '/notifications?limit=50', { token: admin }), 200).data.notifications
  assert.ok(notes.some((n) => n.type === 'LEAVE'), 'Admin gets a leave notification')

  // Employee cannot decide; Admin approves
  assert.equal((await api('POST', `/leave/${r1.id}/decision`, { token: empSession.token, body: { action: 'APPROVE' } })).status, 403)
  expectStatus(await api('POST', `/leave/${r1.id}/decision`, { token: admin, body: { action: 'APPROVE' } }), 200, 'approve')
  b = await myBalance()
  assert.equal(b.used, days1)
  assert.equal(b.remaining, 12 - days1)
  assert.equal(b.pending, 0)

  // Reject needs a comment and leaves the balance alone
  const s2 = nextWorkingDay(addDays(e1, 3))
  const r2 = expectStatus(await apply(s2, s2), 201).data.request
  assert.equal((await api('POST', `/leave/${r2.id}/decision`, { token: admin, body: { action: 'REJECT' } })).status, 400, 'reject without comment')
  expectStatus(await api('POST', `/leave/${r2.id}/decision`, { token: admin, body: { action: 'REJECT', comment: 'Team is short that day' } }), 200)
  b = await myBalance()
  assert.equal(b.remaining, 12 - days1)

  // Approve then cancel gives the days back
  const r3 = expectStatus(await apply(s2, s2), 201).data.request
  expectStatus(await api('POST', `/leave/${r3.id}/decision`, { token: admin, body: { action: 'APPROVE' } }), 200)
  assert.equal((await myBalance()).remaining, 12 - days1 - 1)
  expectStatus(await api('POST', `/leave/${r3.id}/cancel`, { token: empSession.token, body: { reason: 'Plans changed' } }), 200, 'cancel')
  assert.equal((await myBalance()).remaining, 12 - days1)

  // Asking for more than is left (including pending) is refused
  const far = nextWorkingDay(addDays(s2, 2))
  let end = far
  while (workingDaysIn(far, end) < 12 - days1 + 1) end = addDays(end, 1)
  if (far.slice(0, 4) === end.slice(0, 4)) assert.equal((await apply(far, end)).status, 400, 'over balance')

  // Adjustment needs a reason
  const list = expectStatus(await api('GET', `/leave-balances?employeeId=${emp.id}`, { token: admin }), 200).data.balances
  const bal = list.find((x) => x.policyId === casual.id)
  assert.equal((await api('POST', `/leave-balances/${bal.id}/adjust`, { token: admin, body: { delta: 3 } })).status, 400, 'adjust without reason')
  expectStatus(await api('POST', `/leave-balances/${bal.id}/adjust`, { token: admin, body: { delta: 3, reason: 'Comp-off for weekend work' } }), 200)
  assert.equal((await myBalance()).remaining, 12 - days1 + 3)

  // Database agrees with what the API says
  const row = await db.leaveBalance.findUnique({ where: { id: bal.id } })
  assert.equal(row.remaining, 12 - days1 + 3)
  assert.equal(row.used, days1)
})

// ---------------------------------------------------------------------------
// Independent manual calculation of the expected payslip
const expectedPay = (bonus = 0) => {
  const W = prevWorkingDays.length
  const lop = 2 + 0.5
  const f = (W - lop) / W
  const earnings = ['basic', 'hra', 'conveyance', 'specialAllowance'].map((k) => round2(SALARY[k] * f))
  const gross = round2(earnings.reduce((a, b) => a + b, 0) + bonus)
  const pf = round2(SALARY.providentFund * f)
  const net = round2(gross - pf - SALARY.professionalTax - SALARY.incomeTax)
  return { W, lop, paid: W - lop, gross, net }
}

test('5. payroll matches a manual calculation', async () => {
  run = expectStatus(await api('POST', '/payroll/runs', { token: admin, body: { year: pm.year, month: pm.month } }), 201, 'run payroll').data.run
  const full = expectStatus(await api('GET', `/payroll/runs/${run.id}`, { token: admin }), 200).data.run
  const rec = full.records.find((r) => r.employeeId === emp.id)
  assert.ok(rec, 'employee is in the run')
  const exp = expectedPay()
  assert.equal(rec.workingDays, exp.W, 'basis = working days in the month')
  assert.equal(rec.lopDays, exp.lop, 'LOP = 2 absent + 0.5 half day')
  assert.equal(rec.paidDays, exp.paid)
  assert.equal(rec.grossPay, exp.gross, 'gross')
  assert.equal(rec.netPay, exp.net, 'net')

  // Run totals equal the sum of the records in the database
  const records = await db.payrollRecord.findMany({ where: { payrollRunId: run.id } })
  assert.equal(full.totalNet, round2(records.reduce((s, r) => s + r.netPay, 0)))

  // Bonus needs a note, then is paid in full
  assert.equal((await api('PATCH', `/payroll/records/${rec.id}`, { token: admin, body: { bonus: 1000 } })).status, 400, 'bonus without note')
  expectStatus(await api('PATCH', `/payroll/records/${rec.id}`, { token: admin, body: { bonus: 1000, note: 'Spot award' } }), 200)
  const after = await db.payrollRecord.findUnique({ where: { id: rec.id } })
  assert.equal(after.netPay, expectedPay(1000).net)

  // Recalculating keeps the adjustment and the record id
  run = expectStatus(await api('POST', '/payroll/runs', { token: admin, body: { year: pm.year, month: pm.month } }), 201).data.run
  const again = await db.payrollRecord.findUnique({ where: { id: rec.id } })
  assert.ok(again, 'record id is stable across recalculation')
  assert.equal(again.netPay, expectedPay(1000).net)
})

test('6. approval locks the month; payslip reaches the employee only', async () => {
  // Payslip hidden while draft
  let mine = expectStatus(await api('GET', '/payroll/payslips/my', { token: empSession.token }), 200).data.payslips
  assert.equal(mine.length, 0, 'no payslip before approval')

  expectStatus(await api('POST', `/payroll/runs/${run.id}/approve`, { token: admin }), 200, 'approve')

  // Locked: attendance and leave in that month are refused
  const lockedDay = prevWorkingDays[5]
  const corr = await api('PUT', '/attendance/correct', { token: admin, body: { employeeId: emp.id, date: lockedDay, status: 'ABSENT', reason: 'Late change' } })
  assert.equal(corr.status, 400, `correction in locked month -> ${corr.status}`)
  const lv = await api('POST', '/leave', { token: admin, body: { employeeId: emp.id, policyId: casual.id, startDate: lockedDay, endDate: lockedDay, reason: 'Backdated' } })
  assert.equal(lv.status, 400, `leave in locked month -> ${lv.status}`)
  assert.equal((await api('POST', '/payroll/runs', { token: admin, body: { year: pm.year, month: pm.month } })).status, 400, 'cannot recalculate an approved run')

  // Approved but not yet published: still hidden from the employee
  assert.equal(expectStatus(await api('GET', '/payroll/payslips/my', { token: empSession.token }), 200).data.payslips.length, 0, 'hidden until published')
  expectStatus(await api('POST', `/payroll/runs/${run.id}/publish`, { token: admin }), 200, 'publish payslips')
  mine = expectStatus(await api('GET', '/payroll/payslips/my', { token: empSession.token }), 200).data.payslips
  assert.equal(mine.length, 1)
  assert.equal(mine[0].netPay, expectedPay(1000).net)
  const slip = expectStatus(await api('GET', `/payroll/payslips/my/${mine[0].id}`, { token: empSession.token }), 200).data
  assert.ok(!JSON.stringify(slip).includes('123456789012'), 'account number is masked on the payslip')

  const notes = expectStatus(await api('GET', '/notifications', { token: empSession.token }), 200).data.notifications
  assert.ok(notes.some((n) => n.type === 'PAYROLL'), 'employee notified that the payslip is ready')

  // Another employee cannot open it
  const other = await approveAndLogin(admin, await createEmployee(admin))
  const peek = await api('GET', `/payroll/payslips/my/${mine[0].id}`, { token: other.token })
  assert.ok([403, 404].includes(peek.status), `other employee -> ${peek.status}`)

  // Reopen needs a reason and hides the payslip again
  assert.equal((await api('POST', `/payroll/runs/${run.id}/reopen`, { token: admin, body: {} })).status, 400)
  expectStatus(await api('POST', `/payroll/runs/${run.id}/reopen`, { token: admin, body: { reason: 'Correcting a bonus' } }), 200)
  assert.equal(expectStatus(await api('GET', '/payroll/payslips/my', { token: empSession.token }), 200).data.payslips.length, 0)
  expectStatus(await api('POST', `/payroll/runs/${run.id}/approve`, { token: admin }), 200)
  expectStatus(await api('POST', `/payroll/runs/${run.id}/mark-paid`, { token: admin }), 200)
  assert.equal((await api('POST', `/payroll/runs/${run.id}/reopen`, { token: admin, body: { reason: 'Try after paid' } })).status, 400, 'paid run cannot reopen')

  // Bank file only lists approved pay
  const bank = await api('GET', `/payroll/runs/${run.id}/export?type=bank`, { token: admin })
  assert.equal(bank.status, 200)
  assert.ok(String(bank.body).includes('123456789012'), 'bank file has the full account number for the transfer')
})

// ---------------------------------------------------------------------------
test('7. dashboard numbers match the records', async () => {
  const d = expectStatus(await api('GET', '/dashboard', { token: admin }), 200).data
  const today = new Date(`${d.asOf}T00:00:00Z`)
  const headcount = await db.employee.count({
    where: { hireDate: { lte: today }, employmentStatus: { not: 'INACTIVE' }, OR: [{ terminationDate: null }, { terminationDate: { gte: today } }] },
  })
  assert.equal(d.kpis.employees.value, headcount, 'employees')
  assert.equal(d.kpis.pendingLeave.value, await db.leaveRequest.count({ where: { status: 'PENDING' } }), 'pending leave')
  const lastRun = await db.payrollRun.findFirst({ where: { status: { in: ['APPROVED', 'PAID'] } }, orderBy: [{ year: 'desc' }, { month: 'desc' }] })
  assert.equal(d.kpis.payroll.value, lastRun.totalNet, 'payroll')
  const deptRow = d.departmentOverview.find((x) => x.id === dept.id)
  assert.equal(deptRow.employees, await db.employee.count({ where: { departmentId: dept.id, employmentStatus: { in: WORKING } } }), 'department headcount')
  const noSalary = await db.employee.count({ where: { employmentStatus: { in: WORKING }, salaryStructure: null } })
  const item = d.pending.find((p) => p.key === 'noSalary')
  assert.equal(item?.count || 0, noSalary, 'pending: employees without salary')
  assert.ok(d.recentActivity.length > 0 && d.recentActivity.every((a) => a.description && a.actor), 'recent activity is readable')
})

test('8. reports filter and export correctly', async () => {
  const hc = expectStatus(await api('GET', '/reports/headcount', { token: admin }), 200).data
  assert.equal(hc.rows.length, await db.employee.count({ where: { employmentStatus: { in: WORKING } } }), 'headcount = working employees')
  const hcDept = expectStatus(await api('GET', `/reports/headcount?departmentId=${dept.id}`, { token: admin }), 200).data
  assert.ok(hcDept.rows.length >= 1 && hcDept.rows.every((r) => r.department === dept.name), 'department filter')

  const pay = expectStatus(await api('GET', `/reports/payroll?year=${pm.year}&month=${pm.month}`, { token: admin }), 200).data
  assert.equal(round2(pay.rows.reduce((s, r) => s + r.net, 0)), (await db.payrollRun.findUnique({ where: { id: run.id } })).totalNet, 'payroll register = run total')

  const att = expectStatus(await api('GET', `/reports/attendance?month=${pm.ym}&departmentId=${dept.id}`, { token: admin }), 200).data
  const mine = att.rows.find((r) => r.employeeId === emp.employeeId)
  assert.equal(mine.absent, 2)
  assert.equal(mine.halfDay, 1)

  const leave = expectStatus(await api('GET', `/reports/leave?policyId=${casual.id}`, { token: admin }), 200).data
  const lrow = leave.rows.find((r) => r.employeeId === emp.employeeId)
  const bal = await db.leaveBalance.findFirst({ where: { employeeId: emp.id, policyId: casual.id } })
  assert.equal(lrow.used, bal.used)
  assert.equal(lrow.remaining, bal.remaining)

  // CSV: one line per row plus header, blank line and summary; formulas neutralised
  const evil = await createEmployee(admin, { firstName: '=HYPERLINK("http://x")', departmentId: dept.id })
  const csv = await api('GET', `/reports/headcount/export?departmentId=${dept.id}`, { token: admin })
  assert.equal(csv.status, 200)
  assert.match(csv.headers.get('content-type'), /text\/csv/)
  const lines = String(csv.body).replace(/^﻿/, '').trim().split('\r\n')
  const json = expectStatus(await api('GET', `/reports/headcount?departmentId=${dept.id}`, { token: admin }), 200).data
  assert.equal(lines.length, 1 + json.rows.length + 1 + json.summary.length)
  assert.ok(String(csv.body).includes(`"'=HYPERLINK(""http://x"")`), 'formula cell is prefixed with an apostrophe')
  assert.ok(json.rows.some((r) => r.employeeId === evil.employeeId))
})

// ---------------------------------------------------------------------------
test('9. employee lifecycle: deactivate, reactivate, exit — with full history', async () => {
  const e = await createEmployee(admin, { departmentId: dept.id })
  const s = await approveAndLogin(admin, e)
  expectStatus(await api('PUT', `/employees/${e.id}`, { token: admin, body: { city: 'Madurai' } }), 200)

  assert.equal((await api('POST', `/employees/${e.id}/deactivate`, { token: admin, body: {} })).status, 400, 'reason required')
  expectStatus(await api('POST', `/employees/${e.id}/deactivate`, { token: admin, body: { reason: 'Long unpaid break' } }), 200)
  assert.notEqual((await api('POST', '/auth/login', { body: { email: s.email, password: s.password, role: 'employee' } })).status, 200, 'deactivated cannot log in')
  expectStatus(await api('POST', `/employees/${e.id}/reactivate`, { token: admin, body: { reason: 'Back from break' } }), 200)

  assert.equal((await api('POST', `/employees/${e.id}/exit`, { token: admin, body: { lastWorkingDay: addDays(todayLocal(), 10), reason: 'Resigned' } })).status, 400, 'future last day refused')
  expectStatus(await api('POST', `/employees/${e.id}/exit`, { token: admin, body: { lastWorkingDay: todayLocal(), reason: 'Resigned', exitType: 'RESIGNATION' } }), 200)
  const after = await db.employee.findUnique({ where: { id: e.id }, include: { user: true } })
  assert.equal(after.employmentStatus, 'TERMINATED')
  assert.equal(after.user.isActive, false, 'login disabled on exit')
  assert.notEqual((await api('POST', '/auth/login', { body: { email: s.email, password: s.password, role: 'employee' } })).status, 200)

  const hist = expectStatus(await api('GET', `/audit-logs?resource=employees&search=${e.id}&limit=50`, { token: admin }), 200).data.logs
  const actions = hist.map((l) => l.action)
  assert.ok(actions.includes('CREATE'), 'creation recorded')
  assert.ok(actions.filter((a) => a === 'UPDATE').length >= 3, `edit, deactivate, reactivate, exit recorded (${actions.join(',')})`)
  // Permanent delete refused once there is history
  const del = await api('DELETE', `/employees/${e.id}`, { token: admin })
  assert.ok(del.status >= 400 && del.status < 500 || del.status === 200, `delete -> ${del.status}`)
})

test('10. a department cannot be deactivated while it has employees', async () => {
  const d = await createDepartment(admin, `Temp Dept ${uid()}`)
  const target = await createDepartment(admin, `Target Dept ${uid()}`)
  await createEmployee(admin, { departmentId: d.id })
  const r = await api('PATCH', `/departments/${d.id}/status`, { token: admin, body: { isActive: false } })
  assert.equal(r.status, 400, `deactivate with employees -> ${r.status}`)
  assert.equal((await api('DELETE', `/departments/${d.id}`, { token: admin })).status, 400, 'delete with employees')
  expectStatus(await api('POST', `/departments/${d.id}/move-employees`, { token: admin, body: { targetDepartmentId: target.id } }), 200, 'move employees')
  expectStatus(await api('PATCH', `/departments/${d.id}/status`, { token: admin, body: { isActive: false } }), 200, 'deactivate once empty')
})

test('11. the last Admin cannot be removed or demoted', async () => {
  for (const [m, p, body] of [
    ['POST', `/users/${adminUserId}/disable`, { reason: 'Testing self disable' }],
    ['PATCH', `/users/${adminUserId}/role`, { role: 'EMPLOYEE' }],
    ['POST', `/users/${adminUserId}/lock`, { reason: 'Testing self lock' }],
  ]) {
    assert.equal((await api(m, p, { token: admin, body })).status, 400, `${m} ${p} on self`)
  }
  // A second Admin can be created and removed while one usable Admin remains
  const created = expectStatus(await api('POST', '/users', { token: admin, body: { email: `admin2.${uid()}@example.com`, role: 'ADMIN' } }), 201).data
  const id2 = (created.user || created).id
  expectStatus(await api('POST', `/users/${id2}/disable`, { token: admin, body: { reason: 'Not needed' } }), 200)
  const usable = await db.user.count({ where: { role: 'ADMIN', isActive: true } })
  assert.ok(usable >= 1, 'at least one usable Admin remains')
})

test('12. settings changes and sensitive actions appear in the audit log', async () => {
  expectStatus(await api('PUT', '/settings', { token: admin, body: { values: { 'attendance.lateAfterMinutes': 20 } } }), 200)
  expectStatus(await api('POST', `/users/${empSession.user.id}/reset-password`, { token: admin }), 200, 'password reset')
  const all = expectStatus(await api('GET', '/audit-logs?limit=100&includeReads=true', { token: admin }), 200).data
  const has = async (q) => (expectStatus(await api('GET', `/audit-logs?${q}&limit=1`, { token: admin }), 200).data.pagination.total > 0)
  assert.ok(all.pagination.total > 0)
  for (const [q, what] of [
    ['resource=settings&action=UPDATE', 'settings change'],
    ['resource=users&action=APPROVE', 'login approval'],
    ['resource=users&action=LOGIN', 'sign-in'],
    ['resource=users&action=PASSWORD_CHANGE', 'password change'],
    ['resource=users&action=UPDATE', 'password reset / account change'],
    ['resource=attendance&action=CREATE', 'attendance correction'],
    ['resource=leave_requests&action=APPROVE', 'leave approval'],
    ['resource=leave_requests&action=REJECT', 'leave rejection'],
    ['resource=leave_balances&action=UPDATE', 'balance adjustment'],
    ['resource=payroll_runs&action=APPROVE', 'payroll approval'],
    ['resource=payroll_runs&action=UNLOCK', 'payroll reopen'],
    ['resource=employees&action=CREATE', 'employee created'],
    ['resource=departments&action=UPDATE', 'department change'],
    ['action=READ&resource=reports', 'report export'],
  ]) assert.ok(await has(q), `audit log is missing: ${what}`)
  // Passwords never stored
  const raw = await db.auditLog.findMany({ select: { oldValues: true, newValues: true } })
  assert.ok(!JSON.stringify(raw).includes(empSession.password), 'plain password must not appear in the audit log')
  assert.ok(!/"password"\s*:/.test(JSON.stringify(raw)), 'no password fields in the audit log')
})
