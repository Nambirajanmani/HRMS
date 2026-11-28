// Add Employee with a role and "create login now":
//  - Admin picks Employee / Manager / HR / Admin; the login is issued at once and signs in on that role's portal.
//  - HR can only create Employee logins.
//  - Without createLogin the login stays locked until "Approve login" (unchanged behaviour).
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createPersonWithRole, uid } from './helpers.mjs'

let admin, hr

const newPerson = (overrides = {}) => {
  const id = uid()
  return { firstName: 'New', lastName: `Hire ${id}`, email: `hire.${id}@example.com`, hireDate: '2025-01-06', ...overrides }
}
const tryLogin = (email, password, role) => api('POST', '/auth/login', { body: { email, password, role } })

before(async () => {
  admin = await adminToken()
  hr = await createPersonWithRole(admin, 'HR')
})

for (const role of ['EMPLOYEE', 'MANAGER', 'HR', 'ADMIN']) {
  test(`Admin creates a ${role} with a login and it signs in on its own portal`, async () => {
    const body = expectStatus(await api('POST', '/employees', { token: admin, body: newPerson({ role, createLogin: true }) }), 201, 'create')
    const { credentials } = body.data
    assert.equal(body.data.role, role)
    assert.ok(credentials?.email && credentials?.password, 'credentials returned')
    const portal = role.toLowerCase()
    const ok = expectStatus(await tryLogin(credentials.email, credentials.password, portal), 200, 'own portal').data
    assert.equal(ok.user.role.toUpperCase(), role)
    assert.equal(ok.user.mustChangePassword, true, 'must change the temporary password')
    if (role !== 'EMPLOYEE') assert.equal((await tryLogin(credentials.email, credentials.password, 'employee')).status, 403)
  })
}

test('without createLogin the login stays locked', async () => {
  const body = expectStatus(await api('POST', '/employees', { token: admin, body: newPerson({ role: 'MANAGER' }) }), 201, 'create')
  assert.equal(body.data.credentials, null)
  const profile = expectStatus(await api('GET', `/employees/${body.data.employee.id}`, { token: admin }), 200, 'profile').data
  assert.equal(profile.user.role, 'MANAGER')
  assert.equal(profile.user.isActive, false)
})

test('HR can create Employee logins but not higher roles', async () => {
  const ok = expectStatus(await api('POST', '/employees', { token: hr.token, body: newPerson({ createLogin: true }) }), 201, 'hr creates employee')
  assert.ok(ok.data.credentials?.password)
  for (const role of ['MANAGER', 'HR', 'ADMIN']) {
    const r = await api('POST', '/employees', { token: hr.token, body: newPerson({ role, createLogin: true }) })
    assert.equal(r.status, 403, `HR giving ${role}`)
  }
})

test('invalid role and non-working status are refused before saving', async () => {
  assert.equal((await api('POST', '/employees', { token: admin, body: newPerson({ role: 'BOSS' }) })).status, 400)
  const r = await api('POST', '/employees', { token: admin, body: newPerson({ createLogin: true, employmentStatus: 'INACTIVE' }) })
  assert.equal(r.status, 400)
})
