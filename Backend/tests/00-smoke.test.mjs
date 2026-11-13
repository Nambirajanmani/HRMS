import { test } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus } from './helpers.mjs'

test('server is up and the test Admin can log in', async () => {
  expectStatus(await api('GET', '/health'), 200)
  const token = await adminToken()
  const me = expectStatus(await api('GET', '/auth/me', { token }), 200)
  assert.equal(me.data.user?.role ?? me.data.role, 'ADMIN')
})
