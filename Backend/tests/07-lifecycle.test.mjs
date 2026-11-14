// HR portal, Phase 2: onboarding and offboarding checklists, probation, document expiry.
// "Done when": HR completes onboarding of a new employee from start to finish without Admin help.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import {
  api, adminToken, expectStatus, createEmployee, createDepartment, login, uid, todayLocal, addDays, createPersonWithRole,
} from './helpers.mjs'

let admin, hr, dept, manager

const lists = async (token, id) => expectStatus(await api('GET', `/employees/${id}/checklists`, { token }), 200).data
const item = (c, key) => c.items.find((i) => i.key === key)
const tick = (token, empId, itemId, body) => api('PATCH', `/employees/${empId}/checklists/items/${itemId}`, { token, body })

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Lifecycle ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  manager = await createEmployee(admin, { departmentId: dept.id })
})

test('HR onboards a new employee from start to finish without Admin help', async () => {
  const t = hr.token
  const hire = addDays(todayLocal(), -3)
  // 1. Add the employee (on probation, no end date given)
  const e = expectStatus(await api('POST', '/employees', { token: t, body: { firstName: 'New', lastName: `Joiner ${uid()}`, email: `joiner.${uid()}@example.com`, hireDate: hire, employmentStatus: 'PROBATION' } }), 201).data.employee
  const prof = expectStatus(await api('GET', `/employees/${e.id}`, { token: t }), 200).data
  const [y, m, d] = hire.split('-').map(Number)
  const expectedEnd = new Date(Date.UTC(y, m - 1 + 6, Math.min(d, new Date(Date.UTC(y, m - 1 + 7, 0)).getUTCDate()))).toISOString().slice(0, 10)
  assert.equal(prof.probationEndDate.slice(0, 10), expectedEnd, 'probation end suggested from the 6-month setting')

  // 2. Checklist exists automatically
  let c = (await lists(t, e.id)).onboarding
  assert.ok(c, 'onboarding checklist created with the employee')
  assert.deepEqual(c.items.map((i) => i.key), ['profile', 'documents', 'login', 'placement', 'equipment', 'orientation'])
  assert.equal(item(c, 'profile').status, 'DONE')
  assert.equal(item(c, 'login').status, 'PENDING')
  assert.equal(c.complete, false)

  // Automatic items cannot be ticked by hand
  assert.equal((await tick(t, e.id, item(c, 'login').id, { status: 'DONE' })).status, 400, 'auto item')
  // Not applicable needs a note
  assert.equal((await tick(t, e.id, item(c, 'equipment').id, { status: 'NOT_APPLICABLE' })).status, 400, 'N/A without note')

  // 3. Department and manager -> placement ticks itself
  expectStatus(await api('PUT', `/employees/${e.id}`, { token: t, body: { departmentId: dept.id, managerId: manager.id } }), 200)
  // 4. Collect a document (with expiry date) and tick "documents collected"
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('%PDF-1.4\n% id proof\n')], { type: 'application/pdf' }), 'id-proof.pdf')
  form.append('title', 'ID proof')
  form.append('expiresAt', addDays(todayLocal(), 20))
  expectStatus(await api('POST', `/employees/${e.id}/documents`, { token: t, body: form, raw: true }), 201, 'upload document')
  c = (await lists(t, e.id)).onboarding
  expectStatus(await tick(t, e.id, item(c, 'documents').id, { status: 'DONE', note: 'ID proof and offer letter received' }), 200)
  // 5. Approve the login -> login ticks itself; the new employee can sign in
  const approved = expectStatus(await api('POST', `/employees/${e.id}/approve`, { token: t }), 200).data
  await login(approved.credentials.email, approved.credentials.password, 'employee')
  // 6. Equipment and orientation, with who is responsible
  c = (await lists(t, e.id)).onboarding
  expectStatus(await tick(t, e.id, item(c, 'equipment').id, { status: 'DONE', assignedTo: 'IT team' }), 200)
  // a custom item, then remove and re-add one
  c = expectStatus(await api('POST', `/employees/${e.id}/checklists/onboarding/items`, { token: t, body: { label: 'Bank account form', assignedTo: 'Payroll' } }), 201).data.onboarding
  const custom = c.items.find((i) => i.custom)
  assert.equal(custom.label, 'Bank account form')
  assert.equal((await api('DELETE', `/employees/${e.id}/checklists/items/${item(c, 'orientation').id}`, { token: t })).status, 400, 'standard items cannot be deleted')
  expectStatus(await tick(t, e.id, custom.id, { status: 'DONE' }), 200)
  c = expectStatus(await tick(t, e.id, item(c, 'orientation').id, { status: 'DONE' }), 200).data.onboarding

  assert.equal(c.complete, true, `all done: ${JSON.stringify(c.items.map((i) => [i.key, i.status]))}`)
  assert.equal(c.percent, 100)
  const ticked = item(c, 'orientation')
  assert.ok(ticked.completedAt && ticked.completedByName, 'date and person recorded')
  assert.equal(item(c, 'login').completedByName, 'Automatic')

  // Every step was done by HR
  const hrLog = expectStatus(await api('GET', `/audit-logs?resource=checklists&limit=50`, { token: t }), 200).data.logs
  assert.ok(hrLog.length >= 4 && hrLog.every((l) => l.userId === hr.user.id))
})

