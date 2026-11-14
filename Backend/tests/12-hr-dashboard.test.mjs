// HR portal, Phase 7: HR dashboard, HR reports, notifications and search.
// "Done when": no HR screen shows a hardcoded number.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { api, adminToken, expectStatus, createEmployee, createDepartment, uid, todayLocal, addDays, createPersonWithRole } from './helpers.mjs'

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DB_URL } } })
const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE']
let admin, hr, dept
const t = todayLocal()

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Insights ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
})

test('HR dashboard figures come from the records', async () => {
  // Events in the next 30 days
  const bday = addDays(t, 5)
  const anniv = addDays(t, 3)
  const birthdayPerson = await createEmployee(admin, { departmentId: dept.id, dateOfBirth: `1990-${bday.slice(5)}`.replace('-02-29', '-02-28') })
  const anniversaryPerson = await createEmployee(admin, { departmentId: dept.id, hireDate: `${Number(anniv.slice(0, 4)) - 2}-${anniv.slice(5)}`.replace('-02-29', '-02-28') })
  const probationPerson = await createEmployee(admin, { departmentId: dept.id, employmentStatus: 'PROBATION', hireDate: '2025-06-02', probationEndDate: addDays(t, 10) })
  expectStatus(await api('POST', '/holidays', { token: admin, body: { name: `Insight Day ${uid()}`, date: addDays(t, 12) } }), 201)
  const joiner = await createEmployee(admin, { departmentId: dept.id, hireDate: t })

  const d = expectStatus(await api('GET', '/dashboard', { token: hr.token }), 200).data
  const ins = d.insights
  assert.ok(ins, 'insights block present')
  assert.equal(ins.headcount.total, await db.employee.count({ where: { employmentStatus: { in: WORKING } } }))
  assert.equal(ins.headcount.active, await db.employee.count({ where: { employmentStatus: 'ACTIVE' } }))
  assert.equal(ins.headcount.probation, await db.employee.count({ where: { employmentStatus: 'PROBATION' } }))
  assert.ok(ins.thisMonth.joiners.some((j) => j.id === joiner.id), 'new joiner listed')

  const daily = expectStatus(await api('GET', `/attendance/daily?date=${t}`, { token: hr.token }), 200).data.summary
  assert.equal(ins.attendanceToday.absent, daily.ABSENT)
  assert.equal(ins.attendanceToday.late, daily.LATE)
  assert.equal(ins.attendanceToday.onLeave, daily.ON_LEAVE)
  assert.equal(ins.attendanceToday.present, daily.PRESENT + daily.WORK_FROM_HOME)

  const types = (id, type) => ins.upcoming.some((e) => e.id === id && e.type === type)
  assert.ok(types(birthdayPerson.id, 'BIRTHDAY'), 'birthday')
  const ann = ins.upcoming.find((e) => e.id === anniversaryPerson.id && e.type === 'ANNIVERSARY')
  assert.ok(ann && ann.years === 2, 'work anniversary with years')
  assert.ok(types(probationPerson.id, 'PROBATION_END'), 'probation end')
  assert.ok(ins.upcoming.some((e) => e.type === 'HOLIDAY' && e.date === addDays(t, 12)), 'holiday')
  assert.ok(ins.upcoming.every((e, i, a) => i === 0 || a[i - 1].date <= e.date), 'sorted by date')

  // Gaps: profiles missing details, employees without documents
  const working = await db.employee.findMany({ where: { employmentStatus: { in: WORKING } }, select: { id: true, phone: true, dateOfBirth: true, address: true, departmentId: true, positionId: true, emergencyContactName: true, emergencyContactPhone: true, _count: { select: { documents: true } } } })
  const incomplete = working.filter((e) => !e.phone || !e.dateOfBirth || !e.address || !e.departmentId || !e.positionId || !e.emergencyContactName || !e.emergencyContactPhone).length
  assert.equal(ins.gaps.incompleteProfiles, incomplete)
  assert.equal(ins.gaps.noDocuments, working.filter((e) => e._count.documents === 0).length)
  assert.ok(d.pending.some((p) => p.key === 'incompleteProfiles' && p.count === incomplete))
})

test('people leaving this month are listed', async () => {
  const e = await createEmployee(admin, { departmentId: dept.id })
  expectStatus(await api('POST', `/employees/${e.id}/offboarding`, { token: hr.token, body: { resignationDate: t, lastWorkingDay: t, reason: 'Relocating' } }), 201)
  const ins = expectStatus(await api('GET', '/dashboard', { token: hr.token }), 200).data.insights
  assert.ok(ins.thisMonth.leaving.some((l) => l.id === e.id && l.status === 'serving notice'))
})

