// Manager portal, Phase 5: dashboard, team reports and notifications.
// "Done when": no Manager screen shows a hardcoded number or any person outside the team.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { api, adminToken, expectStatus, createDepartment, uid, todayLocal, addDays, nextWorkingDay, createLeaveType, createPersonWithRole } from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
let admin, hr, mgr, other, e1, e2, e3, outsider, casual
const t = todayLocal()
const year = Number(t.slice(0, 4))
const at = (d) => new Date(`${d}T00:00:00Z`)

before(async () => {
  admin = await adminToken()
  const dept = await createDepartment(admin, `Dash ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  mgr = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  other = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  e1 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  e2 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  e3 = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  outsider = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: other.employee.id })
  casual = await createLeaveType(admin, { name: `Casual ${uid()}`, daysAllowed: 12 })
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year } }), 200)
  // birthday in 5 days, work anniversary in 9 days, probation ending in 10 days
  await db.employee.update({ where: { id: e1.employee.id }, data: { dateOfBirth: at(`1990-${addDays(t, 5).slice(5)}`) } })
  await db.employee.update({ where: { id: e2.employee.id }, data: { hireDate: at(`${year - 2}-${addDays(t, 9).slice(5)}`) } })
  await db.employee.update({ where: { id: e3.employee.id }, data: { employmentStatus: 'PROBATION', probationEndDate: at(addDays(t, 10)) } })
})
after(async () => { await db.$disconnect() })

test('dashboard: real figures for my team only', async () => {
  const pend = expectStatus(await api('POST', '/leave', { token: e1.token, body: { policyId: casual.id, startDate: nextWorkingDay(addDays(t, 3)), endDate: nextWorkingDay(addDays(t, 3)), reason: 'Family visit' } }), 201).data.request
  await db.leaveRequest.create({ data: { employeeId: outsider.employee.id, policyId: casual.id, startDate: at(addDays(t, 2)), endDate: at(addDays(t, 2)), days: 1, reason: 'x', status: 'APPROVED' } })
  const d = expectStatus(await api('GET', '/team/dashboard', { token: mgr.token }), 200).data
  assert.equal(d.teamSize, 3)
  assert.ok(d.pending.leave >= 1 && d.pending.total >= d.pending.leave)
  assert.ok(d.upcomingLeave.some((l) => l.id === pend.id), 'my team member\'s upcoming leave')
  assert.ok(!d.upcomingLeave.some((l) => l.employeeId === outsider.employee.id), 'nobody from another team')
  const types = d.events.map((ev) => `${ev.type}:${ev.employeeId}`)
  assert.ok(types.includes(`BIRTHDAY:${e1.employee.id}`))
  assert.ok(types.includes(`ANNIVERSARY:${e2.employee.id}`))
  assert.ok(types.includes(`PROBATION_END:${e3.employee.id}`))
  if (d.dayType === 'WORKING') {
    const sum = d.today.present + d.today.late + d.today.absent + d.today.onLeave + d.today.notCheckedIn
    assert.equal(sum - d.today.workFromHome - d.today.halfDay, 3, 'everyone accounted for today')
  }
  assert.ok(Array.isArray(d.trend))
  assert.equal((await api('GET', '/team/dashboard', { token: e1.token })).status, 403, 'not for employees')
})

test('reports are limited to the team and export as CSV', async () => {
  // a working day in the current month so far (or today)
  const from = `${t.slice(0, 7)}-01`
  for (const type of ['attendance', 'leave', 'approvals']) {
    const r = expectStatus(await api('GET', `/team/reports/${type}?from=${from}&to=${t}`, { token: mgr.token }), 200, type).data
    const names = JSON.stringify(r.rows)
    assert.ok(!names.includes(outsider.employee.lastName), `${type}: nobody from another team`)
    const csv = await api('GET', `/team/reports/${type}?from=${from}&to=${t}&format=csv`, { token: mgr.token })
    assert.equal(csv.status, 200)
    assert.match(csv.headers.get('content-type'), /text\/csv/)
  }
  const att = expectStatus(await api('GET', `/team/reports/attendance?from=${from}&to=${t}`, { token: mgr.token }), 200).data
  assert.equal(att.rows.length, 3)
  const av = expectStatus(await api('GET', `/team/reports/availability?from=${t}&to=${addDays(t, 20)}`, { token: mgr.token }), 200).data
  assert.equal(av.teamSize, 3)
  assert.ok(av.days.every((day) => day.off || day.away.every((a) => a.employeeId !== outsider.employee.id)))
  assert.equal((await api('GET', `/team/reports/availability?from=${t}&to=${addDays(t, 90)}`, { token: mgr.token })).status, 400, 'two months at most')
  assert.equal((await api('GET', `/team/reports/attendance?from=${t}&to=${addDays(t, -3)}`, { token: mgr.token })).status, 400, 'end before start')
  assert.equal((await api('GET', '/team/reports/salary', { token: mgr.token })).status, 400)
  assert.equal((await api('GET', '/team/reports/attendance', { token: e1.token })).status, 403)
})

test('leave report counts approved days in the range; approvals report measures my turnaround', async () => {
  const D = nextWorkingDay(addDays(t, 30))
  const r = expectStatus(await api('POST', '/leave', { token: e2.token, body: { policyId: casual.id, startDate: D, endDate: D, reason: 'Wedding' } }), 201).data.request
  expectStatus(await api('POST', `/leave/${r.id}/decision`, { token: mgr.token, body: { action: 'APPROVE' } }), 200)
  expectStatus(await api('POST', `/leave/${r.id}/decision`, { token: hr.token, body: { action: 'APPROVE' } }), 200)
  const lv = expectStatus(await api('GET', `/team/reports/leave?from=${D}&to=${D}`, { token: mgr.token }), 200).data
  const row = lv.rows.find((x) => x.employeeId === e2.employee.id)
  assert.equal(row.totalTaken, 1)
  assert.equal(row.byType.find((b) => b.policyId === casual.id).remaining, 11)
  const ap = expectStatus(await api('GET', `/team/reports/approvals?from=${t}&to=${t}`, { token: mgr.token }), 200).data
  const mine = ap.rows.find((x) => x.id === r.id)
  assert.equal(mine.myDecision, 'APPROVED')
  assert.ok(mine.turnaroundHours !== null && mine.turnaroundHours >= 0)
  assert.ok(ap.summary.approvedByMe >= 1)
  assert.ok(ap.summary.waitingForMe >= 1, 'the earlier request still waits for me')
})

test('probation ending: the manager is told as well as HR, once', async () => {
  expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200)
  expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200)
  const mine = await db.notification.findMany({ where: { userId: mgr.user.id, message: { contains: 'probation' } } })
  assert.equal(mine.length, 1)
  assert.match(mine[0].message, new RegExp(e3.employee.lastName))
  const hrNotes = await db.notification.count({ where: { userId: hr.user.id, message: { contains: e3.employee.lastName } } })
  assert.ok(hrNotes >= 1, 'HR still told')
  const otherNotes = await db.notification.count({ where: { userId: other.user.id, message: { contains: e3.employee.lastName } } })
  assert.equal(otherNotes, 0)
})
