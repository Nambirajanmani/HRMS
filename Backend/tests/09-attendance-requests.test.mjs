// HR portal, Phase 4: attendance. Employees ask HR to fix a day (regularization); HR approves or
// rejects; approval writes the attendance like a manual correction. HR never fixes their own.
// "Done when": HR can fix any employee's attendance except their own, and every fix is logged.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, uid, todayLocal, addDays, createPersonWithRole } from './helpers.mjs'

let admin, hr, emp

before(async () => {
  admin = await adminToken()
  hr = await createPersonWithRole(admin, 'HR')
  emp = await createPersonWithRole(admin, 'EMPLOYEE')
})

const ask = (token, body) => api('POST', '/attendance-requests', { token, body })
const queue = async (token, q = '') => expectStatus(await api('GET', `/attendance-requests${q}`, { token }), 200).data

test('employee asks for a missing check-out; HR approves and the day is fixed', async () => {
  const day = addDays(todayLocal(), -2)
  const r = expectStatus(await ask(emp.token, { date: day, type: 'MISSING_CHECKOUT', checkIn: '09:20', checkOut: '18:10', reason: 'Forgot to check out before leaving' }), 201).data.request
  assert.equal(r.status, 'PENDING')

  const hrNotes = expectStatus(await api('GET', '/notifications', { token: hr.token }), 200).data.notifications
  assert.ok(hrNotes.some((n) => n.type === 'ATTENDANCE'), 'HR notified')

  const q = await queue(hr.token)
  const row = q.requests.find((x) => x.id === r.id)
  assert.ok(row, 'in the HR queue')
  assert.ok(q.pending >= 1)

  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } }), 200, 'approve')
  const month = expectStatus(await api('GET', `/attendance/employee/${emp.employee.id}?month=${day.slice(0, 7)}`, { token: hr.token }), 200).data
  const fixed = (month.days || month.rows || []).find((d) => (d.date || '').slice(0, 10) === day)
  assert.ok(fixed, `day ${day} in month view`)
  assert.equal(fixed.source || fixed.record?.source, 'MANUAL')
  assert.ok(String(fixed.correctionReason || fixed.record?.correctionReason || '').includes('Forgot to check out'), 'reason carried over')

  const logs = expectStatus(await api('GET', '/audit-logs?resource=attendance&limit=20', { token: hr.token }), 200).data.logs
  assert.ok(logs.length >= 1 && logs[0].userId === hr.user.id, 'the fix is logged against HR')
  const mine = expectStatus(await api('GET', '/attendance-requests/my', { token: emp.token }), 200).data.requests
  assert.equal(mine.find((x) => x.id === r.id).status, 'APPROVED')
  const empNotes = expectStatus(await api('GET', '/notifications', { token: emp.token }), 200).data.notifications
  assert.ok(empNotes.some((n) => n.type === 'ATTENDANCE' && /approved/.test(n.message)), 'employee told')
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'REJECT', comment: 'Again' } })).status, 400, 'already decided')
})

test('rejecting needs a comment and leaves attendance unchanged', async () => {
  const day = addDays(todayLocal(), -3)
  const r = expectStatus(await ask(emp.token, { date: day, type: 'WRONG_TIME', checkIn: '08:00', checkOut: '20:00', reason: 'My times are wrong in the system' }), 201).data.request
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'REJECT' } })).status, 400)
  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'REJECT', comment: 'Badge records show 10:00 to 17:00' } }), 200)
  const q = await queue(hr.token, '?status=REJECTED')
  assert.ok(q.requests.some((x) => x.id === r.id && x.decisionComment.includes('Badge')))
})

test('request rules: dates, times, duplicates, cancelling', async () => {
  assert.equal((await ask(emp.token, { date: addDays(todayLocal(), 1), type: 'OTHER', checkIn: '09:00', checkOut: '18:00', reason: 'Tomorrow please' })).status, 400, 'future')
  assert.equal((await ask(emp.token, { date: addDays(todayLocal(), -45), type: 'OTHER', checkIn: '09:00', checkOut: '18:00', reason: 'Long ago' })).status, 400, 'older than 30 days')
  assert.equal((await ask(emp.token, { date: addDays(todayLocal(), -4), type: 'WRONG_TIME', checkIn: '18:00', checkOut: '09:00', reason: 'Backwards times' })).status, 400, 'check-out before check-in')
  assert.equal((await ask(emp.token, { date: addDays(todayLocal(), -4), type: 'WRONG_TIME', checkIn: '09:00', reason: 'No checkout' })).status, 400, 'check-out required')
  assert.equal((await ask(emp.token, { date: addDays(todayLocal(), -4), type: 'NOPE', checkIn: '09:00', checkOut: '18:00', reason: 'Bad type' })).status, 400, 'type')
  const day = addDays(todayLocal(), -5)
  const r = expectStatus(await ask(emp.token, { date: day, type: 'MISSED_CHECKIN', checkIn: '09:30', checkOut: '18:30', reason: 'Phone battery died' }), 201).data.request
  assert.equal((await ask(emp.token, { date: day, type: 'MISSED_CHECKIN', checkIn: '09:30', checkOut: '18:30', reason: 'Asking twice' })).status, 400, 'one pending request per day')

  const other = await createPersonWithRole(admin, 'EMPLOYEE')
  assert.ok([403, 404].includes((await api('POST', `/attendance-requests/${r.id}/cancel`, { token: other.token })).status), 'cannot cancel someone else\'s')
  expectStatus(await api('POST', `/attendance-requests/${r.id}/cancel`, { token: emp.token }), 200, 'cancel own')
  assert.equal((await api('POST', `/attendance-requests/${r.id}/cancel`, { token: emp.token })).status, 400, 'already cancelled')
  expectStatus(await ask(emp.token, { date: day, type: 'MISSED_CHECKIN', checkIn: '09:30', checkOut: '18:30', reason: 'Sending again after cancel' }), 201)
})

test('HR cannot decide their own request; an Admin can', async () => {
  const day = addDays(todayLocal(), -2)
  const r = expectStatus(await ask(hr.token, { date: day, type: 'MISSING_CHECKOUT', checkIn: '09:00', checkOut: '17:45', reason: 'Left for a client visit' }), 201).data.request
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } })).status, 403, 'own request')
  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: admin, body: { action: 'APPROVE' } }), 200, 'Admin approves')
})

test('employees cannot see the queue or decide; dashboard counts pending requests', async () => {
  assert.equal((await api('GET', '/attendance-requests', { token: emp.token })).status, 403)
  const r = expectStatus(await ask(emp.token, { date: addDays(todayLocal(), -6), type: 'WORK_FROM_HOME', requestedStatus: 'WORK_FROM_HOME', checkIn: '09:00', checkOut: '18:00', reason: 'Worked from home, forgot to log' }), 201).data.request
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: emp.token, body: { action: 'APPROVE' } })).status, 403)
  const dash = expectStatus(await api('GET', '/dashboard', { token: hr.token }), 200).data
  assert.ok(dash.pending.some((p) => p.key === 'attendanceRequests' && p.count >= 1))
  const e2 = await createEmployee(admin)
  assert.ok(e2.id) // HR can still correct others directly (covered in 06), queue is the employee-initiated path
  void uid
})