test('the six HR reports, with attrition and probation & documents', async () => {
  const list = expectStatus(await api('GET', '/reports', { token: hr.token }), 200).data.reports.map((r) => r.key)
  for (const k of ['headcount', 'attrition', 'attendance', 'leave', 'payroll', 'probation-documents']) assert.ok(list.includes(k), `HR has the ${k} report`)

  const leaver = await createEmployee(admin, { departmentId: dept.id, hireDate: '2025-01-06' })
  expectStatus(await api('POST', `/employees/${leaver.id}/exit`, { token: admin, body: { lastWorkingDay: t, reason: 'Higher studies', exitType: 'RESIGNATION' } }), 200)
  const att = expectStatus(await api('GET', `/reports/attrition?from=${t.slice(0, 7)}-01&to=${t}&departmentId=${dept.id}`, { token: hr.token }), 200).data
  const row = att.rows.find((r) => r.employeeId === leaver.employeeId)
  assert.ok(row, 'exit listed')
  assert.equal(row.exitType, 'Resignation')
  assert.equal(row.reason, 'Higher studies')
  assert.ok(row.tenureMonths >= 1)
  assert.ok(att.summary.some((s) => s.label === 'Exits' && s.value === att.rows.length))

  const withDoc = await createEmployee(admin, { departmentId: dept.id })
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('%PDF-1.4\n% passport\n')], { type: 'application/pdf' }), 'passport.pdf')
  form.append('title', 'Passport')
  form.append('expiresAt', addDays(t, 20))
  expectStatus(await api('POST', `/employees/${withDoc.id}/documents`, { token: hr.token, body: form, raw: true }), 201)
  const pd = expectStatus(await api('GET', `/reports/probation-documents?days=30&departmentId=${dept.id}`, { token: hr.token }), 200).data
  assert.ok(pd.rows.some((r) => r.item === 'Document expiring' && r.detail === 'Passport'))
  assert.ok(pd.rows.some((r) => r.item === 'Probation ending'))
  assert.ok(pd.rows.some((r) => r.item === 'No documents on file'))
  const csv = await api('GET', `/reports/probation-documents/export?days=30&departmentId=${dept.id}`, { token: hr.token })
  assert.equal(csv.status, 200)
  assert.ok(String(csv.body).includes('Passport'))
})

test('notifications: new employee, probation ending, document expiring (sent once)', async () => {
  const other = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
  const e = expectStatus(await api('POST', '/employees', { token: hr.token, body: { firstName: 'Notify', lastName: `Me ${uid()}`, email: `notify.${uid()}@example.com`, hireDate: t, employmentStatus: 'PROBATION', probationEndDate: addDays(t, 7) } }), 201).data.employee
  const adminNotes = expectStatus(await api('GET', '/notifications?limit=50', { token: admin }), 200).data.notifications
  assert.ok(adminNotes.some((n) => n.message.includes(e.employeeId) && /New employee/.test(n.message)), 'Admin told')
  const otherNotes = expectStatus(await api('GET', '/notifications?limit=50', { token: other.token }), 200).data.notifications
  assert.ok(otherNotes.some((n) => n.message.includes(e.employeeId)), 'other HR told')
  const ownNotes = expectStatus(await api('GET', '/notifications?limit=50', { token: hr.token }), 200).data.notifications
  assert.ok(!ownNotes.some((n) => n.message.includes(e.employeeId) && /New employee/.test(n.message)), 'the person who added them is not')

  const first = expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200).data
  assert.ok(first.sent >= 1)
  const second = expectStatus(await api('POST', '/dashboard/alerts/run', { token: hr.token }), 200).data
  assert.equal(second.sent, 0, 'not repeated')
  const after = expectStatus(await api('GET', '/notifications?limit=50', { token: hr.token }), 200).data.notifications
  assert.ok(after.some((n) => /probation/.test(n.message) && n.message.includes('Notify')), 'probation alert')
  assert.ok(after.some((n) => /Passport/.test(n.message)), 'document alert')
})

test('global search shows HR only what HR may see', async () => {
  const s = expectStatus(await api('GET', `/search?q=${encodeURIComponent('Notify')}`, { token: hr.token }), 200).data
  assert.ok(s.employees.length >= 1)
  assert.deepEqual(s.users, [], 'no login accounts for HR')
  const emp = await createPersonWithRole(admin, 'EMPLOYEE')
  const es = expectStatus(await api('GET', '/search?q=Notify', { token: emp.token }), 200).data
  assert.equal(es.employees.length + es.departments.length + es.users.length, 0, 'employees search nothing')
  assert.equal((await api('POST', '/dashboard/alerts/run', { token: emp.token })).status, 403)
})
