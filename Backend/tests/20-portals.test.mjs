// Separate login portals per role, and Admin approval of HR / Manager logins.
//  - /login, /hr/login, /manager/login, /admin/login: each portal accepts only its own role.
//  - HR / Manager accounts created on Users & Roles start pending; only an Admin approves them.
//  - HR may approve or revoke Employee logins, never HR / Manager ones.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createEmployee, createPersonWithRole, uid } from './helpers.mjs'

let admin, hr, manager

const tryLogin = (email, password, role) => api('POST', '/auth/login', { body: { email, password, role } })

before(async () => {
  admin = await adminToken()
  hr = await createPersonWithRole(admin, 'HR')
  manager = await createPersonWithRole(admin, 'MANAGER')
})

test('each role signs in only on its own portal', async () => {
  const people = [
    ['admin', process.env.TEST_ADMIN_EMAIL, process.env.TEST_ADMIN_PASSWORD],
    ['hr', hr.email, hr.password],
    ['manager', manager.email, manager.password],
  ]
  for (const [own, email, password] of people) {
    for (const portal of ['employee', 'hr', 'manager', 'admin']) {
      const r = await tryLogin(email, password, portal)
      if (portal === own) assert.equal(r.status, 200, `${own} on own portal`)
      else {
        assert.equal(r.status, 403, `${own} on ${portal} portal`)
        assert.equal(r.body.code, 'ROLE_MISMATCH')
        assert.equal(r.body.portal, own, 'tells the user which portal to use')
      }
    }
  }
  const none = await tryLogin(hr.email, hr.password, undefined)
  assert.equal(none.status, 403, 'a portal must be given')
})

test('a Manager account created by an Admin cannot sign in until an Admin approves it', async () => {
  const email = `mgr.${uid()}@example.com`
  const created = expectStatus(await api('POST', '/users', { token: admin, body: { email, role: 'MANAGER' } }), 201).data
  assert.equal(created.pendingApproval, true)
  assert.equal(created.credentials, null, 'no password until approved')
  assert.equal(created.user.status, 'PENDING')

  const approved = expectStatus(await api('POST', `/users/${created.user.id}/enable`, { token: admin }), 200).data
  const r = await tryLogin(email, approved.credentials.password, 'manager')
  assert.equal(r.status, 200, 'approved Manager signs in on the Manager portal')
})

test('a new HR account starts pending and HR cannot approve it', async () => {
  const email = `hr.${uid()}@example.com`
  const created = expectStatus(await api('POST', '/users', { token: admin, body: { email, role: 'HR' } }), 201).data
  assert.equal(created.user.status, 'PENDING')
  // HR cannot approve it: Users & Roles is Admin only
  expectStatus(await api('POST', `/users/${created.user.id}/enable`, { token: hr.token }), 403, 'HR approving HR')
})

test('HR approves Employee logins but not HR or Manager logins', async () => {
  const e = await createEmployee(admin)
  expectStatus(await api('POST', `/employees/${e.id}/approve`, { token: hr.token }), 200, 'HR approves an Employee login')

  const r1 = await api('POST', `/employees/${manager.employee.id}/approve`, { token: hr.token })
  assert.equal(r1.status, 403, 'HR re-approving a Manager login')
  assert.equal(r1.body.code, 'ADMIN_APPROVAL_REQUIRED')
  const r2 = await api('POST', `/employees/${manager.employee.id}/revoke-access`, { token: hr.token })
  assert.equal(r2.status, 403, 'HR revoking a Manager login')
})
