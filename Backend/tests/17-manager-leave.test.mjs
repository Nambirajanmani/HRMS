// Manager portal, Phase 4: leave approval inbox and team calendar.
// "Done when": every route works (approve, reject, cancel, manager's own leave, absent manager)
// and balances change only after final approval.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { api, adminToken, expectStatus, createDepartment, uid, todayLocal, addDays, nextWorkingDay, createLeaveType, createPersonWithRole } from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
let admin, hr, dept, mgr, mgr2, e1, e2, e3, casual, sick
const t = todayLocal()
const year = Number(t.slice(0, 4))
let cursor = nextWorkingDay(addDays(t, 10))
const next = () => { const d = cursor; cursor = nextWorkingDay(addDays(cursor, 1)); return d }
const apply = (s, day, policy = casual, reason = 'Personal work') => api('POST', '/leave', { token: s.token, body: { policyId: policy.id, startDate: day, endDate: day, reason } })
const decide = (tok, id, body) => api('POST', `/leave/${id}/decision`, { token: tok, body })
const bal = async (empId) => db.leaveBalance.findFirst({ where: { employeeId: empId, policyId: casual.id, year } })

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Leave inbox ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  mgr = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  mgr2 = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  e1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  e2 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  e3 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  casual = await createLeaveType(admin, { name: `Casual ${uid()}`, daysAllowed: 20 })
  sick = await createLeaveType(admin, { name: `Sick ${uid()}`, leaveType: 'SICK', daysAllowed: 10 })
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year } }), 200)
})
after(async () => { await db.$disconnect() })

test('inbox shows balance and who else is away; a clash only warns', async () => {
  const D = next()
  for (const s of [e2, e3]) {
    const r = expectStatus(await apply(s, D), 201).data.request
    expectStatus(await decide(mgr.token, r.id, { action: 'APPROVE' }), 200)
  }
  const r1 = expectStatus(await apply(e1, D), 201, 'not blocked by the clash').data.request
  const inbox = expectStatus(await api('GET', '/leave/team', { token: mgr.token }), 200).data
  const row = inbox.requests.find((x) => x.id === r1.id)
  assert.ok(row, 'in the inbox')
  assert.equal(row.balance.remaining, 20)
  assert.equal(row.alsoAway.length, 2)
  assert.equal(row.clash, true, 'two others away = clash warning (threshold 2)')
  const cal = expectStatus(await api('GET', `/team/calendar?month=${D.slice(0, 7)}`, { token: mgr.token }), 200).data
  assert.equal(cal.days[D].away.length, 3)
  assert.ok(cal.clashDays.includes(D))
  const filtered = expectStatus(await api('GET', `/team/calendar?month=${D.slice(0, 7)}&employeeId=${e1.employee.id}`, { token: mgr.token }), 200).data
  assert.ok(filtered.leaves.every((l) => l.employeeId === e1.employee.id))
  const outside = await createPersonWithRole(admin, 'EMPLOYEE')
  assert.equal((await api('GET', `/team/calendar?month=${D.slice(0, 7)}&employeeId=${outside.employee.id}`, { token: mgr.token })).status, 403)

  // approve -> HR final; balance only moves at the end
  expectStatus(await decide(mgr.token, r1.id, { action: 'APPROVE' }), 200)
  assert.equal((await bal(e1.employee.id)).used, 0, 'not after the manager step')
  expectStatus(await decide(hr.token, r1.id, { action: 'APPROVE' }), 200)
  assert.equal((await bal(e1.employee.id)).used, 1, 'after HR')
})

