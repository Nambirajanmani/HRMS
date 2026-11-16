// Manager portal, Phase 3: team attendance. Views limited to the team and matching raw records;
// correction requests decided by the employee's manager (final); managers never edit directly.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { api, adminToken, expectStatus, createEmployee, createDepartment, uid, todayLocal, addDays, isWorkingDay, daysBetween, createPersonWithRole } from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
let admin, hr, dept, mgr, mgrB, m1, m2, b1, solo
const t = todayLocal()
// A month no other test locks with payroll: four months back (04 locks last month, 11/14 the two before)
const pm = (() => {
  let first = `${t.slice(0, 7)}-01`
  for (let i = 0; i < 4; i += 1) first = `${addDays(first, -1).slice(0, 7)}-01`
  const last = addDays(`${addDays(first, 40).slice(0, 7)}-01`, -1)
  return { first, last, ym: first.slice(0, 7) }
})()

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Team att ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  mgr = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  mgrB = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  m1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  m2 = await createEmployee(admin, { departmentId: dept.id, managerId: mgr.employee.id })
  b1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgrB.employee.id })
  solo = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id })
  // HR records some of last month for m2: 3 present, 1 late, 1 absent
  const days = daysBetween(pm.first, pm.last).filter(isWorkingDay).slice(0, 5)
  const statuses = ['PRESENT', 'PRESENT', 'PRESENT', 'LATE', 'ABSENT']
  for (let i = 0; i < days.length; i += 1) {
    const st = statuses[i]
    expectStatus(await api('PUT', '/attendance/correct', { token: hr.token, body: { employeeId: m2.id, date: days[i], status: st, ...(st !== 'ABSENT' && { checkIn: st === 'LATE' ? '10:15' : '09:30', checkOut: '18:30' }), reason: 'From the register' } }), 200)
  }
})

test('team attendance views show only the team and match the records', async () => {
  const daily = expectStatus(await api('GET', `/team/attendance/daily?date=${t}`, { token: mgr.token }), 200).data
  assert.deepEqual(daily.rows.map((r) => r.employee.id).sort(), [m1.employee.id, m2.id].sort())
  const month = expectStatus(await api('GET', `/team/attendance/monthly?month=${pm.ym}`, { token: mgr.token }), 200).data
  assert.ok(!month.rows.some((r) => r.employee.id === b1.employee.id), 'other team excluded')
  const row = month.rows.find((r) => r.employee.id === m2.id)
  const raw = await db.attendance.groupBy({ by: ['status'], where: { employeeId: m2.id, date: { gte: new Date(`${pm.first}T00:00:00Z`), lte: new Date(`${pm.last}T00:00:00Z`) } }, _count: { _all: true } })
  const count = (s) => raw.find((x) => x.status === s)?._count._all || 0
  assert.equal(row.counts.PRESENT, count('PRESENT'))
  assert.equal(row.counts.LATE, count('LATE'))
  assert.ok(row.counts.ABSENT >= count('ABSENT'))
  expectStatus(await api('GET', `/team/attendance/members/${m2.id}?month=${pm.ym}`, { token: mgr.token }), 200)
  assert.equal((await api('GET', `/team/attendance/members/${b1.employee.id}?month=${pm.ym}`, { token: mgr.token })).status, 403, 'other team member')
  assert.equal((await api('GET', `/team/attendance/monthly?month=2026-13`, { token: mgr.token })).status, 400)
  const csv = await api('GET', `/team/attendance/export?month=${pm.ym}`, { token: mgr.token })
  assert.equal(csv.status, 200)
  assert.ok(String(csv.body).includes(m2.employeeId) && !String(csv.body).includes(b1.employee.employeeId))
})

