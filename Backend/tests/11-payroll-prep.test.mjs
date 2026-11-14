// HR portal, Phase 6: HR prepares payroll, submits it, an Admin approves or sends it back,
// then payslips are published. Admin users' pay is never visible to HR. HR staff salary
// changes made by HR wait for an Admin.
// "Done when": payroll prepared by HR matches a manual calculation and cannot be released without Admin approval.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, createDepartment, uid, todayLocal, addDays, createPersonWithRole } from './helpers.mjs'

let admin, hr, hrColleague, dept, staff, staffSession, adminEmp, run
const SAL = { basic: 30000, hra: 10000, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 200, incomeTax: 0, otherDeductions: 0, effectiveFrom: '2025-01-06' }

// Two months back: test 04 already owns the previous month's run
const t = todayLocal()
const firstThis = `${t.slice(0, 7)}-01`
const lastPrevPrev = addDays(`${addDays(firstThis, -1).slice(0, 7)}-01`, -1)
const PM = { year: Number(lastPrevPrev.slice(0, 4)), month: Number(lastPrevPrev.slice(5, 7)) }

before(async () => {
  admin = await adminToken()
  // Pay full months regardless of attendance so the manual calculation is simple
  expectStatus(await api('PUT', '/settings', { token: admin, body: { values: { 'payroll.lopFromAttendance': false } } }), 200)
  dept = await createDepartment(admin, `Payroll prep ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  hrColleague = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  staffSession = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id })
  staff = staffSession.employee
  adminEmp = (await createPersonWithRole(admin, 'ADMIN', { departmentId: dept.id })).employee
  for (const e of [staff, adminEmp]) expectStatus(await api('PUT', `/employees/${e.id}/salary`, { token: admin, body: { ...SAL, ...(e === adminEmp && { basic: 90000 }) } }), 200)
})
after(async () => { await api('PUT', '/settings', { token: admin, body: { values: { 'payroll.lopFromAttendance': true } } }) })

const getRun = async (token) => expectStatus(await api('GET', `/payroll/runs/${run.id}`, { token }), 200).data.run

test('HR prepares payroll; it matches a manual calculation; Admin users\' pay is hidden from HR', async () => {
  run = expectStatus(await api('POST', '/payroll/runs', { token: hr.token, body: PM }), 201, 'HR runs payroll').data.run
  const asHr = await getRun(hr.token)
  const mine = asHr.records.find((r) => r.employeeId === staff.id)
  assert.ok(mine, 'staff in the run')
  assert.equal(mine.grossPay, 40000, 'full month gross = 30,000 + 10,000')
  assert.equal(mine.netPay, 39800, 'net = gross - 200 professional tax')
  assert.ok(!asHr.records.some((r) => r.employeeId === adminEmp.id), 'Admin user\'s record hidden from HR')
  assert.ok(asHr.hiddenRecords >= 1)
  const asAdmin = await getRun(admin)
  assert.ok(asAdmin.records.some((r) => r.employeeId === adminEmp.id), 'Admin sees it')
  assert.ok(asAdmin.totalNet > asHr.totalNet, 'HR totals exclude Admin pay')
  const hrSum = Math.round(asHr.records.reduce((s, r) => s + r.netPay, 0) * 100) / 100
  assert.equal(asHr.totalNet, hrSum, 'HR totals add up to what HR can see')

  const adminRec = asAdmin.records.find((r) => r.employeeId === adminEmp.id)
  assert.equal((await api('GET', `/payroll/records/${adminRec.id}/payslip`, { token: hr.token })).status, 404, 'HR cannot open an Admin payslip')
  const csv = await api('GET', `/payroll/runs/${run.id}/export?type=summary`, { token: hr.token })
  assert.ok(!String(csv.body).includes(adminEmp.employeeId), 'HR export has no Admin rows')
  const list = expectStatus(await api('GET', `/payroll/runs?year=${PM.year}`, { token: hr.token }), 200).data.runs.find((r) => r.id === run.id)
  assert.equal(list.totalNet, asHr.totalNet, 'run list totals use the same rule')
})

test('HR cannot release payroll: submit, send back with a comment, resubmit', async () => {
  assert.equal((await api('POST', `/payroll/runs/${run.id}/approve`, { token: hr.token })).status, 403, 'HR cannot approve')
  expectStatus(await api('POST', `/payroll/runs/${run.id}/submit`, { token: hr.token }), 200, 'submit')
  assert.equal((await getRun(hr.token)).status, 'SUBMITTED')
  const rec = (await getRun(hr.token)).records.find((r) => r.employeeId === staff.id)
  const locked = await api('PATCH', `/payroll/records/${rec.id}`, { token: hr.token, body: { bonus: 500, note: 'Late change' } })
  assert.equal(locked.status, 400, 'no edits while submitted')
  assert.equal(locked.body.code, 'RUN_SUBMITTED')
  assert.equal((await api('POST', '/payroll/runs', { token: hr.token, body: PM })).status, 400, 'no recalculation while submitted')
  const adminNotes = expectStatus(await api('GET', '/notifications?limit=50', { token: admin }), 200).data.notifications
  assert.ok(adminNotes.some((n) => /submitted for your approval/.test(n.message)))

  assert.equal((await api('POST', `/payroll/runs/${run.id}/send-back`, { token: admin, body: {} })).status, 400, 'reason required')
  assert.equal((await api('POST', `/payroll/runs/${run.id}/send-back`, { token: hr.token, body: { comment: 'Trying it' } })).status, 403, 'HR cannot send back')
  expectStatus(await api('POST', `/payroll/runs/${run.id}/send-back`, { token: admin, body: { comment: 'Add the festival bonus for the team' } }), 200)
  const back = await getRun(hr.token)
  assert.equal(back.status, 'DRAFT')
  assert.match(back.reviewComment, /festival bonus/)
  const hrNotes = expectStatus(await api('GET', '/notifications', { token: hr.token }), 200).data.notifications
  assert.ok(hrNotes.some((n) => /sent back/.test(n.message)), 'HR told why')

  expectStatus(await api('PATCH', `/payroll/records/${rec.id}`, { token: hr.token, body: { bonus: 2000, note: 'Festival bonus' } }), 200)
  expectStatus(await api('POST', `/payroll/runs/${run.id}/submit`, { token: hr.token }), 200, 'resubmit')
})

test('after Admin approval HR publishes payslips; employees see them only then', async () => {
  const hidden = expectStatus(await api('GET', '/payroll/payslips/my', { token: staffSession.token }), 200).data.payslips
  assert.ok(!hidden.some((p) => p.payPeriodStart.slice(0, 7) === `${PM.year}-${String(PM.month).padStart(2, '0')}`), 'not visible before approval')
  assert.equal((await api('POST', `/payroll/runs/${run.id}/publish`, { token: hr.token })).status, 400, 'cannot publish before approval')
  expectStatus(await api('POST', `/payroll/runs/${run.id}/approve`, { token: admin }), 200, 'Admin approves')
  const hrNotes = expectStatus(await api('GET', '/notifications', { token: hr.token }), 200).data.notifications
  assert.ok(hrNotes.some((n) => /approved/.test(n.message) && n.type === 'PAYROLL'), 'HR told it was approved')
  let slips = expectStatus(await api('GET', '/payroll/payslips/my', { token: staffSession.token }), 200).data.payslips
  assert.equal(slips.filter((p) => p.payrollRunId === run.id).length, 0, 'approved but not published: still hidden')

  expectStatus(await api('POST', `/payroll/runs/${run.id}/publish`, { token: hr.token }), 200, 'HR publishes')
  slips = expectStatus(await api('GET', '/payroll/payslips/my', { token: staffSession.token }), 200).data.payslips
  const slip = slips.find((p) => p.payrollRunId === run.id)
  assert.ok(slip, 'visible after publishing')
  assert.equal(slip.netPay, 39800 + 2000, 'net includes the bonus added after send-back')
  assert.equal((await api('POST', `/payroll/runs/${run.id}/publish`, { token: hr.token })).status, 400, 'already published')
  const empNotes = expectStatus(await api('GET', '/notifications', { token: staffSession.token }), 200).data.notifications
  assert.ok(empNotes.some((n) => /payslip/.test(n.message)))

  const rep = expectStatus(await api('GET', `/reports/payroll?year=${PM.year}&month=${PM.month}`, { token: hr.token }), 200).data
  assert.ok(!rep.rows.some((r) => r.employeeId === adminEmp.employeeId), 'payroll report hides Admin pay from HR')
  const repAdmin = expectStatus(await api('GET', `/reports/payroll?year=${PM.year}&month=${PM.month}`, { token: admin }), 200).data
  assert.ok(repAdmin.rows.some((r) => r.employeeId === adminEmp.employeeId))
})

test('salary history; HR staff salary changes by HR wait for an Admin', async () => {
  // ordinary employee: applied at once, history kept
  expectStatus(await api('PUT', `/employees/${staff.id}/salary`, { token: hr.token, body: { ...SAL, basic: 32000, effectiveFrom: t, reason: 'Annual raise' } }), 200)
  let hist = expectStatus(await api('GET', `/employees/${staff.id}/salary/history`, { token: hr.token }), 200).data.history
  assert.ok(hist.length >= 2)
  assert.equal(hist[0].status, 'APPLIED')
  assert.equal(hist[0].values.basic, 32000)
  assert.equal(hist[0].effectiveFrom.slice(0, 10), t)
  assert.equal(hist[0].reason, 'Annual raise')

  // HR colleague: pending until an Admin approves
  const res = expectStatus(await api('PUT', `/employees/${hrColleague.employee.id}/salary`, { token: hr.token, body: { ...SAL, basic: 50000, reason: 'Promotion' } }), 200).data
  assert.equal(res.pendingApproval, true)
  let prof = expectStatus(await api('GET', `/employees/${hrColleague.employee.id}`, { token: admin }), 200).data
  assert.ok(!prof.salaryStructure || prof.salaryStructure.basic !== 50000, 'not applied yet')
  assert.equal((await api('PUT', `/employees/${hrColleague.employee.id}/salary`, { token: hr.token, body: { ...SAL, basic: 60000 } })).status, 400, 'one pending change at a time')
  hist = expectStatus(await api('GET', `/employees/${hrColleague.employee.id}/salary/history`, { token: admin }), 200).data.history
  const pending = hist.find((h) => h.status === 'PENDING_APPROVAL')
  assert.equal((await api('POST', `/employees/${hrColleague.employee.id}/salary/revisions/${pending.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } })).status, 403, 'HR cannot approve')
  expectStatus(await api('POST', `/employees/${hrColleague.employee.id}/salary/revisions/${pending.id}/decision`, { token: admin, body: { action: 'APPROVE' } }), 200)
  prof = expectStatus(await api('GET', `/employees/${hrColleague.employee.id}`, { token: admin }), 200).data
  assert.equal(prof.salaryStructure.basic, 50000, 'applied after Admin approval')

  // own salary stays blocked; Admin's salary history is not visible to HR
  assert.equal((await api('PUT', `/employees/${hr.employee.id}/salary`, { token: hr.token, body: SAL })).status, 403)
  assert.equal((await api('GET', `/employees/${adminEmp.id}/salary/history`, { token: hr.token })).status, 403)
})