test('probation: confirm and extend', async () => {
  const t = hr.token
  const e = expectStatus(await api('POST', '/employees', { token: t, body: { firstName: 'Prob', lastName: `Ation ${uid()}`, email: `prob.${uid()}@example.com`, hireDate: '2025-06-02', employmentStatus: 'PROBATION', probationEndDate: '2025-12-02' } }), 201).data.employee
  assert.equal((await api('POST', `/employees/${e.id}/probation/extend`, { token: t, body: { newEndDate: '2025-11-01', reason: 'Needs more time' } })).status, 400, 'earlier date refused')
  assert.equal((await api('POST', `/employees/${e.id}/probation/extend`, { token: t, body: { newEndDate: '2026-03-02' } })).status, 400, 'reason required')
  expectStatus(await api('POST', `/employees/${e.id}/probation/extend`, { token: t, body: { newEndDate: '2026-03-02', reason: 'Needs more time on project work' } }), 200)
  const ov = expectStatus(await api('GET', '/employees/lifecycle/overview', { token: t }), 200).data
  assert.ok(ov.probation.some((p) => p.id === e.id), 'probation ending soon / overdue is listed')
  expectStatus(await api('POST', `/employees/${e.id}/probation/confirm`, { token: t, body: { note: 'Good performance' } }), 200)
  const after = expectStatus(await api('GET', `/employees/${e.id}`, { token: t }), 200).data
  assert.equal(after.employmentStatus, 'ACTIVE')
  assert.ok(after.confirmedAt)
  assert.equal((await api('POST', `/employees/${e.id}/probation/confirm`, { token: t })).status, 400, 'already confirmed')
})