test('a team member\'s correction request goes to their manager, whose decision is final', async () => {
  const day = addDays(t, -2)
  const r = expectStatus(await api('POST', '/attendance-requests', { token: m1.token, body: { date: day, type: 'MISSING_CHECKOUT', checkIn: '09:10', checkOut: '18:20', reason: 'Forgot to check out' } }), 201).data.request
  assert.equal(r.stage, 'MANAGER')
  assert.equal(r.approverEmployeeId, mgr.employee.id)
  const notes = expectStatus(await api('GET', '/notifications', { token: mgr.token }), 200).data.notifications
  assert.ok(notes.some((n) => n.type === 'ATTENDANCE' && n.link.startsWith('/team/attendance')), 'manager notified')
  const queue = expectStatus(await api('GET', '/team/attendance-requests', { token: mgr.token }), 200).data
  assert.ok(queue.requests.some((x) => x.id === r.id) && queue.pending >= 1)
  const hrQueue = expectStatus(await api('GET', '/attendance-requests?stage=HR', { token: hr.token }), 200).data.requests
  assert.ok(!hrQueue.some((x) => x.id === r.id), 'not in the HR queue')
  const dash = expectStatus(await api('GET', '/dashboard', { token: hr.token }), 200).data
  const before = dash.pending.find((p) => p.key === 'attendanceRequests')?.count || 0

  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgrB.token, body: { action: 'APPROVE' } })).status, 403, 'another manager')
  assert.ok(!expectStatus(await api('GET', '/team/attendance-requests', { token: mgrB.token }), 200).data.requests.some((x) => x.id === r.id))
  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgr.token, body: { action: 'APPROVE', comment: 'Confirmed with the team' } }), 200, 'manager approves')

  const rec = await db.attendance.findFirst({ where: { employeeId: m1.employee.id, date: new Date(`${day}T00:00:00Z`) } })
  assert.equal(rec.source, 'MANUAL')
  assert.equal(rec.correctedById, mgr.user.id, 'fixed by the manager, no HR step')
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: hr.token, body: { action: 'REJECT', comment: 'Late' } })).status, 400, 'already decided')
  const emp = expectStatus(await api('GET', '/notifications', { token: m1.token }), 200).data.notifications
  assert.ok(emp.some((n) => /approved/.test(n.message)))
  void before
})

test('rejection needs a comment; other routes go to HR', async () => {
  const r = expectStatus(await api('POST', '/attendance-requests', { token: m1.token, body: { date: addDays(t, -3), type: 'WRONG_TIME', checkIn: '08:00', checkOut: '20:00', reason: 'Times look wrong to me' } }), 201).data.request
  assert.equal((await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgr.token, body: { action: 'REJECT' } })).status, 400)
  expectStatus(await api('POST', `/attendance-requests/${r.id}/decision`, { token: mgr.token, body: { action: 'REJECT', comment: 'You left at 17:00 that day' } }), 200)

  const s = expectStatus(await api('POST', '/attendance-requests', { token: solo.token, body: { date: addDays(t, -2), type: 'MISSED_CHECKIN', checkIn: '09:00', checkOut: '18:00', reason: 'Phone was dead' } }), 201).data.request
  assert.equal(s.stage, 'HR', 'no manager -> HR')
  assert.equal((await api('POST', `/attendance-requests/${s.id}/decision`, { token: mgr.token, body: { action: 'APPROVE' } })).status, 403)
  expectStatus(await api('POST', `/attendance-requests/${s.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } }), 200)

  const own = expectStatus(await api('POST', '/attendance-requests', { token: mgr.token, body: { date: addDays(t, -2), type: 'MISSING_CHECKOUT', checkIn: '09:00', checkOut: '18:00', reason: 'Client visit ran late' } }), 201).data.request
  assert.equal(own.stage, 'HR', 'a manager\'s own request goes to HR')
  assert.equal((await api('POST', `/attendance-requests/${own.id}/decision`, { token: mgr.token, body: { action: 'APPROVE' } })).status, 403, 'not self-approved')
})

test('managers cannot edit attendance directly', async () => {
  for (const [m, p, body] of [
    ['PUT', '/attendance/correct', { employeeId: m2.id, date: addDays(t, -1), status: 'PRESENT', checkIn: '09:00', checkOut: '18:00', reason: 'Direct edit' }],
    ['POST', '/attendance/revert', { employeeId: m2.id, date: addDays(t, -1), reason: 'Direct edit' }],
    ['GET', '/attendance-requests'],
  ]) assert.equal((await api(m, p, { token: mgr.token, body })).status, 403, `${m} ${p}`)
  await db.$disconnect()
})
