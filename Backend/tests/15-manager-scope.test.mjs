// Manager portal, Phases 1-2: a Manager sees only their own direct reports, through a limited
// profile, and nothing company-wide. Checked on the server, including edited IDs in the address.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, createDepartment, uid, createPersonWithRole } from './helpers.mjs'

const X = '00000000-0000-4000-8000-000000000000'
let admin, dept, top, mgrA, mgrB, mgrC, a1, a2, a3, b1, outsider

const SENSITIVE = ['baseSalary', 'bankAccountNumber', 'bankName', 'bankBranch', 'taxId', 'address', 'salaryStructure', 'documents', 'dateOfBirth', 'emergencyContactName', 'terminationReason']

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Teams ${uid()}`)
  top = await createEmployee(admin, { departmentId: dept.id })
  mgrA = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id, managerId: top.id })
  mgrB = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id })
  mgrC = await createPersonWithRole(admin, 'MANAGER', { departmentId: dept.id }) // nobody reports to C
  a1 = await createEmployee(admin, { departmentId: dept.id, managerId: mgrA.employee.id, firstName: 'Anu', address: '12 Private Street', dateOfBirth: '1992-04-04' })
  a2 = await createEmployee(admin, { departmentId: dept.id, managerId: mgrA.employee.id, firstName: 'Arun' })
  a3 = await createEmployee(admin, { departmentId: dept.id, managerId: mgrA.employee.id, firstName: 'Asha', employmentStatus: 'PROBATION', probationEndDate: '2027-01-15' })
  b1 = await createEmployee(admin, { departmentId: dept.id, managerId: mgrB.employee.id, firstName: `Bala${uid()}` })
  outsider = await createEmployee(admin, { departmentId: dept.id, firstName: `Out${uid()}` })
  // sensitive data on a team member that must never reach the manager
  expectStatus(await api('PUT', `/employees/${a1.id}/salary`, { token: admin, body: { basic: 50000, hra: 0, conveyance: 0, specialAllowance: 0, otherAllowances: 0, providentFund: 0, professionalTax: 0, incomeTax: 0, otherDeductions: 0, effectiveFrom: '2025-01-06' } }), 200)
  expectStatus(await api('PUT', `/payroll/employees/${a1.id}/bank`, { token: admin, body: { bankName: 'Secret Bank', bankAccountNumber: '111122223333', taxId: 'ABCDE1234F' } }), 200)
})

test('Manager has team permissions only', async () => {
  const p = mgrA.user.permissions
  for (const k of ['team.view', 'team.attendance.approve', 'team.reports', 'leave.approve.team']) assert.ok(p.includes(k), `has ${k}`)
  for (const k of ['employees.view', 'employees.create', 'employees.update', 'payroll.view', 'settings.view', 'users.view', 'audit.view', 'reports.view', 'dashboard.view', 'attendance.view', 'attendance.manage', 'leave.view', 'recruitment.view']) {
    assert.ok(!p.includes(k), `must not have ${k}`)
  }
})

test('My Team lists exactly the direct reports, with no sensitive fields', async () => {
  const d = expectStatus(await api('GET', '/team/members', { token: mgrA.token }), 200).data
  assert.deepEqual(d.members.map((m) => m.id).sort(), [a1.id, a2.id, a3.id].sort())
  const json = JSON.stringify(d)
  for (const f of SENSITIVE) assert.ok(!json.includes(`"${f}"`), `list leaks ${f}`)
  assert.ok(!json.includes('Secret Bank') && !json.includes('111122223333') && !json.includes('Private Street'))
  assert.ok(d.members.every((m) => 'today' in m && Array.isArray(m.leaveBalances)))
  const filtered = expectStatus(await api('GET', '/team/members?search=Asha', { token: mgrA.token }), 200).data.members
  assert.deepEqual(filtered.map((m) => m.id), [a3.id], 'search within the team')
  assert.equal(expectStatus(await api('GET', '/team/members', { token: mgrC.token }), 200).data.members.length, 0, 'manager with no team')
})

test('limited profile for a team member; anyone else is refused, however the ID is changed', async () => {
  const m = expectStatus(await api('GET', `/team/members/${a3.id}`, { token: mgrA.token }), 200).data.member
  assert.equal(m.name.startsWith('Asha'), true)
  assert.ok(m.probation && m.probation.endDate)
  const p1 = JSON.stringify(expectStatus(await api('GET', `/team/members/${a1.id}`, { token: mgrA.token }), 200).data)
  for (const f of SENSITIVE) assert.ok(!p1.includes(`"${f}"`), `profile leaks ${f}`)
  for (const id of [b1.id, outsider.id, mgrB.employee.id, top.id, mgrA.employee.id, X, 'not-an-id']) {
    const r = await api('GET', `/team/members/${id}`, { token: mgrA.token })
    assert.equal(r.status, 403, `${id} -> ${r.status}`)
  }
})

test('the full employee record, documents and HR/Admin pages are closed to Managers', async () => {
  const t = mgrA.token
  const wrong = []
  for (const [mth, path, body] of [
    ['GET', `/employees/${a1.id}`], ['GET', `/employees/${a1.id}/documents`], ['GET', '/employees'], ['GET', `/employees/${b1.id}`],
    ['POST', '/employees', { firstName: 'X', lastName: 'Y', email: `x.${uid()}@example.com`, hireDate: '2025-01-06' }],
    ['PUT', `/employees/${a1.id}`, { city: 'Nowhere' }], ['POST', `/employees/${a1.id}/deactivate`, { reason: 'Trying it' }], ['DELETE', `/employees/${a1.id}`],
    ['GET', '/settings'], ['GET', '/users'], ['GET', '/audit-logs'], ['GET', '/payroll/runs'], ['GET', `/payroll/records/${X}/payslip`],
    ['GET', '/reports/headcount'], ['GET', '/dashboard'], ['GET', '/attendance/daily'], ['GET', `/attendance/employee/${a1.id}`],
    ['PUT', '/attendance/correct', { employeeId: a1.id, date: '2026-01-05', status: 'PRESENT', reason: 'Trying it' }],
    ['GET', '/leave'], ['GET', '/leave-balances'], ['GET', '/recruitment/jobs'], ['GET', '/employees/org-chart'],
  ]) {
    const r = await api(mth, path, { token: t, body })
    if (r.status !== 403) wrong.push(`${mth} ${path} -> ${r.status}`)
  }
  assert.deepEqual(wrong, [])
})

test('search finds only the team; reporting line shows managers above and the team below', async () => {
  const s = expectStatus(await api('GET', `/search?q=${encodeURIComponent(b1.firstName)}`, { token: mgrA.token }), 200).data
  assert.equal(s.employees.length, 0, 'another team is not searchable')
  const own = expectStatus(await api('GET', '/search?q=Arun', { token: mgrA.token }), 200).data
  assert.ok(own.employees.every((e) => [a1.id, a2.id, a3.id].includes(e.id)) && own.employees.some((e) => e.id === a2.id))
  assert.deepEqual(own.users, [])
  const line = expectStatus(await api('GET', '/team/reporting-line', { token: mgrA.token }), 200).data
  assert.equal(line.me.id, mgrA.employee.id)
  assert.equal(line.above[0].id, top.id)
  assert.deepEqual(line.team.map((x) => x.id).sort(), [a1.id, a2.id, a3.id].sort())
})

test('employees have no team views; HR still opens full records', async () => {
  const emp = await createPersonWithRole(admin, 'EMPLOYEE')
  assert.equal((await api('GET', '/team/members', { token: emp.token })).status, 403)
  const hr = await createPersonWithRole(admin, 'HR')
  expectStatus(await api('GET', `/employees/${a1.id}`, { token: hr.token }), 200)
})