test('offboarding: resignation, notice period, checklist, then exit', async () => {
  const t = hr.token
  const e = await createEmployee(admin, { departmentId: dept.id })
  const s = expectStatus(await api('POST', `/employees/${e.id}/approve`, { token: t }), 200).data.credentials
  assert.equal((await api('POST', `/employees/${e.id}/offboarding`, { token: t, body: { resignationDate: addDays(todayLocal(), 3), reason: 'Moving city' } })).status, 400, 'future resignation date')
  const resigned = addDays(todayLocal(), -30)
  const c = expectStatus(await api('POST', `/employees/${e.id}/offboarding`, { token: t, body: { resignationDate: resigned, reason: 'Moving city', exitType: 'RESIGNATION' } }), 201).data
  assert.equal(c.employee.plannedExitDate.slice(0, 10), todayLocal(), 'last day = resignation + 30-day notice')
  assert.deepEqual(c.offboarding.items.map((i) => i.key), ['resignation', 'notice', 'handover', 'clearance', 'settlement', 'login'])
  assert.equal(item(c.offboarding, 'resignation').status, 'DONE')
  assert.equal(item(c.offboarding, 'notice').status, 'DONE', 'notice served by today')
  assert.equal((await api('POST', `/employees/${e.id}/offboarding`, { token: t, body: { resignationDate: resigned, reason: 'Again' } })).status, 400, 'already offboarding')

  // Exit is refused while HR items are open
  const early = await api('POST', `/employees/${e.id}/exit`, { token: t, body: { lastWorkingDay: todayLocal(), reason: 'Resigned', exitType: 'RESIGNATION' } })
  assert.equal(early.status, 400)
  assert.match(early.body.message, /handed over/i)
  const off = c.offboarding
  expectStatus(await tick(t, e.id, item(off, 'handover').id, { status: 'DONE', assignedTo: 'Team lead' }), 200)
  expectStatus(await tick(t, e.id, item(off, 'clearance').id, { status: 'DONE' }), 200)
  expectStatus(await tick(t, e.id, item(off, 'settlement').id, { status: 'NOT_APPLICABLE', note: 'Settled with final payroll run' }), 200)
  expectStatus(await api('POST', `/employees/${e.id}/exit`, { token: t, body: { lastWorkingDay: todayLocal(), reason: 'Resigned', exitType: 'RESIGNATION' } }), 200, 'exit')

  const final = await lists(t, e.id)
  assert.equal(item(final.offboarding, 'login').status, 'DONE', 'login disabled ticks itself')
  assert.equal(final.offboarding.complete, true)
  assert.notEqual((await api('POST', '/auth/login', { body: { email: s.email, password: s.password, role: 'employee' } })).status, 200, 'cannot log in after exit')
})

test('offboarding can be withdrawn; HR cannot offboard themselves', async () => {
  const t = hr.token
  const e = await createEmployee(admin)
  expectStatus(await api('POST', `/employees/${e.id}/offboarding`, { token: t, body: { resignationDate: todayLocal(), reason: 'Personal reasons' } }), 201)
  let ov = expectStatus(await api('GET', '/employees/lifecycle/overview', { token: t }), 200).data
  assert.ok(ov.offboarding.some((o) => o.id === e.id), 'listed as offboarding')
  assert.equal((await api('DELETE', `/employees/${e.id}/offboarding`, { token: t, body: {} })).status, 400, 'reason required')
  const c = expectStatus(await api('DELETE', `/employees/${e.id}/offboarding`, { token: t, body: { reason: 'Resignation withdrawn' } }), 200).data
  assert.equal(c.offboarding, null)
  assert.equal(c.employee.plannedExitDate, null)
  ov = expectStatus(await api('GET', '/employees/lifecycle/overview', { token: t }), 200).data
  assert.ok(!ov.offboarding.some((o) => o.id === e.id))

  assert.equal((await api('POST', `/employees/${hr.employee.id}/offboarding`, { token: t, body: { resignationDate: todayLocal(), reason: 'Leaving' } })).status, 403, 'own offboarding')
  assert.equal((await api('POST', `/employees/${hr.employee.id}/probation/confirm`, { token: t })).status, 403, 'own probation')
})

test('overview lists onboarding in progress and expiring documents; employees cannot see it', async () => {
  const t = hr.token
  const e = expectStatus(await api('POST', '/employees', { token: t, body: { firstName: 'Half', lastName: `Way ${uid()}`, email: `half.${uid()}@example.com`, hireDate: todayLocal() } }), 201).data.employee
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('%PDF-1.4\n% visa\n')], { type: 'application/pdf' }), 'visa.pdf')
  form.append('title', 'Work visa')
  form.append('expiresAt', addDays(todayLocal(), -1))
  expectStatus(await api('POST', `/employees/${e.id}/documents`, { token: t, body: form, raw: true }), 201)
  const ov = expectStatus(await api('GET', '/employees/lifecycle/overview', { token: t }), 200).data
  const row = ov.onboarding.find((o) => o.id === e.id)
  assert.ok(row && row.percent < 100 && row.pendingItems.includes('Login created'))
  const doc = ov.documents.find((d) => d.title === 'Work visa')
  assert.ok(doc && doc.expired, 'expired document flagged')

  const emp = await createPersonWithRole(admin, 'EMPLOYEE')
  assert.equal((await api('GET', '/employees/lifecycle/overview', { token: emp.token })).status, 403)
  assert.equal((await api('GET', `/employees/${e.id}/checklists`, { token: emp.token })).status, 403)
})