test('cancelling approved leave is a request the manager reviews', async () => {
  const D = next()
  const r = expectStatus(await apply(e1, D), 201).data.request
  expectStatus(await decide(mgr.token, r.id, { action: 'APPROVE' }), 200)
  expectStatus(await decide(hr.token, r.id, { action: 'APPROVE' }), 200)
  const usedBefore = (await bal(e1.employee.id)).used
  assert.equal((await api('POST', `/leave/${r.id}/cancel`, { token: e1.token, body: {} })).status, 400, 'reason required')
  const c = expectStatus(await api('POST', `/leave/${r.id}/cancel`, { token: e1.token, body: { reason: 'Trip postponed' } }), 200).data.request
  assert.equal(c.status, 'APPROVED', 'still approved until the manager agrees')
  assert.equal((await bal(e1.employee.id)).used, usedBefore)
  const inbox = expectStatus(await api('GET', '/leave/team?view=cancellations', { token: mgr.token }), 200).data
  assert.ok(inbox.requests.some((x) => x.id === r.id) && inbox.cancellations >= 1)
  assert.equal((await api('POST', `/leave/${r.id}/cancel-decision`, { token: mgr.token, body: { action: 'REJECT' } })).status, 400, 'comment required to refuse')
  expectStatus(await api('POST', `/leave/${r.id}/cancel-decision`, { token: mgr.token, body: { action: 'REJECT', comment: 'Release day, please keep it' } }), 200)
  assert.equal((await db.leaveRequest.findUnique({ where: { id: r.id } })).status, 'APPROVED')
  expectStatus(await api('POST', `/leave/${r.id}/cancel`, { token: e1.token, body: { reason: 'Really postponed now' } }), 200)
  assert.equal((await api('POST', `/leave/${r.id}/cancel-decision`, { token: mgr2.token, body: { action: 'APPROVE' } })).status, 403, 'another manager')
  expectStatus(await api('POST', `/leave/${r.id}/cancel-decision`, { token: mgr.token, body: { action: 'APPROVE' } }), 200)
  assert.equal((await db.leaveRequest.findUnique({ where: { id: r.id } })).status, 'CANCELLED')
  assert.equal((await bal(e1.employee.id)).used, usedBefore - 1, 'balance restored')
})

test('a delegate covers while the manager is away, and sees the team', async () => {
  const waiting = expectStatus(await apply(e2, next()), 201).data.request
  assert.equal(waiting.approverEmployeeId, mgr.employee.id)
  assert.equal((await api('POST', '/team/delegations', { token: mgr.token, body: { delegateId: e3.employee.id, startDate: t, endDate: addDays(t, 7) } })).status, 400, 'an ordinary employee cannot cover')
  assert.equal((await api('POST', '/team/delegations', { token: mgr.token, body: { delegateId: mgr.employee.id, startDate: t, endDate: addDays(t, 7) } })).status, 400, 'not yourself')
  const d = expectStatus(await api('POST', '/team/delegations', { token: mgr.token, body: { delegateId: mgr2.employee.id, startDate: t, endDate: addDays(t, 7), reason: 'Annual leave' } }), 201).data.delegation
  assert.equal((await api('POST', '/team/delegations', { token: mgr.token, body: { delegateId: mgr2.employee.id, startDate: addDays(t, 3), endDate: addDays(t, 9) } })).status, 400, 'overlap')
  assert.equal((await db.leaveRequest.findUnique({ where: { id: waiting.id } })).approverEmployeeId, mgr2.employee.id, 'waiting request handed to the delegate')
  const r = expectStatus(await apply(e1, next()), 201).data.request
  assert.equal(r.approverEmployeeId, mgr2.employee.id, 'new request goes to the delegate')
  const team = expectStatus(await api('GET', '/team/members', { token: mgr2.token }), 200).data.members.map((m) => m.id)
  assert.ok(team.includes(e1.employee.id), 'delegate sees the team while covering')
  expectStatus(await decide(mgr2.token, r.id, { action: 'APPROVE' }), 200, 'delegate approves')
  expectStatus(await api('DELETE', `/team/delegations/${d.id}`, { token: mgr.token }), 200)
  assert.equal((await db.leaveRequest.findUnique({ where: { id: waiting.id } })).approverEmployeeId, mgr.employee.id, 'handed back')
  assert.ok(!expectStatus(await api('GET', '/team/members', { token: mgr2.token }), 200).data.members.some((m) => m.id === e1.employee.id))
})

