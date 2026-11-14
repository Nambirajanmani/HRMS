// HR portal, Phase 3: departments, designations and the reporting structure.
// "Done when": every employee has a valid manager and department/manager changes are recorded.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, createDepartment, uid, todayLocal, addDays, createPersonWithRole } from './helpers.mjs'

let admin, hr, dept

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Org ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
})

const history = async (token, id) => expectStatus(await api('GET', `/employees/${id}/manager-history`, { token }), 200).data.history

test('HR manages departments, heads and designations', async () => {
  const t = hr.token
  const parent = expectStatus(await api('POST', '/departments', { token: t, body: { name: `Operations ${uid()}` } }), 201).data.department
  const head = await createEmployee(admin, { departmentId: parent.id })
  expectStatus(await api('PUT', `/departments/${parent.id}`, { token: t, body: { name: parent.name, managerId: head.id } }), 200, 'assign head')
  const child = expectStatus(await api('POST', '/departments', { token: t, body: { name: `Ops Support ${uid()}`, parentId: parent.id } }), 201).data.department
  const pos = expectStatus(await api('POST', '/positions', { token: t, body: { title: `Analyst ${uid()}`, departmentId: child.id, minSalary: 20000, maxSalary: 40000 } }), 201).data
  expectStatus(await api('PUT', `/positions/${(pos.position || pos).id}`, { token: t, body: { title: `Senior Analyst ${uid()}` } }), 200, 'edit designation')
  const member = await createEmployee(admin, { departmentId: child.id })
  assert.equal((await api('PATCH', `/departments/${child.id}/status`, { token: t, body: { isActive: false } })).status, 400, 'cannot deactivate with employees')
  expectStatus(await api('POST', `/departments/${child.id}/move-employees`, { token: t, body: { targetDepartmentId: parent.id, employeeIds: [member.id] } }), 200, 'move between departments')
  const logs = expectStatus(await api('GET', '/audit-logs?resource=departments&limit=20', { token: t }), 200).data.logs
  assert.ok(logs.length >= 3, 'department changes recorded')
})

test('manager changes are recorded with an effective date', async () => {
  const t = hr.token
  const boss1 = await createEmployee(admin, { departmentId: dept.id })
  const boss2 = await createEmployee(admin, { departmentId: dept.id })
  const e = expectStatus(await api('POST', '/employees', { token: t, body: { firstName: 'Team', lastName: `Member ${uid()}`, email: `tm.${uid()}@example.com`, hireDate: '2025-03-03', departmentId: dept.id, managerId: boss1.id } }), 201).data.employee
  let h = await history(t, e.id)
  assert.equal(h.length, 1)
  assert.equal(h[0].to.id, boss1.id)
  assert.equal(h[0].effectiveDate.slice(0, 10), '2025-03-03', 'initial manager effective from joining')

  const eff = addDays(todayLocal(), -5)
  expectStatus(await api('PUT', `/employees/${e.id}`, { token: t, body: { managerId: boss2.id, managerEffectiveDate: eff, managerChangeReason: 'Team restructure' } }), 200)
  h = await history(t, e.id)
  assert.equal(h.length, 2)
  assert.equal(h[0].from.id, boss1.id)
  assert.equal(h[0].to.id, boss2.id)
  assert.equal(h[0].effectiveDate.slice(0, 10), eff)
  assert.equal(h[0].reason, 'Team restructure')
  assert.equal(h[0].changedBy, `${hr.employee.firstName} ${hr.employee.lastName}`)

  assert.equal((await api('PUT', `/employees/${e.id}`, { token: t, body: { managerId: boss1.id, managerEffectiveDate: '2025-01-01' } })).status, 400, 'before joining date')
  expectStatus(await api('PUT', `/employees/${e.id}`, { token: t, body: { city: 'Salem' } }), 200)
  assert.equal((await history(t, e.id)).length, 2, 'other edits do not add history')
})

