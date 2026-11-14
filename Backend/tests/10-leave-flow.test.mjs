// HR portal, Phase 5: leave goes Employee -> Manager -> HR, with the agreed exceptions.
// "Done when": every leave scenario routes correctly and balances stay accurate.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import {
  api, adminToken, expectStatus, createEmployee, createDepartment, approveAndLogin, uid, todayLocal, addDays,
  nextWorkingDay, createLeaveType, createPersonWithRole,
} from './helpers.mjs'

let admin, dept, hr, hr2, mgr, emp, policy
let cursor = nextWorkingDay(addDays(todayLocal(), 10)) // each request takes the next free working day

const nextDay = () => { const d = cursor; cursor = nextWorkingDay(addDays(cursor, 1)); return d }
const apply = async (session) => {
  const d = nextDay()
  return expectStatus(await api('POST', '/leave', { token: session.token, body: { policyId: policy.id, startDate: d, endDate: d, reason: 'Personal work' } }), 201, 'apply').data.request
}
const decide = (token, id, body) => api('POST', `/leave/${id}/decision`, { token, body })
const balanceOf = async (employeeId) => {
  const rows = expectStatus(await api('GET', `/leave-balances?employeeId=${employeeId}&year=${cursor.slice(0, 4)}`, { token: admin }), 200).data.balances
  return rows.find((b) => b.policyId === policy.id)
}

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Leave flow ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  hr2 = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  mgr = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  emp = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id, managerId: mgr.employee.id })
  policy = await createLeaveType(admin, { name: `Flow ${uid()}`, daysAllowed: 15 })
  if (cursor.slice(0, 4) !== addDays(cursor, 40).slice(0, 4)) cursor = nextWorkingDay(`${Number(cursor.slice(0, 4)) + 1}-01-05`) // keep all requests in one year
  expectStatus(await api('POST', '/leave-balances/allocate', { token: admin, body: { year: Number(cursor.slice(0, 4)) } }), 200)
})

test('employee -> manager -> HR; balance changes only on the final approval', async () => {
  const before = await balanceOf(emp.employee.id)
  const r = await apply(emp)
  assert.equal(r.stage, 'MANAGER')
  assert.equal(r.approverEmployeeId, mgr.employee.id)

  const mgrNotes = expectStatus(await api('GET', '/notifications', { token: mgr.token }), 200).data.notifications
  assert.ok(mgrNotes.some((n) => n.type === 'LEAVE' && n.link === '/team/leave'), 'manager notified')
  const team = expectStatus(await api('GET', '/leave/team', { token: mgr.token }), 200).data
  assert.ok(team.requests.some((x) => x.id === r.id) && team.pending >= 1, 'in the manager\'s team queue')

  const early = await decide(hr.token, r.id, { action: 'APPROVE' })
  assert.equal(early.status, 403, 'HR must wait for the manager')
  assert.equal(early.body.code, 'AWAITING_MANAGER')

  const m = expectStatus(await decide(mgr.token, r.id, { action: 'APPROVE', comment: 'Fine by me' }), 200, 'manager approves').data.request
  assert.equal(m.status, 'PENDING')
  assert.equal(m.stage, 'HR')
  assert.equal(m.managerDecision, 'APPROVED')
  assert.equal((await balanceOf(emp.employee.id)).remaining, before.remaining, 'not deducted after manager step')

  const q = expectStatus(await api('GET', '/leave?stage=HR&limit=100', { token: hr.token }), 200).data
  assert.ok(q.requests.some((x) => x.id === r.id), 'now in the HR queue')
  assert.ok(q.stageCounts.HR >= 1)

  expectStatus(await decide(hr.token, r.id, { action: 'APPROVE' }), 200, 'HR final approval')
  const after = await balanceOf(emp.employee.id)
  assert.equal(after.used, before.used + 1)
  assert.equal(after.remaining, before.remaining - 1)

  const notes = expectStatus(await api('GET', '/notifications', { token: emp.token }), 200).data.notifications
  assert.ok(notes.some((n) => /manager approved/i.test(n.message)) && notes.some((n) => /approved/.test(n.message)), 'employee told at both steps')
  const hist = expectStatus(await api('GET', `/audit-logs?resource=leave_requests&search=${r.id}&limit=10`, { token: admin }), 200).data.logs
  assert.ok(hist.length >= 3, 'request, manager step and final decision are all logged')
})

test('manager rejection is final and needs a comment', async () => {
  const before = await balanceOf(emp.employee.id)
  const r = await apply(emp)
  assert.equal((await decide(mgr.token, r.id, { action: 'REJECT' })).status, 400, 'comment required')
  const rej = expectStatus(await decide(mgr.token, r.id, { action: 'REJECT', comment: 'Release week, please move it' }), 200).data.request
  assert.equal(rej.status, 'REJECTED')
  assert.equal(rej.stage, null)
  assert.equal((await balanceOf(emp.employee.id)).remaining, before.remaining)
  assert.equal((await decide(hr.token, r.id, { action: 'APPROVE', comment: 'Overrule' })).status, 403, 'HR cannot overrule; Admin only')
})

