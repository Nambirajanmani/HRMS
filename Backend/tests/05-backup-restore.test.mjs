// Backup and restore: take a backup while the server is running, change data,
// restore the backup somewhere separate and check it holds exactly the backed-up data.
// Works for SQLite (restore into a file) and PostgreSQL (restore into a new database).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { adminToken, createEmployee, expectStatus, api } from './helpers.mjs'
import { withDatabase } from '../scripts/pgTools.js'

const postgres = process.env.TEST_DB_ENGINE === 'postgresql'
const work = mkdtempSync(path.join(tmpdir(), 'hrms-backup-test-'))
const live = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
after(async () => { await live.$disconnect(); rmSync(work, { recursive: true, force: true }) })

const node = (args) => spawnSync('node', args, { env: { ...process.env, DATABASE_URL: process.env.TEST_DB_URL, BACKUP_DIR: path.join(work, 'backups'), BACKUP_KEEP: '2' }, encoding: 'utf8', timeout: 120000 })

test('backup while running, then restore into a separate database', async () => {
  const admin = await adminToken()
  // Make sure there is a document so the documents folder is part of the backup
  const e = await createEmployee(admin)
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('%PDF-1.4\n% test\n')], { type: 'application/pdf' }), 'offer.pdf')
  form.append('title', 'Offer letter')
  expectStatus(await api('POST', `/employees/${e.id}/documents`, { token: admin, body: form, raw: true }), 201, 'upload document')

  const b = node(['scripts/backup.js'])
  assert.equal(b.status, 0, `backup failed: ${b.stderr || b.stdout}`)
  const [folder] = readdirSync(path.join(work, 'backups'))
  const dir = path.join(work, 'backups', folder)
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.engine, postgres ? 'postgresql' : 'sqlite')
  assert.equal(manifest.counts.employee, await live.employee.count(), 'manifest counts match the live database')
  assert.ok(manifest.documents >= 1, 'documents copied')

  // Change data after the backup
  const later = await createEmployee(admin, { firstName: 'After', lastName: 'Backup' })

  const target = postgres ? `${process.env.TEST_DB_NAME}_restored` : path.join(work, 'restored.db')
  const targetUrl = postgres ? withDatabase(process.env.TEST_DB_URL, target) : `file:${target.replace(/\\/g, '/')}`

  assert.notEqual(node(['scripts/restore.js', dir, '--to', target]).status, 0, 'restore needs --yes')
  const r = node(['scripts/restore.js', dir, '--to', target, '--yes'])
  assert.equal(r.status, 0, `restore failed: ${r.stderr || r.stdout}`)

  const copy = new PrismaClient({ datasources: { db: { url: targetUrl } } })
  try {
    if (!postgres) {
      const check = await copy.$queryRawUnsafe('PRAGMA integrity_check')
      assert.equal(Object.values(check[0])[0], 'ok', 'restored database passes SQLite integrity check')
    }
    assert.equal(await copy.employee.count(), manifest.counts.employee, 'restored data = backup')
    assert.equal(await copy.employee.findUnique({ where: { id: later.id } }), null, 'changes after the backup are not in it')
    assert.ok(await copy.employee.findUnique({ where: { id: e.id } }), 'records from before the backup are there')
    assert.equal(await copy.payrollRecord.count(), manifest.counts.payrollRecord)
    assert.ok(await copy.auditLog.count() >= manifest.counts.auditLog)
  } finally {
    await copy.$disconnect()
  }

  // Restoring again over an existing database works (and keeps a safety copy first)
  const again = node(['scripts/restore.js', dir, '--to', target, '--yes'])
  assert.equal(again.status, 0, `second restore failed: ${again.stderr || again.stdout}`)

  // A tampered backup is refused
  writeFileSync(path.join(dir, manifest.database), 'garbage')
  assert.notEqual(node(['scripts/restore.js', dir, '--to', target, '--yes']).status, 0, 'checksum mismatch refused')
})