test('nobody can report to their own team member', async () => {
  const t = hr.token
  const a = await createEmployee(admin, { departmentId: dept.id })
  const b = await createEmployee(admin, { departmentId: dept.id, managerId: a.id })
  const c = await createEmployee(admin, { departmentId: dept.id, managerId: b.id })
  assert.equal((await api('PUT', `/employees/${a.id}`, { token: t, body: { managerId: c.id } })).status, 400, 'A -> C where C reports to A')
  assert.equal((await api('PUT', `/employees/${a.id}`, { token: t, body: { managerId: a.id } })).status, 400, 'own manager')
  assert.equal((await api('POST', '/employees/reassign-manager', { token: t, body: { employeeIds: [a.id], toManagerId: c.id, reason: 'Testing loops' } })).status, 400, 'reassign loop')
})

test('reassigning a team moves everyone, records history, and unblocks the old manager\'s exit', async () => {
  const t = hr.token
  const leaving = await createEmployee(admin, { departmentId: dept.id })
  const newBoss = await createEmployee(admin, { departmentId: dept.id })
  const r1 = await createEmployee(admin, { departmentId: dept.id, managerId: leaving.id })
  const r2 = await createEmployee(admin, { departmentId: dept.id, managerId: leaving.id })
  const blocked = await api('POST', `/employees/${leaving.id}/exit`, { token: t, body: { lastWorkingDay: todayLocal(), reason: 'Resigned' } })
  assert.equal(blocked.status, 400, 'exit blocked while people report to them')
  assert.equal((await api('POST', '/employees/reassign-manager', { token: t, body: { employeeIds: [r1.id, r2.id], toManagerId: newBoss.id } })).status, 400, 'reason required')
  const res = expectStatus(await api('POST', '/employees/reassign-manager', { token: t, body: { employeeIds: [r1.id, r2.id], toManagerId: newBoss.id, reason: 'Manager leaving' } }), 200).data
  assert.equal(res.moved, 2)
  for (const id of [r1.id, r2.id]) {
    const h = await history(t, id)
    assert.equal(h[0].to.id, newBoss.id)
    assert.equal(h[0].reason, 'Manager leaving')
  }
  expectStatus(await api('POST', `/employees/${leaving.id}/exit`, { token: t, body: { lastWorkingDay: todayLocal(), reason: 'Resigned' } }), 200, 'exit after reassignment')
})

test('organisation tree and reporting problems', async () => {
  const t = hr.token
  const d = await createDepartment(admin, `Tree ${uid()}`)
  const top = await createEmployee(admin, { departmentId: d.id })
  expectStatus(await api('PUT', `/departments/${d.id}`, { token: t, body: { name: d.name, managerId: top.id } }), 200)
  const mid = await createEmployee(admin, { departmentId: d.id, managerId: top.id })
  const leaf = await createEmployee(admin, { departmentId: d.id, managerId: mid.id })
  const orphan = await createEmployee(admin, { departmentId: d.id })
  const chart = expectStatus(await api('GET', `/employees/org-chart?departmentId=${d.id}`, { token: t }), 200).data
  const byId = new Map(chart.nodes.map((n) => [n.id, n]))
  assert.equal(byId.get(leaf.id).managerId, mid.id)
  assert.equal(byId.get(mid.id).managerId, top.id)
  assert.equal(byId.get(top.id).directReports, 1)
  assert.ok(chart.roots.includes(top.id) && chart.roots.includes(orphan.id))
  assert.ok(chart.issues.noManager.some((n) => n.id === orphan.id), 'missing manager flagged')
  assert.ok(!chart.issues.noManager.some((n) => n.id === top.id), 'head of a top-level department is allowed no manager')

  const dash = expectStatus(await api('GET', '/dashboard', { token: t }), 200).data
  assert.ok(dash.pending.some((p) => p.key === 'noManager' && p.count >= 1), 'dashboard shows missing managers')

  const emp = await createPersonWithRole(admin, 'EMPLOYEE')
  assert.equal((await api('GET', '/employees/org-chart', { token: emp.token })).status, 403)
  assert.equal((await api('POST', '/employees/reassign-manager', { token: emp.token, body: {} })).status, 403)
})