test('no usable manager: straight to HR', async () => {
  const solo = await approveAndLogin(admin, await createEmployee(admin, { departmentId: dept.id }))
  const r1 = await apply(solo)
  assert.equal(r1.stage, 'HR', 'no manager')
  // manager exists but has no admin-portal login (an ordinary Employee): cannot act, so HR
  const plainBoss = await createPersonWithRole(admin, 'EMPLOYEE', { departmentId: dept.id })
  const under = await approveAndLogin(admin, await createEmployee(admin, { departmentId: dept.id, managerId: plainBoss.employee.id }))
  const r2 = await apply(under)
  assert.equal(r2.stage, 'HR', 'manager cannot use the approval screens')
  expectStatus(await decide(hr.token, r1.id, { action: 'APPROVE' }), 200)
})

test('a Manager\'s own leave goes to HR; HR\'s own leave goes to an Admin', async () => {
  const rm = await apply(mgr)
  assert.equal(rm.stage, 'HR')
  expectStatus(await decide(hr.token, rm.id, { action: 'APPROVE' }), 200, 'HR approves manager leave')

  const rh = await apply(hr)
  assert.equal(rh.stage, 'ADMIN')
  assert.equal((await decide(hr.token, rh.id, { action: 'APPROVE' })).status, 403, 'own request')
  const other = await decide(hr2.token, rh.id, { action: 'APPROVE' })
  assert.equal(other.status, 403, 'another HR cannot decide HR staff leave')
  assert.equal(other.body.code, 'ADMIN_STAGE')
  const adminNotes = expectStatus(await api('GET', '/notifications?limit=50', { token: admin }), 200).data.notifications
  assert.ok(adminNotes.some((n) => /needs an Admin/.test(n.message)), 'Admins notified')
  expectStatus(await decide(admin, rh.id, { action: 'APPROVE' }), 200, 'Admin decides')
})

test('an Admin can skip the manager step, with a comment, recorded as an override', async () => {
  const r = await apply(emp)
  assert.equal((await decide(admin, r.id, { action: 'APPROVE' })).status, 400, 'comment required to skip')
  const done = expectStatus(await decide(admin, r.id, { action: 'APPROVE', comment: 'Manager on leave, approved directly' }), 200).data.request
  assert.equal(done.status, 'APPROVED')
  assert.equal(done.overridden, true)
})

test('managers only act on their own team, and only at the first step', async () => {
  const solo = await approveAndLogin(admin, await createEmployee(admin, { departmentId: dept.id }))
  const r = await apply(solo) // stage HR, not mgr's team
  assert.equal((await decide(mgr.token, r.id, { action: 'APPROVE' })).status, 403)
  const team = expectStatus(await api('GET', '/leave/team', { token: mgr.token }), 200).data.requests
  assert.ok(!team.some((x) => x.id === r.id))
  const r2 = await apply(emp)
  expectStatus(await decide(mgr.token, r2.id, { action: 'APPROVE' }), 200)
  assert.equal((await decide(mgr.token, r2.id, { action: 'APPROVE' })).status, 403, 'manager cannot give the final approval')
  assert.equal((await api('GET', '/leave/team', { token: emp.token })).status, 403, 'employees have no team queue')
  const hist = expectStatus(await api('GET', '/leave/team?view=history', { token: mgr.token }), 200).data.requests
  assert.ok(hist.some((x) => x.id === r2.id))
})

test('HR manages leave types, holidays and balances (never their own balance)', async () => {
  const t = hr.token
  const lt = await createLeaveType(t, { name: `HR made ${uid()}`, leaveType: 'SICK', daysAllowed: 8, carryForward: true, maxCarryForward: 3 })
  expectStatus(await api('PUT', `/leave-policies/${lt.id}`, { token: t, body: { daysAllowed: 10 } }), 200, 'edit entitlement')
  expectStatus(await api('POST', '/holidays', { token: t, body: { name: 'HR Day', date: `${cursor.slice(0, 4)}-12-24` } }), 201, 'holiday')
  const bal = await balanceOf(emp.employee.id)
  expectStatus(await api('POST', `/leave-balances/${bal.id}/adjust`, { token: t, body: { delta: 2, reason: 'Comp-off for event' } }), 200)
  const own = await balanceOf(hr.employee.id)
  assert.equal((await api('POST', `/leave-balances/${own.id}/adjust`, { token: t, body: { delta: 2, reason: 'For me' } })).status, 403)
})