test('manager away without a delegate: requests go straight to HR; own leave never self-approved', async () => {
  const own = expectStatus(await apply(mgr, nextWorkingDay(t), sick, 'Unwell'), 201).data.request
  assert.equal(own.stage, 'HR')
  assert.equal((await decide(mgr.token, own.id, { action: 'APPROVE' })).status, 403)
  expectStatus(await decide(hr.token, own.id, { action: 'APPROVE' }), 200)
  // today may be a weekly off, so record an approved absence covering today directly
  await db.leaveRequest.create({ data: { employeeId: mgr.employee.id, policyId: sick.id, startDate: new Date(`${addDays(t, -1)}T00:00:00Z`), endDate: new Date(`${addDays(t, 1)}T00:00:00Z`), days: 1, reason: 'Away', status: 'APPROVED', stage: 'HR' } })
  const r = expectStatus(await apply(e3, next()), 201).data.request
  assert.equal(r.stage, 'HR', 'manager on leave today, no delegate')
  assert.equal(r.approverEmployeeId, null)
})

test('reminder after 2 days, escalation to HR after 5', async () => {
  const D = next()
  const r = expectStatus(await apply(e2, D), 201).data.request // manager is back tomorrow? today's leave makes him absent, so use a delegate-free direct check
  if (r.stage !== 'MANAGER') {
    // the manager is on leave today (previous test); point the request at the manager directly for this check
    await db.leaveRequest.update({ where: { id: r.id }, data: { stage: 'MANAGER', approverEmployeeId: mgr.employee.id } })
  }
  await db.leaveRequest.update({ where: { id: r.id }, data: { createdAt: new Date(Date.now() - 3 * 86400000) } })
  const first = expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200).data
  assert.ok(first.reminded >= 1)
  const notes = expectStatus(await api('GET', '/notifications?limit=50', { token: mgr.token }), 200).data.notifications
  assert.ok(notes.some((n) => /Reminder/.test(n.message)))
  const again = expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200).data
  assert.equal(again.reminded, 0, 'reminded once')
  await db.leaveRequest.update({ where: { id: r.id }, data: { createdAt: new Date(Date.now() - 6 * 86400000) } })
  const esc = expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200).data
  assert.ok(esc.escalated >= 1)
  const after = await db.leaveRequest.findUnique({ where: { id: r.id } })
  assert.equal(after.stage, 'HR')
  assert.ok(after.escalatedAt)
  expectStatus(await decide(hr.token, r.id, { action: 'APPROVE' }), 200, 'HR can now decide')
})

test('manager changed mid-request: the waiting request follows the new manager', async () => {
  const r = await db.leaveRequest.create({ data: { employeeId: e1.employee.id, policyId: casual.id, startDate: new Date(`${next()}T00:00:00Z`), endDate: new Date(`${cursor}T00:00:00Z`), days: 1, reason: 'Moved team', status: 'PENDING', stage: 'MANAGER', approverEmployeeId: mgr.employee.id } })
  expectStatus(await api('PUT', `/employees/${e1.employee.id}`, { token: hr.token, body: { managerId: mgr2.employee.id, managerChangeReason: 'Team change' } }), 200)
  assert.equal((await db.leaveRequest.findUnique({ where: { id: r.id } })).approverEmployeeId, mgr2.employee.id)
})

test('minimum notice for planned leave (setting), never for sick leave', async () => {
  expectStatus(await api('PUT', '/settings', { token: admin, body: { values: { 'approvals.minNoticeDays': 5 } } }), 200)
  const soon = nextWorkingDay(addDays(t, 1))
  const res = await apply(e2, soon)
  assert.equal(res.status, 400)
  assert.equal(res.body.code, 'NOTICE_TOO_SHORT')
  expectStatus(await apply(e2, soon, sick, 'Fever'), 201, 'sick leave allowed at short notice')
  expectStatus(await api('PUT', '/settings', { token: admin, body: { values: { 'approvals.minNoticeDays': 0 } } }), 200)
})
